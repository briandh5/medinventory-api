import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { api, auth, day, fixtures, pool, resetDb } from './helpers.js';

let f;
beforeEach(async () => {
  await resetDb();
  f = await fixtures();
});
afterAll(() => pool.end());

describe('audit trail', () => {
  it('records who did what, with before/after and the request id', async () => {
    const res = await api()
      .post('/api/v1/lots')
      .set(auth(f.pharmacist))
      .set('X-Request-Id', 'req-test-123')
      .send({ medicationId: f.medication.id, facilityId: f.facility.id, lotNumber: 'A1', expiryDate: await day(90), quantity: 20 });
    expect(res.headers['x-request-id']).toBe('req-test-123');

    const log = await api().get('/api/v1/audit-log?action=lot.receive').set(auth(f.auditor));
    expect(log.body.meta.total).toBe(1);
    expect(log.body.data[0]).toMatchObject({
      action: 'lot.receive',
      entity: 'lot',
      userEmail: 'pharmacist@test.local',
      requestId: 'req-test-123',
      before: null,
      after: { lotNumber: 'A1', quantity: 20 },
    });
  });

  it('does not write an audit entry when the operation fails', async () => {
    await api().post('/api/v1/dispensations').set(auth(f.pharmacist)).send({ facilityId: f.facility.id, medicationId: f.medication.id, quantity: 5 });
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM audit_log');
    expect(rows[0].n).toBe(0);
  });

  it('is append-only at the database level', async () => {
    await api().post('/api/v1/facilities').set(auth(f.admin)).send({ code: 'hg-1', name: 'General Hospital' });
    await expect(pool.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  });

  it('records catalog edits with before and after values', async () => {
    await api().patch(`/api/v1/medications/${f.medication.id}`).set(auth(f.admin)).send({ minStock: 250 });
    const log = await api().get(`/api/v1/audit-log?entity=medication&entityId=${f.medication.id}`).set(auth(f.admin));
    expect(log.body.data[0].before.minStock).toBe(100);
    expect(log.body.data[0].after.minStock).toBe(250);
  });
});

describe('reports', () => {
  beforeEach(async () => {
    const lots = [['EXP', -2, 30], ['CRIT', 10, 40], ['WARN', 60, 50], ['FAR', 400, 20]];
    for (const [lot, offset, qty] of lots) {
      await pool.query(
        `INSERT INTO lots (medication_id, facility_id, lot_number, expiry_date, quantity) VALUES ($1, $2, $3, CURRENT_DATE + $4::int, $5)`,
        [f.medication.id, f.facility.id, lot, offset, qty],
      );
    }
  });

  it('lists expiring lots with severity, soonest first', async () => {
    const res = await api().get('/api/v1/reports/expiring?days=90').set(auth(f.auditor));
    expect(res.body.data.map((r) => [r.lotNumber, r.severity])).toEqual([
      ['EXP', 'expired'],
      ['CRIT', 'critical'],
      ['WARN', 'warning'],
    ]);
  });

  it('flags low stock using only non-expired units', async () => {
    // usable = 40 + 50 + 20 = 110 (the 30 expired units do not count); min is 100
    let res = await api().get('/api/v1/reports/low-stock').set(auth(f.auditor));
    expect(res.body.data.find((r) => r.medicationCode === 'MED-PARA-500')).toBeUndefined();

    await api().post('/api/v1/dispensations').set(auth(f.pharmacist)).send({ facilityId: f.facility.id, medicationId: f.medication.id, quantity: 20 });
    res = await api().get('/api/v1/reports/low-stock').set(auth(f.auditor));
    expect(res.body.data.find((r) => r.medicationCode === 'MED-PARA-500')).toMatchObject({ usableStock: 90, minStock: 100 });
  });
});

describe('catalog and errors', () => {
  it('searches medications and reports usable stock', async () => {
    const res = await api().get('/api/v1/medications?q=parac').set(auth(f.pharmacist));
    expect(res.body.meta.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({ code: 'MED-PARA-500', usableStock: 0 });
  });

  it('maps duplicate codes to 409 instead of a 500', async () => {
    const res = await api().post('/api/v1/medications').set(auth(f.admin)).send({
      code: 'MED-PARA-500', name: 'Duplicate', activeIngredient: 'paracetamol', presentation: '500 mg tablet',
    });
    expect(res.status).toBe(409);
  });

  it('returns JSON errors for malformed bodies and unknown routes', async () => {
    const bad = await api().post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBe(400);
    const missing = await api().get('/api/v1/nope').set(auth(f.admin));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('exposes health and OpenAPI docs', async () => {
    expect((await api().get('/health')).body.status).toBe('ok');
    expect((await api().get('/openapi.json')).body.info.title).toBe('MedInventory API');
  });
});
