import { Router } from 'express';
import { z } from 'zod';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { id, qty } from '../lib/schemas.js';
import { dispense } from '../services/inventory.js';

const router = Router();

router.post(
  '/',
  authorize('admin', 'pharmacist'),
  validate({
    body: z.object({
      facilityId: id,
      medicationId: id,
      quantity: qty,
      reason: z.string().trim().max(500).optional(),
      prescriptionRef: z.string().trim().min(3).max(60).optional(),
    }),
  }),
  async (req, res) => {
    res.status(201).json(await dispense(req, req.valid.body));
  },
);

export default router;
