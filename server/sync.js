// Fila de sincronização com o Google Agenda. O agendamento NUNCA depende do Google: ele é gravado
// primeiro e o evento vai para esta fila, com novas tentativas espaçadas se o Google falhar.
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { db, EST, getPro, getSettings, uid } from './db.js';
import { broadcast } from './events.js';
import { deleteEvent, isLinked, upsertEvent } from './google.js';
import { log } from './log.js';

const BACKOFF = [30_000, 2 * 60_000, 10 * 60_000, 3600_000, 6 * 3600_000]; // depois disso, desiste e registra
const column = { pro: 'gcal_pro_event', client: 'gcal_client_event' };
const eventId = (bookingId, target, userId) => `ag${createHash('sha256').update(`${bookingId}|${target}|${userId}`).digest('hex').slice(0, 40)}`;

export const proUser = (proId) => db.prepare('SELECT u.* FROM staff s JOIN users u ON u.id = s.user_id WHERE s.pro_id = ? AND s.active = 1').get(proId);

function enqueue(bookingId, target, action, userId, event = null) {
  db.prepare('DELETE FROM sync_jobs WHERE booking_id = ? AND target = ? AND user_id = ?').run(bookingId, target, userId); // só a última intenção vale
  db.prepare('INSERT INTO sync_jobs (id, booking_id, target, action, user_id, event_id, next_at, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(uid('j_'), bookingId, target, action, userId, event, Date.now(), Date.now());
}

/** Chamar dentro da transação que cria ou remarca. `previous`: como o agendamento estava antes. */
export function scheduleUpsert(b, previous = null) {
  const pro = proUser(b.pro_id);
  if (previous && previous.pro_id !== b.pro_id) {
    const old = proUser(previous.pro_id);
    // Também sem evento confirmado: a criação pode estar na fila ou em andamento (enqueue descarta a pendente)
    if (old && (previous.gcal_pro_event || isLinked(old))) enqueue(b.id, 'pro', 'delete', old.id, previous.gcal_pro_event);
    db.prepare('UPDATE bookings SET gcal_pro_event = NULL WHERE id = ?').run(b.id);
  }
  if (isLinked(pro)) enqueue(b.id, 'pro', 'upsert', pro.id);
  const client = b.client_id && b.client_id !== pro?.id && db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id);
  if (isLinked(client)) enqueue(b.id, 'client', 'upsert', client.id);
}

export function scheduleDelete(b) {
  const pro = proUser(b.pro_id);
  // Mesmo sem evento confirmado aqui, uma criação pode estar em andamento: o identificador é previsível.
  if (isLinked(pro)) enqueue(b.id, 'pro', 'delete', pro.id, b.gcal_pro_event);
  const client = b.client_id && b.client_id !== pro?.id && db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id);
  if (isLinked(client)) enqueue(b.id, 'client', 'delete', client.id, b.gcal_client_event);
}

/** Reconectou a agenda: acerta os próximos horários, inclusive o que foi remarcado ou cancelado enquanto estava desconectada. */
export function requeueFor(userId) {
  const now = Date.now();
  const pro = db.prepare('SELECT pro_id FROM staff WHERE user_id = ? AND active = 1').get(userId)?.pro_id;
  const rows = db.prepare("SELECT * FROM bookings WHERE establishment_id = ? AND status IN ('confirmed', 'cancelled') AND start > ? AND (pro_id = ? OR client_id = ?)").all(EST, now, pro || '', userId);
  for (const b of rows) {
    const target = b.pro_id === pro ? 'pro' : 'client', event = b[column[target]];
    if (b.status === 'confirmed') enqueue(b.id, target, 'upsert', userId);
    else if (event) enqueue(b.id, target, 'delete', userId, event);
  }
  db.prepare("UPDATE sync_jobs SET status = 'pending', attempts = 0, next_at = ? WHERE user_id = ? AND status = 'failed'").run(now, userId);
  kick();
}

function eventBody(b, forClient) {
  const pro = getPro(EST, b.pro_id);
  const s = getSettings(EST);
  return {
    summary: forClient ? `${b.service_name} · ${s.name}` : `${b.service_name} · ${b.client_name}`,
    location: s.address ? `${s.address}${s.city ? `, ${s.city}` : ''}` : undefined,
    description: [`Profissional: ${pro?.name || ''}`, !forClient && b.client_phone && `WhatsApp: ${b.client_phone}`, b.notes && `Observações: ${b.notes}`].filter(Boolean).join('\n'),
    start: { dateTime: new Date(b.start).toISOString(), timeZone: config.timezone },
    end: { dateTime: new Date(b.end).toISOString(), timeZone: config.timezone },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] },
    extendedProperties: { private: { app: 'agenda', bookingId: b.id } },
  };
}

async function run(job) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(job.user_id);
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(job.booking_id);
  const col = column[job.target];
  if (job.action === 'delete') {
    await deleteEvent(user, job.event_id || eventId(job.booking_id, job.target, job.user_id));
    if (b?.status === 'cancelled') db.prepare(`UPDATE bookings SET ${col} = NULL WHERE id = ?`).run(job.booking_id);
    return;
  }
  if (!b || b.status === 'cancelled') return;
  if (job.target === 'pro' && proUser(b.pro_id)?.id !== user.id) return; // mudou de colaborador: não é mais desta agenda
  const id = b[col] || eventId(b.id, job.target, user.id);
  await upsertEvent(user, id, eventBody(b, job.target === 'client'));
  db.prepare(`UPDATE bookings SET ${col} = ? WHERE id = ? AND pro_id = ?`).run(id, b.id, b.pro_id); // pode ter mudado de colaborador durante o envio
}

let running = null;
export function processQueue() {
  running ??= (async () => {
    await null; // com a fila vazia o bloco terminaria antes da atribuição e `running` ficaria preso para sempre
    try {
      for (let i = 0; i < 200; i++) {
        const job = db.prepare("SELECT * FROM sync_jobs WHERE status = 'pending' AND next_at <= ? ORDER BY next_at LIMIT 1").get(Date.now());
        if (!job) return;
        try {
          await run(job);
          db.prepare('DELETE FROM sync_jobs WHERE id = ?').run(job.id);
        } catch (err) {
          const attempts = job.attempts + 1;
          const giveUp = err.permanent || attempts > BACKOFF.length;
          db.prepare('UPDATE sync_jobs SET attempts = ?, last_error = ?, status = ?, next_at = ? WHERE id = ?')
            .run(attempts, String(err.message).slice(0, 300), giveUp ? 'failed' : 'pending', Date.now() + (BACKOFF[attempts - 1] || 0), job.id);
          log.warn('google.sync_failed', { booking: job.booking_id, action: job.action, target: job.target, attempts, giveUp, message: err.message });
          if (giveUp) broadcast({ type: 'sync' });
        }
      }
    } finally { running = null; }
  })();
  return running;
}
export const kick = () => { setTimeout(() => processQueue().catch((err) => log.error('google.queue', { message: err.message })), 0); };
export const syncProblems = () => db.prepare("SELECT COUNT(*) AS n FROM sync_jobs WHERE status = 'failed'").get().n;
