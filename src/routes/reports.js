import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { validate } from '../middleware/validate.js';
import { camel } from '../lib/case.js';
import { id } from '../lib/schemas.js';

const router = Router();

/** Lots with stock that expire within N days (and already-expired ones still on the shelf). */
router.get(
  '/expiring',
  validate({ query: z.object({ days: z.coerce.number().int().min(1).max(730).default(90), facilityId: id.optional() }) }),
  async (req, res) => {
    const { days, facilityId } = req.valid.query;
    const { rows } = await query(
      `SELECT l.id AS lot_id, l.lot_number, l.expiry_date, l.quantity,
              (l.expiry_date - CURRENT_DATE) AS days_to_expiry,
              CASE WHEN l.expiry_date < CURRENT_DATE THEN 'expired'
                   WHEN l.expiry_date - CURRENT_DATE <= 30 THEN 'critical'
                   ELSE 'warning' END AS severity,
              m.id AS medication_id, m.code AS medication_code, m.name AS medication_name,
              f.id AS facility_id, f.code AS facility_code
         FROM lots l
         JOIN medications m ON m.id = l.medication_id
         JOIN facilities f ON f.id = l.facility_id
        WHERE l.quantity > 0
          AND l.expiry_date <= CURRENT_DATE + $1::int
          AND ($2::int IS NULL OR l.facility_id = $2)
        ORDER BY l.expiry_date, l.id`,
      [days, facilityId ?? null],
    );
    res.json({ data: camel(rows), meta: { days, count: rows.length } });
  },
);

/** Medication/facility pairs whose usable (non-expired) stock is below the medication's minimum. */
router.get(
  '/low-stock',
  validate({ query: z.object({ facilityId: id.optional() }) }),
  async (req, res) => {
    const { facilityId } = req.valid.query;
    const { rows } = await query(
      `SELECT m.id AS medication_id, m.code AS medication_code, m.name AS medication_name, m.min_stock,
              f.id AS facility_id, f.code AS facility_code,
              COALESCE(SUM(l.quantity) FILTER (WHERE l.expiry_date >= CURRENT_DATE), 0)::int AS usable_stock
         FROM medications m
         CROSS JOIN facilities f
         LEFT JOIN lots l ON l.medication_id = m.id AND l.facility_id = f.id
        WHERE m.min_stock > 0 AND ($1::int IS NULL OR f.id = $1)
        GROUP BY m.id, f.id
       HAVING COALESCE(SUM(l.quantity) FILTER (WHERE l.expiry_date >= CURRENT_DATE), 0) < m.min_stock
        ORDER BY f.code, m.name`,
      [facilityId ?? null],
    );
    res.json({ data: camel(rows), meta: { count: rows.length } });
  },
);

export default router;
