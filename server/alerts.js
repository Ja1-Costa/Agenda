// Situação de cada atendimento no Google Agenda, conflitos externos e alertas para a gestão.
// O sistema interno é a fonte principal: nada aqui cancela ou remarca. Quem decide é o estabelecimento.
import { audit } from './audit.js';
import { config } from './config.js';
import { db, EST } from './db.js';
import { broadcast } from './events.js';
import { busyIntervals, isLinked, tracksCalendar } from './google.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { requirePerm } from './permissions.js';
import { proUser } from './pro-user.js';
import { parse, v } from './validate.js';

export const STATES = {
  pending: 'Enviando ao Google Agenda', synced: 'No Google Agenda', retrying: 'Não chegou ao Google; nova tentativa marcada', failed: 'Não chegou ao Google Agenda',
  reconnect: 'Aguardando reconexão da conta Google', conflict: 'Possível conflito com outro compromisso',
};
const COLUMN = { pro: 'gcal_pro_event', client: 'gcal_client_event' };

function jobState(job, calendarStatus) {
  if (calendarStatus === 'error') return 'reconnect';
  return job.status === 'failed' ? 'failed' : job.attempts ? 'retrying' : 'pending';
}
const conflictOf = (b) => db.prepare('SELECT * FROM agenda_conflicts WHERE booking_id = ? AND booking_start = ? AND pro_id = ?').get(b.id, b.start, b.pro_id);

/** Profissional e consumidor separados. null: a pessoa não conectou uma agenda. */
export function syncStatus(b) {
  const one = (target, user) => {
    if (!tracksCalendar(user)) return null;
    const job = db.prepare('SELECT * FROM sync_jobs WHERE booking_id = ? AND target = ? AND user_id = ?').get(b.id, target, user.id);
    const conflict = target === 'pro' && b.status === 'confirmed' && conflictOf(b);
    const state = job ? jobState(job, user.calendar_status) : conflict ? 'conflict' : b[COLUMN[target]] ? 'synced' : user.calendar_status === 'error' ? 'reconnect' : null;
    return state && { state, label: STATES[state], attempts: job?.attempts || 0, lastAt: job?.last_at || null, nextAt: state === 'retrying' ? job.next_at : null };
  };
  const pro = proUser(b.pro_id), client = b.client_id && b.client_id !== pro?.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id) : null;
  return { pro: one('pro', pro), client: one('client', client) };
}

const TEXT = {
  sync: ['Atenção: agendamento aguardando sincronização', 'O atendimento foi registrado normalmente, mas ainda não apareceu no Google Agenda. Vamos tentar sincronizá-lo novamente. Confira o horário e, caso necessário, ajuste o atendimento diretamente na agenda do estabelecimento.'],
  failed: ['Atenção: agendamento fora do Google Agenda', 'O atendimento foi registrado normalmente, mas não apareceu no Google Agenda depois de várias tentativas. Confira o horário e tente de novo quando quiser.'],
  reconnect: ['Atenção: Google Agenda desconectado', 'O atendimento foi registrado normalmente, mas a conta Google do profissional precisa ser reconectada em Minha conta. Até lá, confira os compromissos pessoais diretamente com a pessoa.'],
  removal: ['Atenção: horário antigo ainda no Google Agenda', 'O atendimento foi cancelado ou mudou de profissional aqui, mas ainda aparece em um Google Agenda. Vamos tentar removê-lo novamente.'],
  changed: ['Atenção: horário diferente no Google Agenda', 'Depois da restauração, este atendimento está em um horário aqui e em outro no Google Agenda. Nada foi alterado. Confira com o cliente qual é o certo: remarque aqui ou envie o horário do sistema ao Google.'],
  missing: ['Atenção: atendimento que não está no Google Agenda', 'Este atendimento foi recuperado do backup, mas não existe mais no Google Agenda. Ele pode ter sido cancelado depois da data do backup. Nada foi recriado. Confirme com o cliente antes de manter ou cancelar.'],
  unmatched: ['Atenção: horário no Google que não está no sistema', 'Pode ser um atendimento marcado ou mudado depois da data do backup. Nada foi criado nem apagado, e o horário continua bloqueado. Para agendar de novo aqui, apague antes o evento no Google Agenda da pessoa.'],
  unchecked: ['Atenção: Google Agenda ainda não conferido', 'Depois da restauração, não foi possível comparar os atendimentos com o Google Agenda. Vamos tentar de novo. Enquanto isso, confira os próximos horários diretamente com o profissional.'],
  conflict: ['Atenção: possível conflito de horário', 'Foi identificado outro compromisso no Google Agenda durante o período deste atendimento. Confira sua disponibilidade e decida se deseja manter, remarcar ou cancelar o agendamento.'],
};

