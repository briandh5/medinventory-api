import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { unauthorized, forbidden } from '../lib/errors.js';

export function signToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

/** Verifies the Bearer token and loads the user, so a deactivated account loses access immediately. */
export async function authenticate(req, _res, next) {
  try {
    const header = req.get('authorization') ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw unauthorized();
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw unauthorized('Invalid or expired token');
    }
    const { rows } = await query(
      'SELECT id, email, name, role FROM users WHERE id = $1 AND active',
      [Number(payload.sub)],
    );
    if (!rows[0]) throw unauthorized('User no longer active');
    req.user = rows[0];
    next();
  } catch (err) {
    next(err);
  }
}

/** Role-based authorization: authorize('admin', 'pharmacist'). */
export const authorize =
  (...roles) =>
  (req, _res, next) =>
    roles.includes(req.user?.role) ? next() : next(forbidden());
