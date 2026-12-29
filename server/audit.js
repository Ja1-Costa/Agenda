// Registro de operações administrativas importantes.
import { db } from './db.js';

export function audit(ctx, action, target = null, details = {}) {
  db.prepare('INSERT INTO audit_log (establishment_id, actor_user_id, actor_kind, action, target, details, ip, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(ctx?.est?.id || ctx?.establishmentId || null, ctx?.user?.id || null, ctx?.kind || 'system', action, target,
      JSON.stringify(details).slice(0, 4000), ctx?.ip || null, Date.now());
}

export function listAudit(estId, { limit = 100, before } = {}) {
  return db.prepare(`SELECT a.*, u.name AS actor_name, u.email AS actor_email FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
    WHERE a.establishment_id = ? ${before ? 'AND a.id < ?' : ''} ORDER BY a.id DESC LIMIT ?`)
    .all(...[estId, ...(before ? [before] : []), Math.min(limit, 200)])
    .map((r) => ({ ...r, details: JSON.parse(r.details) }));
}
