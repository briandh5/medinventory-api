import './env.js';

/** Fresh schema once per run: drop everything, then apply migrations exactly as production would. */
export default async function setup() {
  const { pool } = await import('../src/db/pool.js');
  const { migrate } = await import('../src/db/migrate.js');
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate({ log: () => {} });
  await pool.end();
}
