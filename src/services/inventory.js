import { withTransaction } from '../db/pool.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';

async function getMedication(client, id) {
  const { rows } = await client.query('SELECT * FROM medications WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Medication');
  return rows[0];
}

async function assertFacility(client, id) {
  const { rowCount } = await client.query('SELECT 1 FROM facilities WHERE id = $1', [id]);
  if (!rowCount) throw notFound('Facility');
}

async function recordMovement(client, req, { lotId, type, quantity, reason }) {
  const { rows } = await client.query(
    `INSERT INTO stock_movements (lot_id, type, quantity, reason, user_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [lotId, type, quantity, reason ?? null, req.user.id],
  );
  return rows[0];
}

/**
 * Receives stock into a lot. A new lot number creates the lot; a known lot number
 * adds to it, as long as the expiry date matches what was recorded before.
 */
export function receiveLot(req, { medicationId, facilityId, lotNumber, expiryDate, quantity, reason }) {
  return withTransaction(async (client) => {
    await getMedication(client, medicationId);
    await assertFacility(client, facilityId);

    const { rows: today } = await client.query('SELECT CURRENT_DATE::text AS d');
    if (expiryDate < today[0].d) {
      throw unprocessable('Cannot receive a lot that is already expired', { expiryDate });
    }

    const { rows: existing } = await client.query(
      `SELECT * FROM lots WHERE medication_id = $1 AND facility_id = $2 AND lot_number = $3 FOR UPDATE`,
      [medicationId, facilityId, lotNumber],
    );

    let lot;
    if (existing[0]) {
      if (existing[0].expiry_date !== expiryDate) {
        throw conflict('Lot already exists with a different expiry date', {
          lotNumber,
          recordedExpiry: existing[0].expiry_date,
        });
      }
      ({ rows: [lot] } = await client.query(
        'UPDATE lots SET quantity = quantity + $2 WHERE id = $1 RETURNING *',
        [existing[0].id, quantity],
      ));
    } else {
      ({ rows: [lot] } = await client.query(
        `INSERT INTO lots (medication_id, facility_id, lot_number, expiry_date, quantity)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [medicationId, facilityId, lotNumber, expiryDate, quantity],
      ));
    }

    const movement = await recordMovement(client, req, { lotId: lot.id, type: 'receive', quantity, reason });
    await audit(client, req, {
      action: 'lot.receive',
      entity: 'lot',
      entityId: lot.id,
      before: existing[0] ?? null,
      after: lot,
    });
    return { lot, movement, created: !existing[0] };
  });
}

/**
 * Dispenses a medication from a facility using FEFO (first expired, first out).
 * Rows are locked FOR UPDATE, so two concurrent dispenses can never oversell a lot.
 * All or nothing: if the usable stock is short, nothing is taken.
 */
export function dispense(req, { facilityId, medicationId, quantity, reason, prescriptionRef }) {
  return withTransaction(async (client) => {
    const medication = await getMedication(client, medicationId);
    await assertFacility(client, facilityId);
    if (medication.controlled && !prescriptionRef) {
      throw unprocessable('Controlled medication requires a prescriptionRef');
    }

    const { rows: lots } = await client.query(
      `SELECT * FROM lots
        WHERE facility_id = $1 AND medication_id = $2
          AND quantity > 0 AND expiry_date >= CURRENT_DATE
        ORDER BY expiry_date, id
        FOR UPDATE`,
      [facilityId, medicationId],
    );

    const available = lots.reduce((sum, l) => sum + l.quantity, 0);
    if (available < quantity) {
      throw conflict('Insufficient non-expired stock', { requested: quantity, available });
    }

    const note = [reason, prescriptionRef && `Rx ${prescriptionRef}`].filter(Boolean).join(' · ') || null;
    const allocations = [];
    let remaining = quantity;
    for (const lot of lots) {
      if (remaining === 0) break;
      const take = Math.min(lot.quantity, remaining);
      const { rows: [updated] } = await client.query(
        'UPDATE lots SET quantity = quantity - $2 WHERE id = $1 RETURNING *',
        [lot.id, take],
      );
      await recordMovement(client, req, { lotId: lot.id, type: 'dispense', quantity: -take, reason: note });
      allocations.push({
        lotId: lot.id,
        lotNumber: lot.lot_number,
        expiryDate: lot.expiry_date,
        quantity: take,
        remainingInLot: updated.quantity,
      });
      remaining -= take;
    }

    await audit(client, req, {
      action: 'stock.dispense',
      entity: 'medication',
      entityId: medicationId,
      after: { facilityId, quantity, reason: reason ?? null, prescriptionRef: prescriptionRef ?? null, allocations },
    });
    return { medicationId, facilityId, quantity, allocations };
  });
}

/** Manual correction after a physical count. delta is signed. */
export function adjustLot(req, lotId, { delta, reason }) {
  return withTransaction(async (client) => {
    const { rows: [before] } = await client.query('SELECT * FROM lots WHERE id = $1 FOR UPDATE', [lotId]);
    if (!before) throw notFound('Lot');
    if (before.quantity + delta < 0) {
      throw conflict('Adjustment would make stock negative', { current: before.quantity, delta });
    }
    const { rows: [after] } = await client.query(
      'UPDATE lots SET quantity = quantity + $2 WHERE id = $1 RETURNING *',
      [lotId, delta],
    );
    await recordMovement(client, req, { lotId, type: 'adjust', quantity: delta, reason });
    await audit(client, req, { action: 'lot.adjust', entity: 'lot', entityId: lotId, before, after });
    return after;
  });
}

/** Removes stock from circulation (expired, damaged, recalled). Defaults to the whole lot. */
export function disposeLot(req, lotId, { quantity, reason }) {
  return withTransaction(async (client) => {
    const { rows: [before] } = await client.query('SELECT * FROM lots WHERE id = $1 FOR UPDATE', [lotId]);
    if (!before) throw notFound('Lot');
    const amount = quantity ?? before.quantity;
    if (amount === 0) throw conflict('Lot is already empty');
    if (amount > before.quantity) {
      throw conflict('Cannot dispose more than the lot holds', { current: before.quantity, requested: amount });
    }
    const { rows: [after] } = await client.query(
      'UPDATE lots SET quantity = quantity - $2 WHERE id = $1 RETURNING *',
      [lotId, amount],
    );
    await recordMovement(client, req, { lotId, type: 'dispose', quantity: -amount, reason });
    await audit(client, req, { action: 'lot.dispose', entity: 'lot', entityId: lotId, before, after });
    return after;
  });
}
