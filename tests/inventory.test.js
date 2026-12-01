import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { api, auth, day, fixtures, pool, resetDb } from './helpers.js';

let f;
beforeEach(async () => {
  await resetDb();
  f = await fixtures();
});
afterAll(() => pool.end());

const receive = (user, body) => api().post('/api/v1/lots').set(auth(user)).send(body);
const dispenseReq = (user, body) => api().post('/api/v1/dispensations').set(auth(user)).send(body);

async function seedLots(lots) {
  for (const [lotNumber, offset, quantity] of lots) {
    const res = await receive(f.pharmacist, {
      medicationId: f.medication.id,
      facilityId: f.facility.id,
      lotNumber,
      expiryDate: await day(offset),
      quantity,
    });
    expect(res.status).toBe(201);
  }
}

describe('receiving stock', () => {
  it('creates a lot, records the movement and normalizes the lot number', async () => {
    const res = await receive(f.pharmacist, {
      medicationId: f.medication.id,
      facilityId: f.facility.id,
      lotNumber: 'pa2401',
      expiryDate: await day(200),
      quantity: 120,
    });
    expect(res.status).toBe(201);
    expect(res.body.lot).toMatchObject({ lotNumber: 'PA2401', quantity: 120 });
    expect(res.body.movement).toMatchObject({ type: 'receive', quantity: 120 });
  });

  it('adds to an existing lot when the expiry matches', async () => {
    const body = { medicationId: f.medication.id, facilityId: f.facility.id, lotNumber: 'PA1', expiryDate: await day(100), quantity: 10 };
    await receive(f.pharmacist, body);
    const res = await receive(f.pharmacist, { ...body, quantity: 5 });
    expect(res.status).toBe(200);
    expect(res.body.lot.quantity).toBe(15);
  });

  it('refuses a known lot number with a different expiry date', async () => {
    const body = { medicationId: f.medication.id, facilityId: f.facility.id, lotNumber: 'PA1', expiryDate: await day(100), quantity: 10 };
    await receive(f.pharmacist, body);
    const res = await receive(f.pharmacist, { ...body, expiryDate: await day(300) });
    expect(res.status).toBe(409);
  });

  it('refuses an already-expired lot', async () => {
    const res = await receive(f.pharmacist, {
      medicationId: f.medication.id, facilityId: f.facility.id, lotNumber: 'OLD', expiryDate: await day(-1), quantity: 10,
    });
    expect(res.status).toBe(422);
  });

  it('returns 404 for an unknown medication and 400 for bad input', async () => {
    const missing = await receive(f.pharmacist, {
      medicationId: 9999, facilityId: f.facility.id, lotNumber: 'X', expiryDate: await day(10), quantity: 1,
    });
    expect(missing.status).toBe(404);
    const bad = await receive(f.pharmacist, {
      medicationId: f.medication.id, facilityId: f.facility.id, lotNumber: 'X', expiryDate: '31/12/2030', quantity: -4,
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.map((d) => d.path)).toEqual(expect.arrayContaining(['expiryDate', 'quantity']));
  });
});

describe('dispensing (FEFO)', () => {
  it('takes from the lot that expires first, then the next one', async () => {
    await seedLots([['LATE', 300, 100], ['SOON', 30, 50], ['MID', 120, 100]]);
    const res = await dispenseReq(f.pharmacist, { facilityId: f.facility.id, medicationId: f.medication.id, quantity: 80 });
    expect(res.status).toBe(201);
    expect(res.body.allocations.map((a) => [a.lotNumber, a.quantity])).toEqual([['SOON', 50], ['MID', 30]]);
    expect(res.body.allocations[0].remainingInLot).toBe(0);
  });

  it('never dispenses from an expired lot', async () => {
    await seedLots([['GOOD', 60, 10]]);
    await pool.query(
      `INSERT INTO lots (medication_id, facility_id, lot_number, expiry_date, quantity) VALUES ($1, $2, 'EXPIRED', CURRENT_DATE - 3, 500)`,
      [f.medication.id, f.facility.id],
    );
    const res = await dispenseReq(f.pharmacist, { facilityId: f.facility.id, medicationId: f.medication.id, quantity: 11 });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({ requested: 11, available: 10 });
  });

  it('is all-or-nothing when stock is short', async () => {
    await seedLots([['A', 30, 5], ['B', 60, 5]]);
    const res = await dispenseReq(f.pharmacist, { facilityId: f.facility.id, medicationId: f.medication.id, quantity: 11 });
    expect(res.status).toBe(409);
    const { rows } = await pool.query('SELECT SUM(quantity)::int AS total FROM lots');
    expect(rows[0].total).toBe(10);
    const { rows: moves } = await pool.query(`SELECT COUNT(*)::int AS n FROM stock_movements WHERE type = 'dispense'`);
    expect(moves[0].n).toBe(0);
  });

  it('does not oversell under concurrent requests', async () => {
    await seedLots([['ONLY', 90, 10]]);
    const body = { facilityId: f.facility.id, medicationId: f.medication.id, quantity: 3 };
    const results = await Promise.all(Array.from({ length: 6 }, () => dispenseReq(f.pharmacist, body)));
    const ok = results.filter((r) => r.status === 201).length;
    const rejected = results.filter((r) => r.status === 409).length;
    expect(ok).toBe(3);
    expect(rejected).toBe(3);
    const { rows } = await pool.query(`SELECT quantity FROM lots WHERE lot_number = 'ONLY'`);
    expect(rows[0].quantity).toBe(1);
  });

  it('requires a prescription for controlled medications', async () => {
    await receive(f.pharmacist, {
      medicationId: f.controlled.id, facilityId: f.facility.id, lotNumber: 'TR1', expiryDate: await day(200), quantity: 20,
    });
    const base = { facilityId: f.facility.id, medicationId: f.controlled.id, quantity: 2 };
    expect((await dispenseReq(f.pharmacist, base)).status).toBe(422);
    expect((await dispenseReq(f.pharmacist, { ...base, prescriptionRef: 'RX-1001' })).status).toBe(201);
  });
});

describe('adjustments and disposal', () => {
  it('adjusts after a count but never below zero', async () => {
    await seedLots([['A', 90, 10]]);
    const { rows: [lot] } = await pool.query('SELECT id FROM lots');
    const ok = await api().post(`/api/v1/lots/${lot.id}/adjust`).set(auth(f.pharmacist)).send({ delta: -2, reason: 'Physical count' });
    expect(ok.body.quantity).toBe(8);
    const tooMuch = await api().post(`/api/v1/lots/${lot.id}/adjust`).set(auth(f.pharmacist)).send({ delta: -9, reason: 'Physical count' });
    expect(tooMuch.status).toBe(409);
    const noReason = await api().post(`/api/v1/lots/${lot.id}/adjust`).set(auth(f.pharmacist)).send({ delta: 1 });
    expect(noReason.status).toBe(400);
  });

  it('disposes a whole lot and keeps its movement history', async () => {
    await seedLots([['A', 90, 10]]);
    const { rows: [lot] } = await pool.query('SELECT id FROM lots');
    await api().post('/api/v1/dispensations').set(auth(f.pharmacist)).send({ facilityId: f.facility.id, medicationId: f.medication.id, quantity: 4 });
    const res = await api().post(`/api/v1/lots/${lot.id}/dispose`).set(auth(f.pharmacist)).send({ reason: 'Recall notice 22' });
    expect(res.body.quantity).toBe(0);
    const detail = await api().get(`/api/v1/lots/${lot.id}`).set(auth(f.auditor));
    expect(detail.body.movements.map((m) => [m.type, m.quantity])).toEqual([['receive', 10], ['dispense', -4], ['dispose', -6]]);
  });
});
