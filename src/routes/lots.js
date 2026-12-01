import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { camel } from '../lib/case.js';
import { notFound } from '../lib/errors.js';
import { page, paginationSchema } from '../lib/pagination.js';
import { id, idParams, isoDate, qty, reason } from '../lib/schemas.js';
import { adjustLot, disposeLot, receiveLot } from '../services/inventory.js';

const router = Router();
const canMoveStock = authorize('admin', 'pharmacist');

router.get(
  '/',
  validate({
    query: z.object({
      facilityId: id.optional(),
      medicationId: id.optional(),
      status: z.enum(['usable', 'expired', 'empty', 'all']).default('usable'),
      ...paginationSchema,
    }),
  }),
  async (req, res) => {
    const { facilityId, medicationId, status, limit, offset } = req.valid.query;
    const statusSql = {
      usable: 'l.quantity > 0 AND l.expiry_date >= CURRENT_DATE',
      expired: 'l.quantity > 0 AND l.expiry_date < CURRENT_DATE',
      empty: 'l.quantity = 0',
      all: 'TRUE',
    }[status];
    const where = `($1::int IS NULL OR l.facility_id = $1) AND ($2::int IS NULL OR l.medication_id = $2) AND ${statusSql}`;
    const filters = [facilityId ?? null, medicationId ?? null];
    const [{ rows }, { rows: count }] = await Promise.all([
      query(
        `SELECT l.*, m.name AS medication_name, f.code AS facility_code,
                (l.expiry_date - CURRENT_DATE) AS days_to_expiry
           FROM lots l
           JOIN medications m ON m.id = l.medication_id
           JOIN facilities f ON f.id = l.facility_id
          WHERE ${where}
          ORDER BY l.expiry_date, l.id LIMIT $3 OFFSET $4`,
        [...filters, limit, offset],
      ),
      query(`SELECT COUNT(*)::int AS n FROM lots l WHERE ${where}`, filters),
    ]);
    res.json(page(camel(rows), count[0].n, { limit, offset }));
  },
);

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const { id: lotId } = req.valid.params;
  const { rows: [lot] } = await query('SELECT * FROM lots WHERE id = $1', [lotId]);
  if (!lot) throw notFound('Lot');
  const { rows: movements } = await query(
    `SELECT s.id, s.type, s.quantity, s.reason, s.created_at, u.name AS user_name
       FROM stock_movements s JOIN users u ON u.id = s.user_id
      WHERE s.lot_id = $1 ORDER BY s.created_at, s.id`,
    [lotId],
  );
  res.json(camel({ ...lot, movements }));
});

router.post(
  '/',
  canMoveStock,
  validate({
    body: z.object({
      medicationId: id,
      facilityId: id,
      lotNumber: z.string().trim().min(1).max(60).toUpperCase(),
      expiryDate: isoDate,
      quantity: qty,
      reason: reason.optional(),
    }),
  }),
  async (req, res) => {
    const result = await receiveLot(req, req.valid.body);
    res.status(result.created ? 201 : 200).json(camel(result));
  },
);

router.post(
  '/:id/adjust',
  canMoveStock,
  validate({
    params: idParams,
    body: z.object({
      delta: z.number().int().refine((n) => n !== 0, 'delta cannot be 0'),
      reason,
    }),
  }),
  async (req, res) => {
    res.json(camel(await adjustLot(req, req.valid.params.id, req.valid.body)));
  },
);

router.post(
  '/:id/dispose',
  canMoveStock,
  validate({ params: idParams, body: z.object({ quantity: qty.optional(), reason }) }),
  async (req, res) => {
    res.json(camel(await disposeLot(req, req.valid.params.id, req.valid.body)));
  },
);

export default router;
