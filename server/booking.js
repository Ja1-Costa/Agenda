// Disponibilidade, trava de horários (reserva temporária), agendamentos do site e agenda da equipe.
// Invariante central: cada profissional tem no máximo UMA linha por bloco de 15 min em slot_units
// (chave primária). Reservas temporárias, agendamentos e bloqueios disputam os mesmos blocos.
import { audit } from './audit.js';
import { findOrCreateClient } from './clients.js';
import { config } from './config.js';
import { commissionResolver, db, EST, getCategories, getPro, getPros, getService, getSettings, sha256, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { busyIntervals } from './google.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { proScope, requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { limit } from './ratelimit.js';
import { kick, proUser, scheduleDelete, scheduleUpsert } from './sync.js';
import { addDays, atMinutes, dayKey, fromMin, MIN, overlaps, parseDay, startOfDay, toMin, UNIT_MS, unitsOf } from './time.js';
import { parse, v } from './validate.js';
import { onSlotFreed } from './waitlist.js';

const isConflict = (err) => /UNIQUE|PRIMARY KEY/i.test(err.message);
const TAKEN = 'Alguém acabou de reservar esse horário. Escolha outro, por favor.';
const timestamp = () => (x) => (Number.isSafeInteger(x) && x > 0 && x % UNIT_MS === 0 ? { value: x } : { error: 'Horário inválido' });
const phone = () => (x) => (typeof x === 'string' && x.length <= 30 && normalizePhone(x) ? { value: normalizePhone(x) } : { error: 'Informe um WhatsApp válido, com DDD' });

function announce(...proIds) {
  for (const proId of new Set(proIds)) { broadcast({ type: 'slots', proId }); broadcast({ type: 'bookings', proId }); }
}

function releaseExpired(now = Date.now()) {
  const expired = db.prepare('SELECT DISTINCT pro_id FROM holds WHERE expires_at <= ?').all(now);
  if (!expired.length) return [];
  db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND expires_at <= ?").run(now);
  db.prepare('DELETE FROM holds WHERE expires_at <= ?').run(now);
  return expired.map((r) => r.pro_id);
}
export function sweep() {
  for (const proId of tx(() => releaseExpired())) broadcast({ type: 'slots', proId });
}

/* ═════════════ Disponibilidade ═════════════ */
const timeOffOf = (proId, from, to) => db.prepare('SELECT date_from, date_to, reason FROM time_off WHERE pro_id = ? AND date_to >= ? AND date_from <= ?').all(proId, from, to);

/** Horários candidatos de um dia: expediente, intervalos e dias de indisponibilidade. null = não atende. */
function candidateSlots(pro, svc, day, { minStart, step = pro.slot_step } = {}) {
  const hours = pro.hours[day.getDay()];
  const key = dayKey(day);
  if (!hours || timeOffOf(pro.id, key, key).length) return null;
  const [open, close] = hours.map(toMin);
  const breaks = pro.breaks.map(([a, b]) => [toMin(a), toMin(b)]);
  const out = [];
  for (let t = open; t + svc.duration <= close; t += step) {
    if (breaks.some(([a, b]) => t < b && t + svc.duration > a)) continue;
    const start = +atMinutes(day, t);
    if (start >= minStart) out.push({ t, time: fromMin(t), start, end: start + svc.duration * MIN });
  }
  return out;
}

/** Serviço, profissional e categoria ativos, e o profissional realiza o serviço. */
function loadPair(proId, serviceId, { moving = null } = {}) {
  const svc = getService(EST, serviceId);
  const gone = (message) => new HttpError(409, message, { code: 'unavailable' });
  if (!svc) throw new HttpError(404, 'Serviço não encontrado');
  // Equipe movendo um atendimento que já existe: vale mesmo que o serviço tenha saído do catálogo
  if (moving && moving.service_id === serviceId) {
    const pro = getPro(EST, proId);
    if (pro && (pro.id === moving.pro_id || (pro.active && pro.services.includes(svc.id)))) return { pro, svc: { ...svc, duration: (moving.end - moving.start) / MIN } };
  }
  if (!svc.active || !getCategories(EST, 'service').find((c) => c.id === svc.category_id)?.active) throw gone('Este serviço não está mais disponível.');
  if (proId === null) return { svc };
  const pro = getPro(EST, proId);
  if (!pro) throw new HttpError(404, 'Profissional não encontrado');
  if (!pro.active) throw gone('Este profissional não está mais atendendo.');
  if (!pro.services.includes(svc.id)) throw gone('Este profissional não realiza o serviço escolhido.');
  return { pro, svc };
}
const prosFor = (svc) => getPros(EST).filter((p) => p.services.includes(svc.id));

/** Situação de cada horário: free | busy | held (outra pessoa finalizando) | mine. */
async function slotMap(pro, svc, from, to, viewerId) {
  const units = new Map(db.prepare('SELECT unit, kind, owner, expires_at FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ?')
    .all(pro.id, Math.floor(+from / UNIT_MS), Math.ceil(+to / UNIT_MS)).filter((u) => u.kind !== 'hold' || u.expires_at > Date.now()).map((u) => [u.unit, u]));
  let external = [];
  try { external = await busyIntervals(proUser(pro.id), +from, +to); } catch (err) { log.warn('google.busy', { message: err.message }); }
  const minStart = Date.now() + config.minNoticeMin * MIN;
  const days = new Map();
  for (let d = new Date(from); d < to; d = addDays(d, 1)) {
    const slots = candidateSlots(pro, svc, d, { minStart });
    days.set(dayKey(d), slots && slots.map((s) => {
      let status = 'free';
      for (const u of unitsOf(s.start, s.end)) {
        const hit = units.get(u);
        if (!hit) continue;
        if (hit.kind !== 'hold') { status = 'busy'; break; }
        if (hit.owner === viewerId) { if (status === 'free') status = 'mine'; } else status = 'held';
      }
      if (status !== 'busy' && external.some((e) => overlaps(s.start, s.end, e.start, e.end))) status = 'busy';
      return { time: s.time, start: s.start, status };
    }));
  }
  return days;
}

/** proId 'any' = primeiro profissional disponível: um horário é livre se alguém puder atender. */
export async function availability(q, viewer) {
  const f = parse({ pro: q.get('pro') ?? undefined, service: q.get('service') ?? undefined }, { pro: v.id(), service: v.id() }, { required: ['pro', 'service'] });
  const { pro, svc } = f.pro === 'any' ? loadPair(null, f.service) : loadPair(f.pro, f.service);
  const from = startOfDay(new Date()), to = addDays(from, config.bookingWindowDays);
  const maps = await Promise.all((pro ? [pro] : prosFor(svc)).map((p) => slotMap(p, svc, from, to, viewer?.id || null)));
  const rank = { mine: 3, free: 2, held: 1, busy: 0 };
  const days = [];
  for (let d = new Date(from); d < to; d = addDays(d, 1)) {
    const key = dayKey(d);
    const merged = new Map();
    let open = false;
    for (const m of maps) {
      const slots = m.get(key);
      if (!slots) continue;
      open = true;
      for (const s of slots) if (!merged.has(s.start) || rank[s.status] > rank[merged.get(s.start).status]) merged.set(s.start, s);
    }
    days.push({ date: key, closed: !open, slots: [...merged.values()].sort((a, b) => a.start - b.start) });
  }
  return { proId: f.pro, serviceId: svc.id, price: svc.price, duration: svc.duration, days };
}

async function assertNoExternal(pro, start, end) {
  let ext = [];
  try {
    const day = startOfDay(new Date(start));
    ext = await busyIntervals(proUser(pro.id), +day, +addDays(day, 1), { fresh: true });
  } catch (err) { log.warn('google.busy', { message: err.message }); }
  if (ext.some((e) => overlaps(start, end, e.start, e.end))) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
}

/* ═════════════ Site: reserva temporária → confirmação ═════════════ */

/** Trava o horário durante a confirmação. Atômico: o primeiro que chegar leva. O preço mostrado fica combinado. */
export async function createHold(user, body) {
  const f = parse(body, { proId: v.id(), serviceId: v.id(), start: timestamp(), expectedPrice: v.number(0, 1e6), rescheduleOf: v.nullable(v.id()), ref: v.nullable(v.text(100)) }, { required: ['proId', 'serviceId', 'start'] });
  limit(`hold:${user.id}`, 30, 10 * 60_000); // ninguém segura horários indefinidamente renovando a reserva
  const old = f.rescheduleOf ? ownBookingForChange(user, f.rescheduleOf) : null;
  if (old && (f.serviceId !== old.service_id)) throw new HttpError(400, 'Para trocar de serviço, cancele e agende de novo');
  const { pro, svc } = f.proId === 'any' ? loadPair(null, f.serviceId) : loadPair(f.proId, f.serviceId);
  if (!old && f.expectedPrice !== undefined && f.expectedPrice !== svc.price) throw new HttpError(409, 'O preço deste serviço mudou. Confira o novo valor antes de continuar.', { code: 'price_changed', price: svc.price });
  const day = startOfDay(new Date(f.start));
  if (day >= addDays(startOfDay(new Date()), config.bookingWindowDays)) throw new HttpError(400, 'Data fora do período de agendamento');

  // "Qualquer profissional": tenta primeiro quem está com o dia mais livre
  const load = (p) => db.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ?').get(p.id, Math.floor(+day / UNIT_MS), Math.ceil(+addDays(day, 1) / UNIT_MS)).n;
  const options = pro ? [pro] : prosFor(svc).map((p) => [load(p), p]).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  const minStart = Date.now() + config.minNoticeMin * MIN;
  let error = new HttpError(400, 'Este horário não está disponível para o serviço escolhido');
  for (const p of options) {
    const slot = (candidateSlots(p, svc, day, { minStart }) || []).find((s) => s.start === f.start);
    if (!slot) continue;
    try {
      await assertNoExternal(p, slot.start, slot.end);
      return insertHold(user, p, svc, slot, { old, ref: f.ref });
    } catch (err) {
      if (!(err instanceof HttpError) || err.code !== 'slot_taken') throw err;
      error = err;
    }
  }
  throw error;
}

function insertHold(user, pro, svc, slot, { old, ref }) {
  const now = Date.now();
  const hold = { id: uid('h_'), expiresAt: now + config.holdMinutes * MIN };
  const released = [];
  try {
    tx(() => {
      loadPair(pro.id, svc.id); // relê dentro da transação: pode ter sido desativado durante a consulta ao Google
      released.push(...releaseExpired(now), ...db.prepare('SELECT DISTINCT pro_id FROM holds WHERE user_id = ?').all(user.id).map((r) => r.pro_id));
      db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(user.id);
      db.prepare('DELETE FROM holds WHERE user_id = ?').run(user.id);
      db.prepare('INSERT INTO holds (id, user_id, pro_id, service_id, start, end, expires_at, establishment_id, ref_token, reschedule_of, price) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(hold.id, user.id, pro.id, svc.id, slot.start, slot.end, hold.expiresAt, EST, ref || null, old?.id || null, old ? old.price : svc.price);
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner, expires_at) VALUES (?,?, 'hold', ?,?,?)");
      for (const u of unitsOf(slot.start, slot.end)) {
        // Na remarcação, os blocos do próprio atendimento original podem ser reaproveitados
        if (old && db.prepare("SELECT 1 FROM slot_units WHERE pro_id = ? AND unit = ? AND kind = 'booking' AND ref = ?").get(pro.id, u, old.id)) continue;
        ins.run(pro.id, u, hold.id, user.id, hold.expiresAt);
      }
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
    throw err;
  }
  for (const p of new Set([...released, pro.id])) broadcast({ type: 'slots', proId: p });
  return { holdId: hold.id, expiresAt: hold.expiresAt, holdMinutes: config.holdMinutes, proId: pro.id, serviceId: svc.id, start: slot.start, end: slot.end, price: old ? old.price : svc.price };
}

const dropHold = (id) => { db.prepare('DELETE FROM slot_units WHERE ref = ?').run(id); db.prepare('DELETE FROM holds WHERE id = ?').run(id); };

export function releaseHold(user, holdId) {
  const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ?').get(holdId, user.id);
  if (hold) { tx(() => dropHold(hold.id)); broadcast({ type: 'slots', proId: hold.pro_id }); }
  return { ok: true };
}

/** Link rastreável → contato do CRM (o token não carrega dados pessoais). */
const resolveRef = (ref) => (ref ? db.prepare('SELECT * FROM tracking_links WHERE token_hash = ? AND establishment_id = ? AND expires_at > ?').get(sha256(ref), EST, Date.now()) : null);

/**
 * Converte a reserva em agendamento (ou move o agendamento, na remarcação).
 * Idempotente: repetir a mesma confirmação devolve o mesmo agendamento, sem criar outro.
 */
export function confirmHold(user, body) {
  const f = parse(body, { holdId: v.id(), name: v.text(120, { min: 2, label: 'Nome' }), phone: phone(), notes: v.text(1000), placement: v.text(60), size: v.text(30), consent: v.bool() }, { required: ['holdId', 'phone'] });
  const now = Date.now();
  const convert = () => tx(() => {
    const used = db.prepare('SELECT * FROM used_holds WHERE hold_id = ?').get(f.holdId);
    if (used) {
      if (used.user_id !== user.id) throw new HttpError(410, 'Reserva não encontrada.', { code: 'hold_expired' });
      return { id: used.booking_id, repeated: true };
    }
    releaseExpired(now);
    const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ?').get(f.holdId, user.id);
    if (!hold) throw new HttpError(410, 'O tempo da reserva acabou. Escolha o horário de novo.', { code: 'hold_expired' });
    let pair;
    try { pair = loadPair(hold.pro_id, hold.service_id); } catch (err) { return { gone: err, hold }; }
    const { pro, svc } = pair;
    if (timeOffOf(pro.id, dayKey(new Date(hold.start)), dayKey(new Date(hold.start))).length) return { gone: new HttpError(409, 'O profissional ficou indisponível neste dia. Escolha outra data.', { code: 'unavailable' }), hold };

    db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(formatPhone(f.phone), user.id);
    const client = findOrCreateClient({ userId: user.id, name: f.name || user.name, phone: f.phone, email: user.demo ? null : user.email, source: 'site', consent: f.consent === true ? 'granted' : null });
    const consume = (bookingId) => {
      db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
      db.prepare('INSERT INTO used_holds (hold_id, user_id, booking_id, used_at) VALUES (?,?,?,?)').run(hold.id, user.id, bookingId, now);
    };

    if (hold.reschedule_of) {
      const b = ownBookingForChange(user, hold.reschedule_of);
      db.prepare('DELETE FROM slot_units WHERE ref IN (?, ?)').run(b.id, hold.id);
      occupy(pro.id, hold.start, hold.end, b.id, user.id);
      db.prepare(`UPDATE bookings SET pro_id = ?, start = ?, end = ?, rescheduled_from = ?, reschedule_count = reschedule_count + 1, ${KEEP_COMMISSION} WHERE id = ?`).run(pro.id, hold.start, hold.end, b.start, pro.id, pro.id, b.id);
      consume(b.id);
      scheduleUpsert({ ...b, pro_id: pro.id }, b);
      return { id: b.id, previous: b, proId: pro.id };
    }

    const link = resolveRef(hold.ref_token);
    const id = uid('b_');
    db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_id, customer_id, client_name, client_phone, client_email, notes, placement, size,
      start, end, price, channel, created_by, created_at, hold_id, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'site', ?,?,?,?,?)`)
      .run(id, EST, pro.id, svc.id, svc.name, user.id, client.id, f.name || user.name, formatPhone(f.phone), user.demo ? null : user.email, f.notes || '', f.placement || '', f.size || '',
        hold.start, hold.end, hold.price, user.id, now, hold.id, link?.interaction_id || null, link ? (link.client_id === client.id ? 'link' : 'link_other') : null);
    const moved = db.prepare("UPDATE slot_units SET kind = 'booking', ref = ?, owner = ?, expires_at = NULL WHERE ref = ?").run(id, user.id, hold.id);
    if (moved.changes !== unitsOf(hold.start, hold.end).length) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
    consume(id);
    if (link) {
      db.prepare('UPDATE tracking_links SET booking_id = ? WHERE token_hash = ?').run(id, link.token_hash);
      if (link.client_id === client.id) db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, updated_at = ? WHERE id = ? AND status <> 'do_not_contact'").run(id, now, link.interaction_id);
    }
    db.prepare("UPDATE waitlist SET status = 'booked' WHERE client_id = ? AND status = 'active' AND service_id = ?").run(client.id, svc.id);
    scheduleUpsert({ id, pro_id: pro.id, client_id: user.id });
    return { id, proId: pro.id };
  });

  let result;
  try { result = convert(); } catch (err) {
    if (isConflict(err)) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
    throw err;
  }
  if (result.gone) { // o serviço ou o profissional saiu do ar durante a reserva: libera e avisa
    tx(() => dropHold(result.hold.id));
    broadcast({ type: 'slots', proId: result.hold.pro_id });
    throw result.gone;
  }
  if (!result.repeated) {
    announce(result.proId, ...(result.previous ? [result.previous.pro_id] : []));
    if (result.previous) onSlotFreed(result.previous);
    kick();
  }
  // Dados do CRM não vão para o cliente
  const { customerId, attributed, ...own } = getBooking(result.id);
  return own;
}

// Baixa desfeita guarda a comissão original; se o atendimento muda de profissional, ela deixa de valer
const KEEP_COMMISSION = 'commission_pct = CASE WHEN pro_id = ? THEN commission_pct END, commission_value = CASE WHEN pro_id = ? THEN commission_value END';

function occupy(proId, start, end, ref, owner, kind = 'booking') {
  const ins = db.prepare('INSERT INTO slot_units (pro_id, unit, kind, ref, owner) VALUES (?,?,?,?,?)');
  for (const u of unitsOf(start, end)) ins.run(proId, u, kind, ref, owner);
}

/** Agendamento do próprio cliente que ainda pode ser alterado pelo site. */
function ownBookingForChange(user, id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ? AND client_id = ?').get(id, EST, user.id);
  if (!b || b.status !== 'confirmed') throw new HttpError(404, 'Agendamento não encontrado');
  const hours = getSettings(EST).cancelNoticeHours;
  if (b.start - Date.now() < hours * 3600_000) throw new HttpError(400, `Pelo site, alterações só até ${hours}h antes. Fale com o estabelecimento.`, { code: 'too_late' });
  return b;
}

/* ═════════════ Leitura ═════════════ */
export function getBooking(id, full = true) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, EST);
  return b && toPublicBooking(b, full);
}

export function toPublicBooking(b, full) {
  const out = {
    id: b.id, proId: b.pro_id, serviceId: b.service_id, serviceName: b.service_name, start: b.start, end: b.end,
    price: b.price, status: b.status, inGoogle: Boolean(b.gcal_client_event),
  };
  if (full) Object.assign(out, {
    clientName: b.client_name, clientPhone: b.client_phone, customerId: b.customer_id, notes: b.notes, placement: b.placement, size: b.size,
    channel: b.channel, rescheduleCount: b.reschedule_count, attributed: Boolean(b.attribution_interaction),
  });
  return out;
}

/** Para a equipe. Comissão só para quem vê o financeiro (o colaborador consulta as dele em Minhas comissões). */
const staffView = (ctx, b) => ({ ...toPublicBooking(b, true), ...(ctx.perms.has('finance.view') ? { commissionPct: b.commission_pct, commissionValue: b.commission_value } : {}) });
const staffRead = (ctx, id) => staffView(ctx, db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, EST));

export function myBookings(user) {
  const hours = getSettings(EST).cancelNoticeHours;
  return db.prepare('SELECT * FROM bookings WHERE client_id = ? AND establishment_id = ? ORDER BY start DESC LIMIT 100').all(user.id, EST)
    .map((b) => ({ ...toPublicBooking(b, false), canChange: b.status === 'confirmed' && b.start - Date.now() >= hours * 3600_000 }));
}

/* ═════════════ Cancelamento ═════════════ */
function doCancel(b, actorId) {
  const done = tx(() => {
    const r = db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ? WHERE id = ? AND status = 'confirmed'").run(Date.now(), actorId, b.id);
    if (!r.changes) return false;
    db.prepare('DELETE FROM slot_units WHERE ref = ?').run(b.id);
    scheduleDelete(b);
    return true;
  });
  if (!done) throw new HttpError(409, 'Este atendimento não pode mais ser cancelado');
  announce(b.pro_id);
  kick();
  return onSlotFreed(b);
}
export function cancelOwnBooking(user, id) { doCancel(ownBookingForChange(user, id), user.id); return { ok: true }; }

/* ═════════════ Equipe: agenda ═════════════ */
function staffBooking(ctx, id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!b) throw new HttpError(404, 'Agendamento não encontrado');
  checkPro(ctx, b.pro_id);
  return b;
}
function checkPro(ctx, proId) {
  requirePerm(ctx, 'agenda.manage');
  const scope = proScope(ctx);
  if (scope && proId !== scope) throw new HttpError(403, 'Você só pode alterar a sua própria agenda');
}

/** Horário escolhido pela equipe: de 15 em 15 min, dentro do expediente; aceita registrar até 7 dias atrás. */
function staffSlot(pro, svc, start) {
  const now = Date.now();
  if (start < now - 7 * 86400_000) throw new HttpError(400, 'Só é possível registrar atendimentos dos últimos 7 dias');
  if (start > now + 180 * 86400_000) throw new HttpError(400, 'Data muito distante');
  const slots = candidateSlots(pro, svc, startOfDay(new Date(start)), { minStart: 0, step: 15 });
  if (!slots) throw new HttpError(400, 'O profissional não atende neste dia');
  const slot = slots.find((s) => s.start === start);
  if (!slot) throw new HttpError(400, 'Fora do expediente ou no intervalo do profissional');
  return slot;
}

export async function staffCreateBooking(ctx, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, {
    proId: v.id(), serviceId: v.id(), start: timestamp(), clientId: v.nullable(v.id()), name: v.text(120, { min: 2, label: 'Nome' }), phone: phone(), consent: v.bool(),
    channel: v.oneOf(['telefone', 'presencial', 'painel']), notes: v.text(1000), interactionId: v.nullable(v.id()), offerId: v.nullable(v.id()),
  }, { required: ['proId', 'serviceId', 'start', ...(body?.clientId ? [] : ['name', 'phone'])] });
  const { pro, svc } = loadPair(f.proId, f.serviceId);
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, f.start);
  await assertNoExternal(pro, slot.start, slot.end);
  const id = uid('b_'), now = Date.now(), channel = f.channel || 'painel';
  try {
    tx(() => {
      releaseExpired();
      const client = f.clientId ? db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(f.clientId, EST)
        : findOrCreateClient({ name: f.name, phone: f.phone, source: channel === 'presencial' ? 'presencial' : 'telefone', consent: f.consent ? 'granted' : null });
      if (!client) throw new HttpError(404, 'Cliente não encontrado');
      const link = f.interactionId && db.prepare('SELECT id FROM crm_interactions WHERE id = ? AND establishment_id = ? AND client_id = ?').get(f.interactionId, EST, client.id);
      db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_id, customer_id, client_name, client_phone, client_email, notes, start, end, price,
        channel, created_by, created_at, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, EST, pro.id, svc.id, svc.name, client.user_id || null, client.id, client.name, formatPhone(client.phone_e164) || client.phone_raw, client.email,
          f.notes || '', slot.start, slot.end, svc.price, channel, ctx.user.id, now, link ? link.id : null, link ? 'staff' : null);
      occupy(pro.id, slot.start, slot.end, id, ctx.user.id);
      if (link) db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, updated_at = ? WHERE id = ?").run(id, now, link.id);
      if (f.offerId) db.prepare("UPDATE waitlist_offers SET status = 'booked' WHERE id = ? AND establishment_id = ?").run(f.offerId, EST);
      db.prepare("UPDATE waitlist SET status = 'booked' WHERE client_id = ? AND status = 'active' AND service_id = ?").run(client.id, svc.id);
      scheduleUpsert({ id, pro_id: pro.id, client_id: client.user_id });
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'Este horário já está ocupado.', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'booking.created', id, { channel, proId: pro.id, start: slot.start });
  announce(pro.id);
  kick();
  return staffRead(ctx, id);
}

/** Remarcação pela equipe (pode trocar o profissional). Atômica: ou move tudo ou nada. */
export async function staffReschedule(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, { proId: v.id(), start: timestamp() }, { required: ['start'] });
  const b = staffBooking(ctx, id);
  if (b.status !== 'confirmed') throw new HttpError(400, 'Só atendimentos confirmados podem ser remarcados');
  const { pro, svc } = loadPair(f.proId || b.pro_id, b.service_id, { moving: b });
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, f.start);
  await assertNoExternal(pro, slot.start, slot.end);
  try {
    tx(() => {
      if (db.prepare('SELECT status FROM bookings WHERE id = ?').get(b.id).status !== 'confirmed') throw new HttpError(409, 'O atendimento mudou enquanto você remarcava. Atualize a agenda.');
      releaseExpired();
      db.prepare('DELETE FROM slot_units WHERE ref = ?').run(b.id);
      occupy(pro.id, slot.start, slot.end, b.id, ctx.user.id);
      db.prepare(`UPDATE bookings SET pro_id = ?, start = ?, end = ?, rescheduled_from = ?, reschedule_count = reschedule_count + 1, ${KEEP_COMMISSION} WHERE id = ?`).run(pro.id, slot.start, slot.end, b.start, pro.id, pro.id, b.id);
      scheduleUpsert({ ...b, pro_id: pro.id }, b);
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'O novo horário já está ocupado. Nada foi alterado.', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'booking.rescheduled', b.id, { from: b.start, to: slot.start, fromPro: b.pro_id, toPro: pro.id });
  announce(b.pro_id, pro.id);
  onSlotFreed(b);
  kick();
  return staffRead(ctx, b.id);
}

export function staffCancel(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, { reason: v.text(200) });
  const b = staffBooking(ctx, id);
  const offers = doCancel(b, ctx.user.id);
  audit(ctx, 'booking.cancelled', b.id, { start: b.start, reason: f.reason });
  return { ok: true, waiting: offers.length };
}

/** Realizado, não compareceu ou de volta para confirmado. Ao realizar, a comissão vigente fica congelada. */
export function staffSetStatus(ctx, id, body) {
  const f = parse(body, { status: v.oneOf(['confirmed', 'completed', 'no_show']) }, { required: ['status'] });
  const b = staffBooking(ctx, id);
  if (b.status === 'cancelled') throw new HttpError(400, 'Este atendimento foi cancelado');
  if (f.status !== 'confirmed' && b.start > Date.now()) throw new HttpError(400, 'Disponível a partir do horário do atendimento');
  setStatus(b, f.status);
  audit(ctx, `booking.${f.status}`, b.id);
  announce(b.pro_id);
  return staffRead(ctx, b.id);
}

function setStatus(b, status) {
  if (status === 'completed') {
    // Se já foi congelada antes (baixa desfeita e refeita), mantém a original
    const pct = b.commission_pct ?? commissionResolver(EST)(b.pro_id, b.service_id);
    db.prepare("UPDATE bookings SET status = 'completed', completed_at = ?, commission_pct = ?, commission_value = ? WHERE id = ?").run(Date.now(), pct, Math.round(b.price * pct) / 100, b.id);
  } else db.prepare('UPDATE bookings SET status = ?, completed_at = NULL WHERE id = ?').run(status, b.id);
}

/** Atendimentos cujo horário passou e que ninguém marcou como realizado ou falta. */
export const pendingClose = (proId = null) => db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND status = 'confirmed' AND end < ? ${proId ? 'AND pro_id = ?' : ''} ORDER BY start DESC LIMIT 200`)
  .all(...[EST, Date.now(), ...(proId ? [proId] : [])]);

export function closeAllPending(ctx) {
  requirePerm(ctx, 'agenda.manage');
  const list = pendingClose(proScope(ctx));
  tx(() => list.forEach((b) => setStatus(b, 'completed')));
  audit(ctx, 'booking.completed_bulk', null, { count: list.length });
  announce(...list.map((b) => b.pro_id));
  return { count: list.length };
}

export function staffCreateBlock(ctx, body) {
  const f = parse(body, { proId: v.id(), start: timestamp(), end: timestamp(), reason: v.text(120) }, { required: ['proId', 'start', 'end'] });
  const pro = getPro(EST, f.proId);
  if (!pro) throw new HttpError(404, 'Profissional não encontrado');
  checkPro(ctx, pro.id);
  if (!(f.end > f.start) || f.end - f.start > 24 * 3600_000) throw new HttpError(400, 'O fim precisa ser depois do início, no mesmo dia');
  if (f.end < Date.now()) throw new HttpError(400, 'Este período já passou');
  const id = uid('blk_');
  try {
    tx(() => {
      releaseExpired();
      db.prepare('INSERT INTO blocks (id, establishment_id, pro_id, start, end, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, EST, pro.id, f.start, f.end, f.reason || '', ctx.user.id, Date.now());
      occupy(pro.id, f.start, f.end, id, ctx.user.id, 'block');
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'Há atendimentos neste período. Remarque-os antes de bloquear.', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'block.created', id, { proId: pro.id, start: f.start, end: f.end });
  announce(pro.id);
  return { id };
}

export function staffDeleteBlock(ctx, id) {
  const blk = db.prepare('SELECT * FROM blocks WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!blk) throw new HttpError(404, 'Bloqueio não encontrado');
  checkPro(ctx, blk.pro_id);
  tx(() => { db.prepare('DELETE FROM slot_units WHERE ref = ?').run(id); db.prepare('DELETE FROM blocks WHERE id = ?').run(id); });
  audit(ctx, 'block.deleted', id);
  announce(blk.pro_id);
  return { ok: true };
}

/** Agenda da equipe: 1 dia ou 7 dias, com filtros por profissional e serviço. */
export function staffAgenda(ctx, q) {
  const day = parseDay(q.get('date')) || startOfDay(new Date());
  const days = q.get('days') === '7' ? 7 : 1;
  const from = +day, to = +addDays(day, days);
  const scope = proScope(ctx);
  const all = getPros(EST, true).filter((p) => !scope || p.id === scope);
  const want = all.filter((p) => !q.get('pro') || p.id === q.get('pro'));
  const marks = want.map(() => '?').join(',') || 'NULL';
  const ids = want.map((p) => p.id);
  const service = q.get('service');
  const bookings = db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND pro_id IN (${marks}) AND start < ? AND end > ? ORDER BY start`).all(EST, ...ids, to, from)
    .filter((b) => !service || b.service_id === service).map((b) => staffView(ctx, b));
  const blocks = db.prepare(`SELECT * FROM blocks WHERE establishment_id = ? AND pro_id IN (${marks}) AND start < ? AND end > ? ORDER BY start`).all(EST, ...ids, to, from)
    .map((x) => ({ id: x.id, proId: x.pro_id, start: x.start, end: x.end, reason: x.reason }));
  const timeOff = want.flatMap((p) => timeOffOf(p.id, dayKey(day), dayKey(addDays(day, days - 1))).map((t) => ({ proId: p.id, from: t.date_from, to: t.date_to, reason: t.reason })));
  const busy = new Set(bookings.map((b) => b.proId));
  return {
    date: dayKey(day), days, bookings, blocks, timeOff,
    pros: want.filter((p) => p.active || busy.has(p.id)).map((p) => ({ id: p.id, name: p.name, photo: p.photo, hours: p.hours, breaks: p.breaks })),
  };
}

/** Horários do dia para a equipe marcar ou remarcar (`ignore`: o próprio atendimento sendo movido). */
export async function staffSlots(ctx, q) {
  const moving = q.get('ignore') ? db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(q.get('ignore'), EST) : null;
  const { pro, svc } = loadPair(q.get('pro') || '', q.get('service') || '', { moving });
  checkPro(ctx, pro.id);
  const day = parseDay(q.get('date')) || startOfDay(new Date());
  const slots = candidateSlots(pro, svc, day, { minStart: Date.now() - 7 * 86400_000 });
  const taken = new Set(db.prepare("SELECT unit FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ? AND ref <> ? AND (kind <> 'hold' OR expires_at > ?)")
    .all(pro.id, Math.floor(+day / UNIT_MS), Math.ceil(+addDays(day, 1) / UNIT_MS), q.get('ignore') || '', Date.now()).map((u) => u.unit));
  let ext = [];
  try { ext = await busyIntervals(proUser(pro.id), +day, +addDays(day, 1)); } catch (err) { log.warn('google.busy', { message: err.message }); }
  return {
    date: dayKey(day), closed: !slots,
    slots: (slots || []).map((s) => ({ time: s.time, start: s.start, free: !unitsOf(s.start, s.end).some((u) => taken.has(u)) && !ext.some((e) => overlaps(s.start, s.end, e.start, e.end)) })),
  };
}
