import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { audit } from '../lib/audit.js';
import { camel } from '../lib/case.js';

const router = Router();

router.get('/', async (_req, res) => {
  const { rows } = await query('SELECT * FROM facilities ORDER BY code');
  res.json({ data: camel(rows) });
});

router.post(
  '/',
  authorize('admin'),
  validate({
    body: z.object({
      code: z.string().trim().min(2).max(30).toUpperCase(),
      name: z.string().trim().min(2).max(200),
    }),
  }),
  async (req, res) => {
    const { code, name } = req.valid.body;
    const facility = await withTransaction(async (client) => {
      const { rows } = await client.query('INSERT INTO facilities (code, name) VALUES ($1, $2) RETURNING *', [code, name]);
      await audit(client, req, { action: 'facility.create', entity: 'facility', entityId: rows[0].id, after: rows[0] });
      return rows[0];
    });
    res.status(201).json(camel(facility));
  },
);

export default router;
