import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { seed } from './db/seed.js';
import { logger } from './lib/logger.js';

if (process.env.MIGRATE_ON_START === 'true') {
  await migrate({ log: (m) => logger.info(m) });
}
// Demo deployments: load the demo users and lots on boot (idempotent, safe to leave on).
if (process.env.SEED_ON_START === 'true') {
  await seed();
}

const server = createApp().listen(config.port, () => {
  logger.info({ port: config.port }, 'MedInventory API listening');
});

// Cloud Run sends SIGTERM before stopping an instance: finish in-flight requests, then close the pool.
const shutdown = (signal) => {
  logger.info({ signal }, 'shutting down');
  server.close(() => pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
