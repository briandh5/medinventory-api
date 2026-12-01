import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { signToken } from '../src/middleware/auth.js';

export const app = createApp();
export const api = () => request(app);

const HASH = bcrypt.hashSync('correct-horse-battery', 4);

export async function resetDb() {
  // audit_log blocks DELETE/UPDATE by design; TRUNCATE is a schema-owner operation used only in tests.
  await pool.query(`TRUNCATE audit_log, stock_movements, lots, medications, facilities, users RESTART IDENTITY CASCADE`);
}

export async function createUser(role, email = `${role}@test.local`) {
  const { rows } = await pool.query(
    'INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id, email, role',
    [email, `${role} user`, HASH, role],
  );
  return { ...rows[0], token: signToken(rows[0]) };
}

export async function fixtures() {
  const [admin, pharmacist, auditor] = await Promise.all([
    createUser('admin'),
    createUser('pharmacist'),
    createUser('auditor'),
  ]);
  const { rows: [facility] } = await pool.query(
    `INSERT INTO facilities (code, name) VALUES ('CS-001', 'Test Health Center') RETURNING *`,
  );
  const { rows: [medication] } = await pool.query(
    `INSERT INTO medications (code, name, active_ingredient, presentation, unit, min_stock)
     VALUES ('MED-PARA-500', 'Paracetamol', 'paracetamol', '500 mg tablet', 'tablet', 100) RETURNING *`,
  );
  const { rows: [controlled] } = await pool.query(
    `INSERT INTO medications (code, name, active_ingredient, presentation, controlled)
     VALUES ('MED-TRAM-50', 'Tramadol', 'tramadol', '50 mg capsule', true) RETURNING *`,
  );
  return { admin, pharmacist, auditor, facility, medication, controlled };
}

/** YYYY-MM-DD offset from today, computed by Postgres so tests agree with CURRENT_DATE. */
export async function day(offset) {
  const { rows } = await pool.query('SELECT (CURRENT_DATE + $1::int)::text AS d', [offset]);
  return rows[0].d;
}

export const auth = (user) => ({ Authorization: `Bearer ${user.token}` });
export { HASH, pool };
