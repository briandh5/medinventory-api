import { z } from 'zod';

export const id = z.coerce.number().int().positive();
export const idParams = z.object({ id });
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid date');
export const qty = z.number().int().positive().max(1_000_000);
export const reason = z.string().trim().min(3).max(500);
