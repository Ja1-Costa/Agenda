// Depois de restaurar um backup: compara os próximos atendimentos com o que já está no Google Agenda.
// Só consulta. Não cria, não altera e não apaga evento nenhum: o que confere é religado pelo identificador, e o que diverge vira
// alerta para alguém decidir. Pode rodar quantas vezes for preciso com o mesmo resultado.
import { createHash } from 'node:crypto';
import { db, EST, INSTANCE_ID, tx } from './db.js';
import { broadcast } from './events.js';
import { appEvent, appEvents, isLinked } from './google.js';
import { log } from './log.js';
import { kick, scheduleUpsert } from './sync.js';

const BACKOFF = [60_000, 5 * 60_000, 15 * 60_000, 3600_000];
const eventIdOf = (bookingId, userId) => `ag${createHash('sha256').update(`${bookingId}|pro|${userId}`).digest('hex').slice(0, 40)}`;
export const needsReconcile = (userId) => Boolean(db.prepare("SELECT 1 FROM reconcile_state WHERE user_id = ? AND status = 'pending'").get(userId));

/** Próximos atendimentos que vieram do backup. Os marcados depois da restauração seguem a fila normal. */
const recovered = (proId, now, restoredAt) => db.prepare("SELECT * FROM bookings WHERE establishment_id = ? AND pro_id = ? AND status = 'confirmed' AND start > ? AND created_at < ? AND id NOT IN (SELECT booking_id FROM sync_jobs)").all(EST, proId, now, restoredAt);

async function reconcile(state) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(state.user_id), now = Date.now();
  if (!isLinked(user)) return; // sem agenda conectada agora: a comparação espera, e nada é enviado antes dela
  const restoredAt = Number(db.prepare("SELECT value FROM instance WHERE key = 'restored_at'").get()?.value) || 0;
  let events;
  const extra = new Map(); // atendimentos que a lista não trouxe, consultados um a um
  try {
    events = await appEvents(user, now - 86400_000);
    const ids = new Set(events.map((e) => e.id)), known = new Set(events.map((e) => e.bookingId));
    for (const b of recovered(state.pro_id, now, restoredAt)) { const id = b.gcal_pro_event || eventIdOf(b.id, user.id); if (!ids.has(id) && !known.has(b.id)) extra.set(b.id, await appEvent(user, id)); }
  } catch (err) {
    db.prepare('UPDATE reconcile_state SET attempts = attempts + 1, last_at = ?, next_at = ? WHERE user_id = ?').run(now, now + BACKOFF[Math.min(state.attempts, BACKOFF.length - 1)], state.user_id);
    log.warn('restore.reconcile_failed', { pro: state.pro_id, message: err.message });
    broadcast({ type: 'sync' });
    return;
  }
  const byId = new Map(events.map((e) => [e.id, e])), byBooking = new Map(events.map((e) => [e.bookingId, e]));
  const found = tx(() => {
    const seen = new Map(db.prepare('SELECT * FROM restore_items WHERE user_id = ?').all(user.id).map((x) => [x.id, x])), items = [], settled = new Set();
    for (const b of recovered(state.pro_id, now, restoredAt)) {
      const id = b.gcal_pro_event || eventIdOf(b.id, user.id), one = extra.get(b.id), ev = byId.get(id) || byBooking.get(b.id) || (one && !one.gone ? one : null);
      if (ev) { // já existe: religa pelo identificador, e nenhuma alteração futura cria um segundo evento
        settled.add(ev.id);
        db.prepare('UPDATE bookings SET gcal_pro_event = ? WHERE id = ?').run(ev.id, b.id);
        if (ev.start !== b.start || ev.end !== b.end) items.push({ kind: 'changed', booking: b.id, event: ev.id, start: ev.start, end: ev.end });
      } else if (one?.gone || b.gcal_pro_event) items.push({ kind: 'missing', booking: b.id, start: b.start, end: b.end }); // esteve lá e não está mais
      else if (extra.has(b.id)) scheduleUpsert(b); // nunca chegou ao Google: segue o envio normal
    }
    for (const ev of events) {
      if (ev.end <= now || settled.has(ev.id) || (ev.instance && ev.instance !== INSTANCE_ID)) continue; // o de outro estabelecimento é um compromisso externo comum
      const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(ev.bookingId);
      if (b && b.status !== 'cancelled' && b.pro_id === state.pro_id && b.start === ev.start && b.end === ev.end) continue;
      if (b && (b.created_at >= restoredAt || db.prepare('SELECT 1 FROM sync_jobs WHERE booking_id = ? AND user_id = ?').get(b.id, user.id))) continue; // posterior à restauração: a fila cuida
      items.push({ kind: 'unmatched', event: ev.id, start: ev.start, end: ev.end, summary: ev.summary }); // marcado, movido de pessoa ou de dia depois do backup
    }
    db.prepare('DELETE FROM restore_items WHERE user_id = ?').run(user.id);
    for (const x of items) {
      const id = createHash('sha256').update([x.kind, x.booking, x.event, x.start, x.end].join('|')).digest('hex').slice(0, 24), old = seen.get(id); // a mesma divergência mantém a ciência já dada
      db.prepare('INSERT INTO restore_items (id, user_id, pro_id, kind, booking_id, event_id, start, end, summary, found_at, acked_at, acked_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(id, user.id, state.pro_id, x.kind, x.booking || null, x.event || null, x.start, x.end, x.summary || null, old?.found_at || now, old?.acked_at || null, old?.acked_by || null);
    }
    db.prepare("UPDATE reconcile_state SET status = 'done', last_at = ?, attempts = attempts + 1 WHERE user_id = ?").run(now, user.id);
    return items.length;
  });
  log.info('restore.reconciled', { pro: state.pro_id, events: events.length, differences: found });
  kick();
  broadcast({ type: 'sync' });
}

let running = null;
export function reconcilePending() {
  running ??= (async () => {
    await null;
    try { for (const s of db.prepare("SELECT * FROM reconcile_state WHERE status = 'pending' AND next_at <= ?").all(Date.now())) await reconcile(s); } finally { running = null; }
  })();
  return running;
}
/** Tenta agora: a pessoa reconectou ou alguém pediu para conferir de novo. */
export function reconcileSoon(userId) {
  db.prepare("UPDATE reconcile_state SET status = 'pending', next_at = 0, acked_at = NULL WHERE user_id = ?").run(userId);
  setTimeout(() => reconcilePending().catch((err) => log.error('restore.reconcile', { message: err.message })), 0);
}
