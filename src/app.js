import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { logger } from './lib/logger.js';
import { query } from './db/pool.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import facilityRoutes from './routes/facilities.js';
import medicationRoutes from './routes/medications.js';
import lotRoutes from './routes/lots.js';
import dispensationRoutes from './routes/dispensations.js';
import reportRoutes from './routes/reports.js';
import auditRoutes from './routes/audit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const openapi = YAML.parse(fs.readFileSync(path.join(root, 'openapi.yaml'), 'utf8'));

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Cloud Run / load balancer in front

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = req.headers['x-request-id'] || randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
    }),
  );
  app.use(helmet({ contentSecurityPolicy: false })); // CSP off only so Swagger UI can load its inline assets
  app.use(cors());
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    await query('SELECT 1');
    res.json({ status: 'ok' });
  });
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'MedInventory API' }));

  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1', authenticate);
  app.use('/api/v1/users', userRoutes);
  app.use('/api/v1/facilities', facilityRoutes);
  app.use('/api/v1/medications', medicationRoutes);
  app.use('/api/v1/lots', lotRoutes);
  app.use('/api/v1/dispensations', dispensationRoutes);
  app.use('/api/v1/reports', reportRoutes);
  app.use('/api/v1/audit-log', auditRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
