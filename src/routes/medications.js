import { Router } from 'express';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { audit } from '../lib/audit.js';
import { camel } from '../lib/case.js';
import { notFound } from '../lib/errors.js';
import { page, paginationSchema } from '../lib/pagination.js';
import { idParams } from '../lib/schemas.js';

const router = Router();

const medicationBody = z.object({
  code: z.string().trim().min(2).max(40).toUpperCase(),
  name: z.string().trim().min(2).max(200),
  activeIngredient: z.string().trim().min(2).max(200),
  presentation: z.string().trim().min(2).max(200),
  unit: z.string().trim().min(1).max(30).default('unit'),
  minStock: z.number().int().min(0).default(0),
  controlled: z.boolean().default(false),
});

router.get(
  '/',
  validate({ query: z.object({ q: z.string().trim().max(100).optional(), ...paginationSchema }) }),
  async (req, res) => {
    const { q, limit, offset } = req.valid.query;
    const params = [q ? `%${q}%` : null, limit, offset];
    const where = '($1::text IS NULL OR name ILIKE $1 OR active_ingredient ILIKE $1 OR code ILIKE $1)';
    const [{ rows }, { rows: count }] = await Promise.all([
      query(
        `SELECT m.*,
                COALESCE((SELECT SUM(quantity) FROM lots l
                           WHERE l.medication_id = m.id AND l.expiry_date >= CURRENT_DATE), 0)::int AS usable_stock
           FROM medications m WHERE ${where} ORDER BY name LIMIT $2 OFFSET $3`,
        params,
      ),
      query(`SELECT COUNT(*)::int AS n FROM medications WHERE ${where}`, [params[0]]),
    ]);
    res.json(page(camel(rows), count[0].n, { limit, offset }));
  },
);

router.get('/:id', validate({ params: idParams }), async (req, res) => {
  const { id } = req.valid.params;
  const { rows: [medication] } = await query('SELECT * FROM medications WHERE id = $1', [id]);
  if (!medication) throw notFound('Medication');
  const { rows: stock } = await query(
    `SELECT f.id AS facility_id, f.code AS facility_code, f.name AS facility_name,
            COALESCE(SUM(l.quantity) FILTER (WHERE l.expiry_date >= CURRENT_DATE), 0)::int AS usable,
            COALESCE(SUM(l.quantity) FILTER (WHERE l.expiry_date <  CURRENT_DATE), 0)::int AS expired,
            MIN(l.expiry_date) FILTER (WHERE l.quantity > 0 AND l.expiry_date >= CURRENT_DATE) AS next_expiry
       FROM lots l JOIN facilities f ON f.id = l.facility_id
      WHERE l.medication_id = $1
      GROUP BY f.id ORDER BY f.code`,
    [id],
  );
  res.json(camel({ ...medication, stock_by_facility: stock }));
});

router.post('/', authorize('admin'), validate({ body: medicationBody }), async (req, res) => {
  const b = req.valid.body;
  const medication = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO medications (code, name, active_ingredient, presentation, unit, min_stock, controlled)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [b.code, b.name, b.activeIngredient, b.presentation, b.unit, b.minStock, b.controlled],
    );
    await audit(client, req, { action: 'medication.create', entity: 'medication', entityId: rows[0].id, after: rows[0] });
    return rows[0];
  });
  res.status(201).json(camel(medication));
});

const COLUMNS = {
  name: 'name',
  activeIngredient: 'active_ingredient',
  presentation: 'presentation',
  unit: 'unit',
  minStock: 'min_stock',
  controlled: 'controlled',
};

router.patch(
  '/:id',
  authorize('admin'),
  validate({
    params: idParams,
    body: medicationBody
      .omit({ code: true })
      .partial()
      .strict()
      .refine((b) => Object.keys(b).length > 0, 'Send at least one field'),
  }),
  async (req, res) => {
    const { id } = req.valid.params;
    // Only explicitly sent keys are updated (zod defaults do not apply on .partial()).
    const entries = Object.entries(req.valid.body).filter(([, v]) => v !== undefined);
    const medication = await withTransaction(async (client) => {
      const { rows: [before] } = await client.query('SELECT * FROM medications WHERE id = $1 FOR UPDATE', [id]);
      if (!before) throw notFound('Medication');
      const sets = entries.map(([k], i) => `${COLUMNS[k]} = $${i + 2}`);
      const { rows: [after] } = await client.query(
        `UPDATE medications SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, ...entries.map(([, v]) => v)],
      );
      await audit(client, req, { action: 'medication.update', entity: 'medication', entityId: id, before, after });
      return after;
    });
    res.json(camel(medication));
  },
);

export default router;
