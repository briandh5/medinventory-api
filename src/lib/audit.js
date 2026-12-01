/**
 * Writes an audit entry using the caller's transaction client, so the audit row
 * and the change it describes are committed (or rolled back) together.
 */
export async function audit(client, req, { action, entity, entityId, before = null, after = null }) {
  await client.query(
    `INSERT INTO audit_log (user_id, action, entity, entity_id, before, after, request_id, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      req.user?.id ?? null,
      action,
      entity,
      entityId == null ? null : String(entityId),
      before && JSON.stringify(before),
      after && JSON.stringify(after),
      req.id ?? null,
      req.ip ?? null,
    ],
  );
}