/** Um alerta por atendimento e tipo. Some quando a situação se resolve ou quando alguém dá ciência; volta se ela mudar. */
export function alerts(now = Date.now()) {
  const acked = new Map(db.prepare('SELECT booking_id, kind, variant, signature FROM alert_acks').all().map((a) => [`${a.booking_id}|${a.kind}|${a.variant}`, a.signature])), out = [];
  const push = (kind, variant, b, extra = {}) => {
    const signature = `${variant}:${b.start}:${b.pro_id}${extra.periods ? `:${extra.periods}` : ''}`;
    if (acked.get(`${b.id}|${kind}|${variant}`) !== signature) out.push({ kind, variant, title: TEXT[variant][0], text: TEXT[variant][1], bookingId: b.id, signature, ...extra });
  };
  for (const j of db.prepare(`SELECT j.*, u.calendar_status FROM sync_jobs j JOIN users u ON u.id = j.user_id JOIN bookings b ON b.id = j.booking_id
    WHERE j.target = 'pro' AND b.end > ? AND (j.status = 'failed' OR j.attempts > 0 OR u.calendar_status = 'error') ORDER BY b.start`).all(now)) {
    const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(j.booking_id), state = jobState(j, j.calendar_status);
    if (j.action === 'delete') { if (state !== 'reconnect' || j.event_id) push('sync', 'removal', b, { lastAt: j.last_at, nextAt: j.status === 'pending' ? j.next_at : null }); } else if (b.status === 'confirmed') push('sync', state === 'reconnect' ? 'reconnect' : state === 'failed' ? 'failed' : 'sync', b, { lastAt: j.last_at, nextAt: state === 'retrying' ? j.next_at : null });
  }
  for (const c of db.prepare("SELECT c.* FROM agenda_conflicts c JOIN bookings b ON b.id = c.booking_id WHERE b.status = 'confirmed' AND b.start = c.booking_start AND b.pro_id = c.pro_id AND NOT EXISTS (SELECT 1 FROM restore_items r WHERE r.booking_id = b.id AND r.kind = 'changed' AND r.acked_at IS NULL) AND b.end > ? ORDER BY b.start").all(now)) {
    push('conflict', 'conflict', db.prepare('SELECT * FROM bookings WHERE id = ?').get(c.booking_id), { start: c.start, end: c.end, periods: c.periods });
  }
  // Restauração: divergências e agendas que ainda não puderam ser conferidas
  for (const x of db.prepare('SELECT * FROM restore_items WHERE acked_at IS NULL AND end > ? ORDER BY start').all(now)) {
    const b = x.booking_id && db.prepare('SELECT * FROM bookings WHERE id = ?').get(x.booking_id);
    if (b && (b.status !== 'confirmed' || b.end <= now)) continue; // já decidido
    out.push({ kind: 'restore', variant: x.kind, title: TEXT[x.kind][0], text: TEXT[x.kind][1], bookingId: x.booking_id, itemId: x.id, proId: x.pro_id, start: x.start, end: x.end, summary: x.summary });
  }
  for (const s of db.prepare("SELECT * FROM reconcile_state WHERE status = 'pending' AND acked_at IS NULL AND (attempts > 0 OR user_id IN (SELECT id FROM users WHERE calendar_status = 'error'))").all()) {
    out.push({ kind: 'restore', variant: 'unchecked', title: TEXT.unchecked[0], text: TEXT.unchecked[1], bookingId: null, itemId: `agenda:${s.user_id}`, proId: s.pro_id });
  }
  // O mesmo atendimento pode ter saído de uma agenda e faltar em outra: um aviso basta
  return out.filter((a, i) => a.itemId || out.findIndex((x) => x.bookingId === a.bookingId && x.kind === a.kind) === i);
}

export function acknowledge(ctx, body) {
  requirePerm(ctx, 'agenda.all');
  const f = parse(body, { bookingId: v.id(), kind: v.oneOf(['sync', 'conflict']) }, { required: ['bookingId', 'kind'] });
  const a = alerts().find((x) => x.bookingId === f.bookingId && x.kind === f.kind);
  if (!a) return { ok: true }; // já resolvido
  db.prepare('INSERT INTO alert_acks (booking_id, kind, variant, signature, user_id, at) VALUES (?,?,?,?,?,?) ON CONFLICT(booking_id, kind, variant) DO UPDATE SET signature = excluded.signature, user_id = excluded.user_id, at = excluded.at')
    .run(f.bookingId, f.kind, a.variant, a.signature, ctx.user.id, Date.now());
  audit(ctx, 'agenda.alert_acknowledged', f.bookingId, { kind: f.kind, variant: a.variant });
  broadcast({ type: 'sync' });
  return { ok: true };
}

