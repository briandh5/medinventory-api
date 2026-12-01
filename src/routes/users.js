import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { query, withTransaction } from '../db/pool.js';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { audit } from '../lib/audit.js';
import { camel } from '../lib/case.js';
import { badRequest, notFound } from '../lib/errors.js';
import { idParams } from '../lib/schemas.js';

const router = Router();
const role = z.enum(['admin', 'pharmacist', 'auditor']);
const PUBLIC = 'id, email, name, role, active, created_at';

router.use(authorize('admin'));

router.get('/', async (_req, res) => {
  const { rows } = await query(`SELECT ${PUBLIC} FROM users ORDER BY id`);
  res.json({ data: camel(rows) });
});

router.post(
  '/',
  validate({
    body: z.object({
      email: z.string().email().toLowerCase(),
      name: z.string().trim().min(2).max(120),
      password: z.string().min(10, 'Password must be at least 10 characters').max(200),
      role,
    }),
  }),
  async (req, res) => {
    const { email, name, password, role: r } = req.valid.body;
    const hash = await bcrypt.hash(password, 10);
    const user = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING ${PUBLIC}`,
        [email, name, hash, r],
      );
      await audit(client, req, { action: 'user.create', entity: 'user', entityId: rows[0].id, after: rows[0] });
      return rows[0];
    });
    res.status(201).json(camel(user));
  },
);

router.patch(
  '/:id',
  validate({
    params: idParams,
    body: z.object({ role: role.optional(), active: z.boolean().optional() }).strict(),
  }),
  async (req, res) => {
    const { id } = req.valid.params;
    const changes = req.valid.body;
    if (id === req.user.id && (changes.active === false || (changes.role && changes.role !== 'admin'))) {
      throw badRequest('Admins cannot demote or deactivate themselves');
    }
    const user = await withTransaction(async (client) => {
      const { rows: [before] } = await client.query(`SELECT ${PUBLIC} FROM users WHERE id = $1 FOR UPDATE`, [id]);
      if (!before) throw notFound('User');
      const { rows: [after] } = await client.query(
        `UPDATE users SET role = COALESCE($2, role), active = COALESCE($3, active) WHERE id = $1 RETURNING ${PUBLIC}`,
        [id, changes.role ?? null, changes.active ?? null],
      );
      await audit(client, req, { action: 'user.update', entity: 'user', entityId: id, before, after });
      return after;
    });
    res.json(camel(user));
  },
);

export default router;
