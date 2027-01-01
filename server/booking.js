// Disponibilidade, trava de horários (reserva temporária), agendamentos do site e agenda da equipe.
// Invariante central: cada profissional tem no máximo UMA linha por bloco de 15 min em slot_units
// (chave primária). Reservas temporárias, agendamentos e bloqueios disputam os mesmos blocos.
import { audit } from './audit.js';
import { mailOf } from './auth.js';
import { findOrCreateClient } from './clients.js';
import { config } from './config.js';
import { commissionOf, commissionResolver, db, EST, getCategories, getPro, getPros, getService, getSettings, sha256, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { busyIntervals, knownBusy } from './google.js';
import { checkBooking, checkHold, countBooking } from './guard.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { proScope, requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { bookingIcs } from './ics.js';
import { limit } from './ratelimit.js';
import { whyNot } from './schedule.js';
import { kick, scheduleDelete, scheduleUpsert, retryNow } from './sync.js';
import { orderOf, orderRule, saveOrder } from './orders.js';
import { alerts, syncStatus } from './alerts.js';
import { proUser } from './pro-user.js';
import { addDays, atMinutes, dayKey, fromMin, MIN, overlaps, parseDay, startOfDay, toMin, UNIT_MS, unitsOf } from './time.js';
import { parse, v } from './validate.js';
import { onSlotFreed } from './waitlist.js';

const isConflict = (err) => /UNIQUE|PRIMARY KEY/i.test(err.message);
const TAKEN = 'Alguém acabou de reservar esse horário. Escolha outro, por favor.';
const timestamp = () => (x) => (Number.isSafeInteger(x) && x > 0 && x % UNIT_MS === 0 ? { value: x } : { error: 'Horário inválido' });
/** Opcional para o cliente: em branco vale; digitado errado, não. */
const optionalPhone = () => (x) => (x === null || (typeof x === 'string' && !x.trim()) ? { value: null } : phone()(x));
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

/**
 * Compromissos no Google do profissional. `unknown`: a consulta falhou. A agenda interna é a fonte principal, então o cliente
 * continua podendo agendar; o que já se conhecia segue bloqueando, e a Gestão recebe um alerta para conferir (alerts.js).
 * Quando o Google volta, o horário é conferido sozinho e um conflito vira alerta.
 */
async function externalBusy(pro, from, to, opts) {
  const user = proUser(pro.id);
  // Acesso revogado: não há o que consultar. O que já se conhecia segue bloqueando, e a Gestão tem o alerta para reconectar.
  if (user?.calendar_status === 'error') return { list: knownBusy(user, from, to), unknown: false };
  try { return { list: await busyIntervals(user, from, to, opts), unknown: false }; } catch (err) {
    log.warn('google.busy', { pro: pro.id, message: err.message });
    return { list: knownBusy(user, from, to), unknown: true };
  }
}

/** Situação de cada horário: free | busy | held (outra pessoa finalizando) | mine. */
async function slotMap(pro, svc, from, to, viewerId, moving = null) {
  const { list: seen, unknown } = await externalBusy(pro, +from, +to), external = seen.filter((e) => !moving || e.booking !== moving.id);
  const units = new Map(db.prepare('SELECT unit, kind, owner, ref, expires_at FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ?')
    .all(pro.id, Math.floor(+from / UNIT_MS), Math.ceil(+to / UNIT_MS)).filter((u) => u.ref !== moving?.id && (u.kind !== 'hold' || u.expires_at > Date.now())).map((u) => [u.unit, u]));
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
  return { days, unknown };
}

/** Na remarcação valem as condições contratadas, mesmo que o cadastro do serviço tenha mudado. */
const contracted = (svc, b) => (b ? { ...svc, price: b.price, duration: (b.end - b.start) / MIN } : svc);

/** proId 'any' = primeiro profissional disponível: um horário é livre se alguém puder atender. `move`: remarcação do próprio agendamento. */
export async function availability(q, viewer) {
  const f = parse({ pro: q.get('pro') ?? undefined, service: q.get('service') ?? undefined, ...(q.get('move') ? { move: q.get('move') } : {}) }, { pro: v.id(), service: v.id(), move: v.id() }, { required: ['pro', 'service'] });
  const moving = f.move ? viewer && db.prepare("SELECT * FROM bookings WHERE id = ? AND client_id = ? AND service_id = ? AND status = 'confirmed'").get(f.move, viewer.id, f.service) : null;
  if (f.move && !moving) throw new HttpError(404, 'Agendamento não encontrado');
  const pair = f.pro === 'any' ? loadPair(null, f.service) : loadPair(f.pro, f.service), svc = contracted(pair.svc, moving);
  const from = startOfDay(new Date()), to = addDays(from, config.bookingWindowDays);
  const maps = await Promise.all((pair.pro ? [pair.pro] : prosFor(svc)).map((p) => slotMap(p, svc, from, to, viewer?.id || null, moving)));
  const rank = { mine: 3, free: 2, held: 1, busy: 0 };
  const days = [];
  for (let d = new Date(from); d < to; d = addDays(d, 1)) {
    const key = dayKey(d);
    const merged = new Map();
    let open = false;
    for (const m of maps) {
      const slots = m.days.get(key);
      if (!slots) continue;
      open = true;
      for (const s of slots) if (!merged.has(s.start) || rank[s.status] > rank[merged.get(s.start).status]) merged.set(s.start, s);
    }
    days.push({ date: key, closed: !open, slots: [...merged.values()].sort((a, b) => a.start - b.start) });
  }
  return { proId: f.pro, serviceId: svc.id, price: svc.price, duration: svc.duration, days, unverified: maps.some((m) => m.unknown) };
}

/** Há pelo menos um horário que um cliente conseguiria marcar? (Sem consultar o Google: diz se o cadastro está completo.) */
export function anyBookable({ services, pros }) {
  const from = startOfDay(new Date()), minStart = Date.now() + config.minNoticeMin * MIN;
  const taken = db.prepare('SELECT 1 FROM slot_units WHERE pro_id = ? AND unit = ?');
  for (let i = 0; i < config.bookingWindowDays; i++) for (const p of pros) for (const s of services) {
    if (p.services.includes(s.id) && (candidateSlots(p, s, addDays(from, i), { minStart }) || []).some((x) => !unitsOf(x.start, x.end).some((u) => taken.get(p.id, u)))) return true;
  }
  return false;
}

/** Consulta o Google na hora, sem usar resposta guardada. Compromisso encontrado impede; falta de resposta só quando `strict` (equipe). */
async function assertNoExternal(pro, start, end, { strict = '', moving = null } = {}) {
  const day = startOfDay(new Date(start));
  const { list, unknown } = await externalBusy(pro, +day, +addDays(day, 1), { fresh: true });
  // O evento do próprio atendimento não impede remarcá-lo, nem para o horário em que o Google já o mostra
  if (list.some((e) => (!moving || e.booking !== moving) && overlaps(start, end, e.start, e.end))) throw new HttpError(409, 'O profissional tem outro compromisso neste horário. Escolha outro, por favor.', { code: 'slot_taken' });
  if (unknown && strict) throw new HttpError(409, strict, { code: 'external_unknown' });
}

/** Relê tudo dentro da transação: o que valia antes de uma espera (Google, cliente digitando) pode ter mudado. */
function stillValid(proId, serviceId, start, end, { moving = null, staff = false } = {}) {
  const gone = (message) => new HttpError(409, `${message} Escolha outro horário, por favor.`, { code: 'unavailable' });
  const pair = loadPair(proId, serviceId, staff ? { moving } : {});
  if (!moving && pair.svc.duration * MIN !== end - start) throw gone('A duração deste serviço mudou.');
  const why = whyNot(pair.pro, start, end);
  if (why) throw gone(why);
  return pair;
}

/* ═════════════ Site: reserva temporária → confirmação ═════════════ */

/** Trava o horário durante a confirmação. Atômico: o primeiro que chegar leva. O preço mostrado fica combinado. */
export async function createHold(user, body, ip = '') {
  const f = parse(body, { proId: v.id(), serviceId: v.id(), start: timestamp(), expectedPrice: v.number(0, 1e6), rescheduleOf: v.nullable(v.id()), ref: v.nullable(v.text(100)) }, { required: ['proId', 'serviceId', 'start'] });
  limit(`hold:${user.id}`, 30, 10 * 60_000);
  checkHold(ip);
  const old = f.rescheduleOf ? ownBookingForChange(user, f.rescheduleOf) : null;
  if (!old) checkBooking(user, { ip });
  if (old && (f.serviceId !== old.service_id)) throw new HttpError(400, 'Para trocar de serviço, cancele e agende de novo');
  const pair = f.proId === 'any' ? loadPair(null, f.serviceId) : loadPair(f.proId, f.serviceId), { pro } = pair, svc = contracted(pair.svc, old);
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
      await assertNoExternal(p, slot.start, slot.end, { moving: old?.id });
      return insertHold(user, p, svc, slot, { old, ref: f.ref });
    } catch (err) {
      if (!(err instanceof HttpError) || !['slot_taken', 'unavailable'].includes(err.code)) throw err;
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
      stillValid(pro.id, svc.id, slot.start, slot.end, { moving: old });
      limit(`hold:${user.id}:${pro.id}:${slot.start}`, 6, 60 * 60_000); // renovar a mesma reserva sem parar não segura o horário o dia todo
      released.push(...releaseExpired(now), ...db.prepare('SELECT DISTINCT pro_id FROM holds WHERE user_id = ?').all(user.id).map((r) => r.pro_id));
      db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(user.id);
      db.prepare('DELETE FROM holds WHERE user_id = ?').run(user.id);
      db.prepare('INSERT INTO holds (id, user_id, pro_id, service_id, start, end, expires_at, establishment_id, ref_token, reschedule_of, price, deadline, old_start, old_pro) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(hold.id, user.id, pro.id, svc.id, slot.start, slot.end, hold.expiresAt, EST, ref || null, old?.id || null, old ? old.price : svc.price, hold.expiresAt, old?.start ?? null, old?.pro_id ?? null);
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
export async function confirmHold(user, body, ip = '') {
  const f = parse(body, { holdId: v.id(), name: v.text(120, { min: 2, label: 'Nome' }), phone: optionalPhone(), notes: v.text(1000), consent: v.bool(), items: orderRule() }, { required: ['holdId'] });
  // Visitante não tem conta: sem um contato, ninguém conseguiria falar com ele
  if (user.guest && !('phone' in f)) f.phone = normalizePhone(user.phone);
  if (user.guest && !f.phone && !user.contact_email) throw new HttpError(400, 'Informe um WhatsApp para contato', { code: 'validation', fields: { phone: 'Informe um WhatsApp para contato' } });
  limit(`confirm:${user.id}`, 60, 10 * 60_000);
  const release = (hold) => { tx(() => dropHold(hold.id)); broadcast({ type: 'slots', proId: hold.pro_id }); };

  // 1) Agenda externa, o mais perto possível da gravação. O Google e o banco são sistemas separados: isto reduz a janela, não a elimina.
  const pending = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ? AND expires_at > ?').get(f.holdId, user.id, Date.now());
  if (pending) {
    // A consulta não pode consumir o tempo do cliente; se falhar, volta ao prazo original, que fica à parte: insistir não segura o horário para sempre
    const setExpiry = (at) => tx(() => { db.prepare('UPDATE holds SET expires_at = ? WHERE id = ?').run(at, pending.id); db.prepare("UPDATE slot_units SET expires_at = ? WHERE ref = ? AND kind = 'hold'").run(at, pending.id); });
    const stretch = pending.deadline < Date.now() + 60_000;
    if (stretch) setExpiry(Math.min(Date.now(), pending.deadline) + 60_000);
    const pro = getPro(EST, pending.pro_id);
    try { if (pro) await assertNoExternal(pro, pending.start, pending.end, { moving: pending.reschedule_of }); } catch (err) {
      if (err.code === 'slot_taken') release(pending); else if (stretch) setExpiry(pending.deadline);
      throw err;
    }
  }

  // 2) Condições do estabelecimento e gravação, na mesma transação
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
    let pair, b = null;
    try {
      if (hold.reschedule_of) b = ownBookingForChange(user, hold.reschedule_of);
      if (b && (b.start !== hold.old_start || b.pro_id !== hold.old_pro)) throw new HttpError(409, 'O estabelecimento mudou este agendamento enquanto você remarcava. Confira em Meus horários.', { code: 'moved' });
      pair = stillValid(hold.pro_id, hold.service_id, hold.start, hold.end, { moving: b });
    } catch (err) { return { gone: err, hold }; }
    const { pro, svc } = pair;

    // Exigência do estabelecimento. Remarcar não passa por aqui: quem já tem horário nunca fica preso a ele
    if (!b && getSettings(EST).requirePhone && !('phone' in f ? f.phone : normalizePhone(user.phone))) throw new HttpError(400, 'Informe seu WhatsApp, com DDD', { code: 'validation', fields: { phone: 'Informe seu WhatsApp, com DDD' } });
    if (!b) try { checkBooking(user, { ip, phone: f.phone }); } catch (err) { return { gone: err, hold }; }
    if ('phone' in f) db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(formatPhone(f.phone) || null, user.id);
    const client = findOrCreateClient({ userId: user.id, name: f.name || user.name, phone: f.phone, email: mailOf(user), source: 'site', consent: f.consent === true && f.phone ? 'granted' : null, dropPhone: f.phone === null ? normalizePhone(user.phone) : null });
    const consume = (bookingId) => {
      db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
      db.prepare('INSERT INTO used_holds (hold_id, user_id, booking_id, used_at) VALUES (?,?,?,?)').run(hold.id, user.id, bookingId, now);
    };

    if (b) {
      db.prepare('DELETE FROM slot_units WHERE ref IN (?, ?)').run(b.id, hold.id);
      occupy(pro.id, hold.start, hold.end, b.id, user.id);
      db.prepare(`UPDATE bookings SET pro_id = ?, start = ?, end = ?, rescheduled_from = ?, reschedule_count = reschedule_count + 1, ${KEEP_COMMISSION} WHERE id = ?`).run(pro.id, hold.start, hold.end, b.start, pro.id, pro.id, b.id);
      consume(b.id);
      scheduleUpsert({ ...b, pro_id: pro.id }, b);
      return { id: b.id, previous: b, proId: pro.id };
    }

    countBooking(user, ip);
    const link = resolveRef(hold.ref_token);
    const id = uid('b_');
    db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_id, customer_id, client_name, client_phone, client_email, notes,
      start, end, price, channel, created_by, created_at, hold_id, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'site', ?,?,?,?,?)`)
      .run(id, EST, pro.id, svc.id, svc.name, user.id, client.id, f.name || user.name, formatPhone(f.phone), mailOf(user), f.notes || '',
        hold.start, hold.end, hold.price, user.id, now, hold.id, link?.interaction_id || null, link ? (link.client_id === client.id ? 'link' : 'link_other') : null);
    const moved = db.prepare("UPDATE slot_units SET kind = 'booking', ref = ?, owner = ?, expires_at = NULL WHERE ref = ?").run(id, user.id, hold.id);
    if (moved.changes !== unitsOf(hold.start, hold.end).length) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
    consume(id);
    if (link) {
      db.prepare('UPDATE tracking_links SET booking_id = ? WHERE token_hash = ?').run(id, link.token_hash);
      if (link.client_id === client.id) db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, contacted_at = COALESCE(contacted_at, opened_at, ?), updated_at = ? WHERE id = ? AND status <> 'do_not_contact'").run(id, now, now, link.interaction_id);
    }
    db.prepare("UPDATE waitlist SET status = 'booked' WHERE client_id = ? AND status = 'active' AND service_id = ?").run(client.id, svc.id);
    if (f.items?.length) saveOrder(id, f.items); // produto que mudou desfaz tudo, e a reserva continua valendo
    scheduleUpsert({ id, pro_id: pro.id, client_id: user.id });
    return { id, proId: pro.id };
  });

  let result;
  try { result = convert(); } catch (err) {
    if (isConflict(err)) throw new HttpError(409, TAKEN, { code: 'slot_taken' });
    throw err;
  }
  if (result.gone) { release(result.hold); throw result.gone; } // algo mudou durante a reserva: solta o horário e explica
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
  if (b.start - Date.now() < hours * 3600_000) throw new HttpError(400, hours ? `Pelo aplicativo, só dá para mudar até ${hours}h antes. Fale com o estabelecimento.` : 'Este horário já começou. Fale com o estabelecimento.', { code: 'too_late' });
  return b;
}

/* ═════════════ Leitura ═════════════ */
export function getBooking(id, full = true) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, EST);
  return b && toPublicBooking(b, full);
}

/** Situação no Google Agenda, para o detalhe do atendimento. */
export function staffSync(ctx, id, { retry = false } = {}) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, EST), scope = proScope(ctx);
  if (!b || (scope && b.pro_id !== scope)) throw new HttpError(404, 'Agendamento não encontrado');
  if (retry) { retryNow(b); audit(ctx, 'booking.sync_retry', id); }
  return syncStatus(b);
}
export function staffAlerts(ctx) {
  requirePerm(ctx, 'agenda.all');
  return { items: alerts().map(({ signature: _s, periods: _p, ...a }) => ({ ...a, booking: a.bookingId ? toPublicBooking(db.prepare('SELECT * FROM bookings WHERE id = ?').get(a.bookingId), true) : null })) };
}

export function toPublicBooking(b, full) {
  const out = {
    id: b.id, proId: b.pro_id, serviceId: b.service_id, serviceName: b.service_name, start: b.start, end: b.end,
    price: b.price, status: b.status, inGoogle: Boolean(b.gcal_client_event), items: orderOf(b.id),
  };
  if (full) Object.assign(out, {
    clientName: b.client_name, clientPhone: b.client_phone, customerId: b.customer_id, 
    notes: [b.notes, b.placement, b.size].filter(Boolean).join(' · '), // versões antigas tinham dois campos a mais: viram observação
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
    .map((b) => ({ ...toPublicBooking(b, false), ...(b.status === 'cancelled' && b.cancelled_by !== user.id ? { byTeam: true, reason: b.cancel_reason || '' } : {}), canChange: b.status === 'confirmed' && b.start - Date.now() >= hours * 3600_000 }));
}

/* ═════════════ Cancelamento ═════════════ */
function doCancel(b, actorId, reason = null) {
  const done = tx(() => {
    const r = db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ? AND status = 'confirmed'").run(Date.now(), actorId, reason, b.id);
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
/** Em série (exclusão ou bloqueio de um cliente): um que já mudou de situação não interrompe os outros. */
export function cancelQuietly(b, actorId) { try { doCancel(b, actorId); return true; } catch (err) { if (err instanceof HttpError) return false; throw err; } }
/** Para a agenda do celular do próprio cliente. */
export function ownIcs(user, id) {
  const b = db.prepare("SELECT * FROM bookings WHERE id = ? AND establishment_id = ? AND client_id = ? AND status = 'confirmed'").get(id, EST, user.id), s = getSettings(EST);
  if (!b) throw new HttpError(404, 'Agendamento não encontrado');
  return bookingIcs({ id: b.id, start: b.start, end: b.end, title: `${b.service_name} · ${s.name}`, place: [s.address, s.city].filter(Boolean).join(', '), description: `Com ${getPro(EST, b.pro_id)?.name || s.name}. Para remarcar ou cancelar: ${config.publicOrigin}/#/horarios`, host: new URL(config.publicOrigin).hostname });
}
/** A equipe tira (ou devolve) o direito de marcar pelo aplicativo, e pode liberar de uma vez o que a pessoa já tinha marcado. */
export function blockClient(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, { blocked: v.bool(), cancelUpcoming: v.bool() }, { required: ['blocked'] });
  if (!db.prepare('UPDATE clients SET booking_blocked = ?, updated_at = ? WHERE id = ? AND establishment_id = ?').run(f.blocked ? 1 : 0, Date.now(), id, EST).changes) throw new HttpError(404, 'Cliente não encontrado');
  const list = f.blocked && f.cancelUpcoming ? db.prepare("SELECT * FROM bookings WHERE customer_id = ? AND establishment_id = ? AND status = 'confirmed' AND start > ?").all(id, EST, Date.now()) : [];
  const cancelled = list.filter((b) => cancelQuietly(b, ctx.user.id)).length;
  audit(ctx, f.blocked ? 'client.blocked' : 'client.unblocked', id, { cancelled });
  return { ok: true, cancelled };
}
/** Muda o pedido de um horário já marcado: o cliente, dentro do prazo de alteração; a equipe, enquanto não for cancelado. */
function changeOrder(b, body) {
  const f = parse(body, { items: orderRule() }, { required: ['items'] });
  tx(() => { saveOrder(b.id, f.items); if (b.status === 'confirmed') scheduleUpsert(b); });
  broadcast({ type: 'bookings' });
  kick();
  return { ok: true, items: orderOf(b.id) };
}
export const ownOrder = (user, id, body) => changeOrder(ownBookingForChange(user, id), body);
export function staffOrder(ctx, id, body) {
  const b = staffBooking(ctx, id);
  if (b.status === 'cancelled') throw new HttpError(400, 'Este atendimento foi cancelado');
  const r = changeOrder(b, body);
  audit(ctx, 'booking.order', b.id);
  return r;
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

/** A equipe pode seguir sem a resposta do Google, mas só decidindo isso de forma explícita. O que já passou não depende dele. */
const staffExternal = (pro, slot, skip, moving = null) => (slot.end < Date.now() ? null : assertNoExternal(pro, slot.start, slot.end, {
  moving,
  strict: skip === true ? '' : `O Google não respondeu, e não dá para saber se ${pro.name.split(' ')[0]} tem outro compromisso neste horário.`,
}));

export async function staffCreateBooking(ctx, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, {
    proId: v.id(), serviceId: v.id(), start: timestamp(), clientId: v.nullable(v.id()), name: v.text(120, { min: 2, label: 'Nome' }), phone: optionalPhone(), consent: v.bool(),
    channel: v.oneOf(['telefone', 'presencial', 'painel']), notes: v.text(1000), interactionId: v.nullable(v.id()), offerId: v.nullable(v.id()), skipExternal: v.bool(), newClient: v.bool(),
  }, { required: ['proId', 'serviceId', 'start', ...(body?.clientId ? [] : ['name'])] });
  const { pro, svc } = loadPair(f.proId, f.serviceId);
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, f.start);
  await staffExternal(pro, slot, f.skipExternal);
  const id = uid('b_'), now = Date.now(), channel = f.channel || 'painel';
  try {
    tx(() => {
      releaseExpired();
      const { svc: current } = stillValid(pro.id, svc.id, slot.start, slot.end);
      const client = f.clientId ? db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(f.clientId, EST)
        : findOrCreateClient({ name: f.name, phone: f.phone, source: channel === 'presencial' ? 'presencial' : 'telefone', consent: f.consent && f.phone ? 'granted' : null, createNew: f.newClient });
      if (!client) throw new HttpError(404, 'Cliente não encontrado');
      const link = f.interactionId && db.prepare('SELECT id FROM crm_interactions WHERE id = ? AND establishment_id = ? AND client_id = ?').get(f.interactionId, EST, client.id);
      db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_id, customer_id, client_name, client_phone, client_email, notes, start, end, price,
        channel, created_by, created_at, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, EST, pro.id, svc.id, svc.name, client.user_id || null, client.id, client.name, formatPhone(client.phone_e164) || client.phone_raw, client.email,
          f.notes || '', slot.start, slot.end, current.price, channel, ctx.user.id, now, link ? link.id : null, link ? 'staff' : null);
      occupy(pro.id, slot.start, slot.end, id, ctx.user.id);
      if (link) db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, contacted_at = COALESCE(contacted_at, opened_at, ?), updated_at = ? WHERE id = ? AND status NOT IN ('pending','not_sent','do_not_contact')").run(id, now, now, link.id);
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

/** Remarcação pela equipe. Atômica: ou move tudo ou nada. Quem vê a agenda toda pode trocar o profissional; o colaborador, só o horário do que é dele. */
export async function staffReschedule(ctx, id, body) {
  const f = parse(body, { proId: v.id(), start: timestamp(), skipExternal: v.bool() }, { required: ['start'] });
  const b = staffBooking(ctx, id);
  if (b.status !== 'confirmed') throw new HttpError(400, 'Só atendimentos confirmados podem ser remarcados');
  const { pro, svc } = loadPair(f.proId || b.pro_id, b.service_id, { moving: b });
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, f.start);
  await staffExternal(pro, slot, f.skipExternal, b.id);
  try {
    tx(() => {
      const now = db.prepare('SELECT status, start, pro_id FROM bookings WHERE id = ?').get(b.id);
      if (now.status !== 'confirmed' || now.start !== b.start || now.pro_id !== b.pro_id) throw new HttpError(409, 'O atendimento mudou enquanto você remarcava. Atualize a agenda.');
      stillValid(pro.id, svc.id, slot.start, slot.end, { moving: b, staff: true });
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

/** Quem administra cancela qualquer um; o colaborador, só os da própria agenda (staffBooking confere). */
export function staffCancel(ctx, id, body) {
  const f = parse(body, { reason: v.text(200) });
  const b = staffBooking(ctx, id);
  const offers = doCancel(b, ctx.user.id, f.reason || null);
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
    db.prepare("UPDATE bookings SET status = 'completed', completed_at = ?, commission_pct = ?, commission_value = ? WHERE id = ?").run(Date.now(), pct, commissionOf(b.price, pct), b.id);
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
  const { list, unknown } = await externalBusy(pro, +day, +addDays(day, 1)), ext = list.filter((e) => !moving || e.booking !== moving.id);
  return {
    date: dayKey(day), closed: !slots, unverified: unknown,
    slots: (slots || []).map((s) => ({ time: s.time, start: s.start, free: !unitsOf(s.start, s.end).some((u) => taken.has(u)) && !ext.some((e) => overlaps(s.start, s.end, e.start, e.end)) })),
  };
}