/** Divergência da restauração: dar ciência, ou enviar ao Google o que está no sistema (só por decisão de alguém). */
export function resolveRestoreItem(ctx, body, send) {
  requirePerm(ctx, 'agenda.all');
  const f = parse(body, { itemId: v.text(80, { min: 1 }), action: v.oneOf(['ack', 'push', 'retry']) }, { required: ['itemId', 'action'] }), now = Date.now();
  if (f.itemId.startsWith('agenda:')) {
    const s = db.prepare('SELECT * FROM reconcile_state WHERE user_id = ?').get(f.itemId.slice(7));
    if (!s) throw new HttpError(404, 'Conferência não encontrada');
    if (f.action === 'ack') db.prepare('UPDATE reconcile_state SET acked_at = ? WHERE user_id = ?').run(now, s.user_id); else send.reconcile(s.user_id);
  } else {
    if (f.action === 'retry') throw new HttpError(400, 'Escolha entre conferir e enviar ao Google');
    const x = db.prepare('SELECT * FROM restore_items WHERE id = ?').get(f.itemId), b = x?.booking_id && db.prepare("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed'").get(x.booking_id);
    if (!x) throw new HttpError(404, 'Este aviso já foi resolvido');
    if (f.action === 'ack') db.prepare('UPDATE restore_items SET acked_at = ?, acked_by = ? WHERE id = ?').run(now, ctx.user.id, x.id);
    else { if (!b) throw new HttpError(409, 'Não há atendimento confirmado para enviar'); db.prepare('DELETE FROM restore_items WHERE id = ?').run(x.id); send.upsert(b); }
  }
  audit(ctx, 'restore.item_resolved', f.itemId, { action: f.action });
  broadcast({ type: 'sync' });
  return { ok: true };
}

/* ───────────── Compromissos externos em cima de atendimentos confirmados ───────────── */
function clearConflict(id) {
  // A ciência sai junto: se outro compromisso aparecer no mesmo horário, é uma situação nova
  db.prepare("DELETE FROM alert_acks WHERE booking_id = ? AND kind = 'conflict'").run(id);
  if (db.prepare('DELETE FROM agenda_conflicts WHERE booking_id = ?').run(id).changes) broadcast({ type: 'sync' });
}
function saveConflict(b, busy) {
  const hits = busy.filter((e) => e.booking !== b.id && e.start < b.end && b.start < e.end).sort((x, y) => x.start - y.start || x.end - y.end), old = conflictOf(b);
  if (!hits.length) return clearConflict(b.id);
  const periods = [...new Set(hits.map((e) => `${e.start}-${e.end}`))].join(','); // todos, e não só o primeiro: um a mais também é novidade
  if (old?.periods === periods) return undefined;
  db.prepare('INSERT OR REPLACE INTO agenda_conflicts (booking_id, booking_start, pro_id, start, end, periods, detected_at) VALUES (?,?,?,?,?,?,?)').run(b.id, b.start, b.pro_id, hits[0].start, Math.max(...hits.map((e) => e.end)), periods, Date.now());
  log.warn('agenda.external_conflict', { booking: b.id });
  return broadcast({ type: 'sync' });
}
export async function checkConflict(bookingId) {
  const b = db.prepare("SELECT * FROM bookings WHERE id = ? AND status = 'confirmed' AND end > ?").get(bookingId, Date.now()), user = b && proUser(b.pro_id);
  if (!isLinked(user)) return;
  const busy = await busyIntervals(user, b.start - 86400_000, b.end + 86400_000, { fresh: true });
  const now = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId); // pode ter mudado durante a consulta
  if (now.start === b.start && now.pro_id === b.pro_id && now.status === 'confirmed') saveConflict(now, busy);
}
/** De tempos em tempos: um compromisso criado no Google depois do agendamento também precisa aparecer. Uma consulta por agenda. */
let sweeping = false;
export async function sweepConflicts() {
  if (sweeping || !config.googleEnabled) return;
  sweeping = true;
  try {
    const now = Date.now();
    for (const { pro_id: proId, last } of db.prepare("SELECT pro_id, MAX(end) AS last FROM bookings WHERE establishment_id = ? AND status = 'confirmed' AND end > ? GROUP BY pro_id").all(EST, now)) {
      const user = proUser(proId);
      if (!isLinked(user)) continue;
      try {
        const busy = await busyIntervals(user, now, last, { fresh: true });
        for (const b of db.prepare("SELECT * FROM bookings WHERE pro_id = ? AND status = 'confirmed' AND end > ? AND end <= ?").all(proId, now, last)) saveConflict(b, busy);
      } catch (err) { log.warn('google.conflict_check', { pro: proId, message: err.message }); }
    }
  } finally { sweeping = false; }
}
