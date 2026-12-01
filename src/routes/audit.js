import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { camel } from '../lib/case.js';
import { page, paginationSchema } from '../lib/pagination.js';
import { id } from '../lib/schemas.js';

const router = Router();

router.get(
  '/',
  authorize('admin', 'auditor'),
  validate({
    query: z.object({
      entity: z.string().max(40).optional(),
      entityId: z.string().max(40).optional(),
      action: z.string().max(60).optional(),
      userId: id.optional(),
      from: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
      to: z.string().datetime({ offset: true }).or(z.string().date()).optional(),
      ...paginationSchema,
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const filters = [q.entity ?? null, q.entityId ?? null, q.action ?? null, q.userId ?? null, q.from ?? null, q.to ?? null];
    const where = `($1::text IS NULL OR a.entity = $1)
      AND ($2::text IS NULL OR a.entity_id = $2)
      AND ($3::text IS NULL OR a.action = $3)
      AND ($4::int IS NULL OR a.user_id = $4)
      AND ($5::timestamptz IS NULL OR a.created_at >= $5)
      AND ($6::timestamptz IS NULL OR a.created_at < $6)`;
    const [{ rows }, { rows: count }] = await Promise.all([
      query(
        `SELECT a.*, u.email AS user_email, u.name AS user_name
           FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
          WHERE ${where} ORDER BY a.id DESC LIMIT $7 OFFSET $8`,
        [...filters, q.limit, q.offset],
      ),
      query(`SELECT COUNT(*)::int AS n FROM audit_log a WHERE ${where}`, filters),
    ]);
    res.json(page(camel(rows), count[0].n, q));
  },
);

export default router;
