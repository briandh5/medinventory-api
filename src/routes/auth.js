import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { authenticate, signToken } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { unauthorized } from '../lib/errors.js';
import { config } from '../config.js';

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.env === 'test' ? 1000 : 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) =>
    res.status(429).json({ error: { code: 'TOO_MANY_REQUESTS', message: 'Too many login attempts', requestId: req.id } }),
});

// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

router.post(
  '/login',
  loginLimiter,
  validate({ body: z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1) }) }),
  async (req, res) => {
    const { email, password } = req.valid.body;
    const { rows } = await query('SELECT * FROM users WHERE email = $1 AND active', [email]);
    const user = rows[0];
    const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw unauthorized('Invalid email or password');
    res.json({
      token: signToken(user),
      tokenType: 'Bearer',
      expiresIn: config.jwtExpiresIn,
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  },
);

router.get('/me', authenticate, (req, res) => res.json(req.user));

export default router;
