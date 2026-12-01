import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { api, auth, fixtures, pool, resetDb } from './helpers.js';

let f;
beforeEach(async () => {
  await resetDb();
  f = await fixtures();
});
afterAll(() => pool.end());

describe('authentication', () => {
  it('logs in with valid credentials and returns a usable token', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'PHARMACIST@test.local', password: 'correct-horse-battery' });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: 'pharmacist@test.local', role: 'pharmacist' });

    const me = await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${res.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.role).toBe('pharmacist');
  });

  it('rejects a wrong password and an unknown email with the same message', async () => {
    const wrong = await api().post('/api/v1/auth/login').send({ email: 'admin@test.local', password: 'nope' });
    const unknown = await api().post('/api/v1/auth/login').send({ email: 'ghost@test.local', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('validates the login body', async () => {
    const res = await api().post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
    expect(res.body.error.details.map((d) => d.path)).toEqual(expect.arrayContaining(['email', 'password']));
  });

  it('requires a token on protected routes', async () => {
    const res = await api().get('/api/v1/medications');
    expect(res.status).toBe(401);
    expect(res.body.error.requestId).toBeTruthy();
  });

  it('rejects tampered and expired tokens', async () => {
    const forged = jwt.sign({ sub: String(f.admin.id), role: 'admin' }, 'wrong-secret');
    const expired = jwt.sign({ sub: String(f.admin.id), role: 'admin', exp: 1 }, process.env.JWT_SECRET);
    for (const token of [forged, expired]) {
      const res = await api().get('/api/v1/medications').set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    }
  });

  it('cuts off a deactivated user even with a valid token', async () => {
    const res = await api().patch(`/api/v1/users/${f.pharmacist.id}`).set(auth(f.admin)).send({ active: false });
    expect(res.status).toBe(200);
    const after = await api().get('/api/v1/medications').set(auth(f.pharmacist));
    expect(after.status).toBe(401);
  });
});

describe('authorization by role', () => {
  it('only admins manage the catalog', async () => {
    const body = { code: 'med-ibu-400', name: 'Ibuprofen', activeIngredient: 'ibuprofen', presentation: '400 mg tablet' };
    const asPharmacist = await api().post('/api/v1/medications').set(auth(f.pharmacist)).send(body);
    expect(asPharmacist.status).toBe(403);
    const asAdmin = await api().post('/api/v1/medications').set(auth(f.admin)).send(body);
    expect(asAdmin.status).toBe(201);
    expect(asAdmin.body.code).toBe('MED-IBU-400');
  });

  it('auditors can read but cannot move stock', async () => {
    expect((await api().get('/api/v1/lots').set(auth(f.auditor))).status).toBe(200);
    const res = await api()
      .post('/api/v1/dispensations')
      .set(auth(f.auditor))
      .send({ facilityId: f.facility.id, medicationId: f.medication.id, quantity: 1 });
    expect(res.status).toBe(403);
  });

  it('pharmacists cannot read the audit log', async () => {
    expect((await api().get('/api/v1/audit-log').set(auth(f.pharmacist))).status).toBe(403);
    expect((await api().get('/api/v1/audit-log').set(auth(f.auditor))).status).toBe(200);
  });

  it('admins cannot lock themselves out', async () => {
    const res = await api().patch(`/api/v1/users/${f.admin.id}`).set(auth(f.admin)).send({ role: 'auditor' });
    expect(res.status).toBe(400);
  });
});
