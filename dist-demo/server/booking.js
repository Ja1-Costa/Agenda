// Disponibilidade, trava de horários (hold), agendamentos do site e operações da agenda pela equipe.
// Invariante central: cada profissional tem no máximo UMA linha por bloco de 15 min em slot_units
// (chave primária). Reservas temporárias, agendamentos e bloqueios disputam os mesmos blocos.
import { audit } from './audit.js';
import { findOrCreateClient } from './clients.js';
import { config } from './config.js';
import { db, getPro, getPros, getService, getSettings, sha256, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { busyIntervals, deleteEvent, insertEvent, isLinked } from './google.js';
import { HttpError } from './http-error.js';
import { proScope, requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { addDays, atMinutes, dayKey, fromMin, MIN, overlaps, parseDay, startOfDay, toMin, UNIT_MS, unitsOf } from './time.js';

const isConflict = (err) => /UNIQUE|PRIMARY KEY/i.test(err.message);
const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Conta Google conectada do profissional (pelo vínculo de equipe). */
export const proUser = (proId) => db.prepare(`SELECT u.* FROM memberships m JOIN users u ON u.id = m.user_id
  WHERE m.pro_id = ? AND m.status = 'active' AND u.refresh_token IS NOT NULL LIMIT 1`).get(proId);

function releaseExpired(now = Date.now()) {
  const expired = db.prepare('SELECT DISTINCT pro_id, establishment_id FROM holds WHERE expires_at <= ?').all(now);
  if (!expired.length) return [];
  db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND expires_at <= ?").run(now);
  db.prepare('DELETE FROM holds WHERE expires_at <= ?').run(now);
  return expired;
}

export function sweep() {
  const released = tx(() => releaseExpired());
  for (const r of released) broadcast({ type: 'slots', proId: r.pro_id }, r.establishment_id);
  // Atendimento passado e não marcado como falta conta como realizado (prazo configurável)
  for (const e of db.prepare("SELECT id FROM establishments WHERE status = 'active'").all()) {
    const hours = getSettings(e.id).crm.autoCompleteHours;
    const cutoff = Date.now() - hours * 3600_000;
    const r = db.prepare("UPDATE bookings SET status = 'completed', completed_at = end WHERE establishment_id = ? AND status = 'confirmed' AND end < ?").run(e.id, cutoff);
    if (r.changes) broadcast({ type: 'bookings' }, e.id);
  }
}

/** Horários candidatos de um dia (só expediente e intervalos). */
function candidateSlots(pro, svc, day, { minStart = Date.now() + config.minNoticeMin * MIN } = {}) {
  const hours = pro.hours[day.getDay()];
  if (!hours) return null;
  const [open, close] = hours.map(toMin);
  const breaks = pro.breaks.map(([a, b]) => [toMin(a), toMin(b)]);
  const out = [];
  for (let t = open; t + svc.duration <= close; t += pro.slot_step) {
    if (breaks.some(([a, b]) => t < b && t + svc.duration > a)) continue;
    const start = +atMinutes(day, t);
    if (start < minStart) continue;
    out.push({ t, time: fromMin(t), start, end: start + svc.duration * MIN });
  }
  return out;
}

function loadPair(estId, proId, serviceId) {
  const pro = getPro(estId, proId);
  const svc = getService(estId, serviceId);
  if (!pro || !pro.active) throw new HttpError(404, 'Profissional não encontrado');
  if (!svc || !svc.active || svc.category !== pro.category) throw new HttpError(400, 'Serviço indisponível para este profissional');
  return { pro, svc };
}

/** Disponibilidade dia a dia: free | busy | held (outra pessoa finalizando) | mine. */
export async function availability(estId, { proId, serviceId, from, days }, viewer) {
  const { pro, svc } = loadPair(estId, proId, serviceId);
  const today = startOfDay(new Date());
  const first = parseDay(from) && parseDay(from) > today ? parseDay(from) : today;
  const n = Math.min(Number(days) || config.bookingWindowDays, config.bookingWindowDays);
  const last = addDays(today, config.bookingWindowDays);
  const rangeEnd = addDays(first, n) < last ? addDays(first, n) : last;

  const units = new Map(
    db.prepare('SELECT unit, kind, owner, expires_at FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ?')
      .all(pro.id, Math.floor(+first / UNIT_MS), Math.ceil(+rangeEnd / UNIT_MS))
      .filter((u) => u.kind !== 'hold' || u.expires_at > Date.now())
      .map((u) => [u.unit, u]),
  );
  let external = [];
  try { external = await busyIntervals(proUser(pro.id), +first, +rangeEnd); } catch (err) { console.warn('[google] busy:', err.message); }

  const out = [];
  for (let d = new Date(first); d < rangeEnd; d = addDays(d, 1)) {
    const slots = candidateSlots(pro, svc, d);
    if (!slots) { out.push({ date: dayKey(d), closed: true, slots: [] }); continue; }
    out.push({
      date: dayKey(d), closed: false,
      slots: slots.map((s) => {
        let status = 'free';
        for (const u of unitsOf(s.start, s.end)) {
          const hit = units.get(u);
          if (!hit) continue;
          if (hit.kind !== 'hold') { status = 'busy'; break; }
          if (viewer && hit.owner === viewer.id) { if (status === 'free') status = 'mine'; } else status = 'held';
        }
        if (status !== 'busy' && external.some((e) => overlaps(s.start, s.end, e.start, e.end))) status = 'busy';
        return { time: s.time, start: s.start, status };
      }),
    });
  }
  return { proId: pro.id, serviceId: svc.id, holdMinutes: config.holdMinutes, days: out };
}

async function assertNoExternal(pro, start, end) {
  try {
    const day = startOfDay(new Date(start));
    const ext = await busyIntervals(proUser(pro.id), +day, +addDays(day, 1), { fresh: true });
    if (ext.some((e) => overlaps(start, end, e.start, e.end))) throw new HttpError(409, 'Esse horário não está mais disponível.', { code: 'slot_taken' });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.warn('[google] busy:', err.message);
  }
}

/* ═════════════ Site: reserva temporária → confirmação ═════════════ */

/** Trava o horário para o usuário durante o checkout. Atômico: o primeiro que chegar leva. */
export async function createHold(estId, user, { proId, serviceId, start, rescheduleOf = null, ref = null }) {
  const { pro, svc } = loadPair(estId, proId, serviceId);
  start = Number(start);
  const day = startOfDay(new Date(start));
  if (day >= addDays(startOfDay(new Date()), config.bookingWindowDays)) throw new HttpError(400, 'Data fora da janela de agendamento');
  const slot = (candidateSlots(pro, svc, day) || []).find((s) => s.start === start);
  if (!slot) throw new HttpError(400, 'Horário inválido para este serviço');
  if (rescheduleOf) ownBookingForChange(estId, user, rescheduleOf, { proId: pro.id, serviceId: svc.id });
  await assertNoExternal(pro, slot.start, slot.end);

  const now = Date.now();
  const hold = { id: uid('h_'), expiresAt: now + config.holdMinutes * MIN };
  const released = [];
  try {
    tx(() => {
      released.push(...releaseExpired(now).map((r) => r.pro_id));
      released.push(...db.prepare('SELECT DISTINCT pro_id FROM holds WHERE user_id = ?').all(user.id).map((r) => r.pro_id));
      db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(user.id);
      db.prepare('DELETE FROM holds WHERE user_id = ?').run(user.id);
      db.prepare('INSERT INTO holds (id, user_id, pro_id, service_id, start, end, expires_at, establishment_id, ref_token, reschedule_of) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(hold.id, user.id, pro.id, svc.id, slot.start, slot.end, hold.expiresAt, estId, typeof ref === 'string' ? ref.slice(0, 100) : null, rescheduleOf);
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner, expires_at) VALUES (?,?, 'hold', ?,?,?)");
      for (const u of unitsOf(slot.start, slot.end)) {
        // No reagendamento, os blocos do próprio atendimento original podem ser reaproveitados
        if (rescheduleOf && db.prepare("SELECT 1 FROM slot_units WHERE pro_id = ? AND unit = ? AND kind = 'booking' AND ref = ?").get(pro.id, u, rescheduleOf)) continue;
        ins.run(pro.id, u, hold.id, user.id, hold.expiresAt);
      }
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'Alguém acabou de reservar esse horário. Escolha outro, por favor.', { code: 'slot_taken' });
    throw err;
  }
  for (const p of new Set([...released, pro.id])) broadcast({ type: 'slots', proId: p }, estId);
  return { holdId: hold.id, expiresAt: hold.expiresAt, start: slot.start, end: slot.end, holdMinutes: config.holdMinutes };
}

export function releaseHold(estId, user, holdId) {
  const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ? AND establishment_id = ?').get(holdId, user.id, estId);
  if (!hold) return { ok: true };
  tx(() => {
    db.prepare('DELETE FROM slot_units WHERE ref = ?').run(hold.id);
    db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
  });
  broadcast({ type: 'slots', proId: hold.pro_id }, estId);
  return { ok: true };
}

/** Link rastreável → interação do CRM (o token não carrega dados pessoais). */
export function resolveRef(estId, ref) {
  if (!ref || typeof ref !== 'string' || ref.length > 100) return null;
  return db.prepare('SELECT * FROM tracking_links WHERE token_hash = ? AND establishment_id = ? AND expires_at > ?').get(sha256(ref), estId, Date.now());
}

/** Converte a reserva temporária em agendamento (ou move o agendamento, no reagendamento). */
export async function confirmHold(estId, user, body) {
  const phone = clean(body.phone, 30);
  const e164 = normalizePhone(phone);
  if (!e164) throw new HttpError(400, 'Informe um WhatsApp válido, com DDD');
  const now = Date.now();

  let previous = null;

  const booking = tx(() => {
    releaseExpired(now);
    const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ? AND establishment_id = ?').get(body.holdId, user.id, estId);
    if (!hold) throw new HttpError(410, `Sua reserva de ${config.holdMinutes} minutos expirou. Escolha o horário de novo.`, { code: 'hold_expired' });
    const svc = getService(estId, hold.service_id);
    const client = findOrCreateClient(estId, {
      userId: user.id, name: clean(body.name, 120) || user.name, phone, email: user.email.endsWith('.demo') ? null : user.email,
      source: 'site', consent: body.consent === true ? 'granted' : null,
    });

    if (hold.reschedule_of) {
      const b = ownBookingForChange(estId, user, hold.reschedule_of, { proId: hold.pro_id, serviceId: hold.service_id });
      previous = { ...b };
      db.prepare('DELETE FROM slot_units WHERE ref = ?').run(b.id);
      const moved = db.prepare("UPDATE slot_units SET kind = 'booking', ref = ?, owner = ?, expires_at = NULL WHERE ref = ?").run(b.id, user.id, hold.id);
      // Blocos reaproveitados do horário antigo foram removidos acima: recoloca os que faltam
      const want = unitsOf(hold.start, hold.end);
      if (moved.changes !== want.length) {
        const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner) VALUES (?,?, 'booking', ?, ?)");
        const have = new Set(db.prepare('SELECT unit FROM slot_units WHERE ref = ?').all(b.id).map((r) => r.unit));
        for (const u of want) if (!have.has(u)) ins.run(hold.pro_id, u, b.id, user.id);
      }
      db.prepare(`UPDATE bookings SET start = ?, end = ?, rescheduled_from = ?, reschedule_count = reschedule_count + 1, confirmation = 'pending' WHERE id = ?`)
        .run(hold.start, hold.end, b.start, b.id);
      db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
      return { ...b, start: hold.start, end: hold.end };
    }

    const link = resolveRef(estId, hold.ref_token);
    const b = {
      id: uid('b_'), establishment_id: estId, pro_id: hold.pro_id, service_id: hold.service_id, client_id: user.id, customer_id: client.id,
      client_name: clean(body.name, 120) || user.name, client_phone: formatPhone(e164), client_email: user.email,
      notes: clean(body.notes, 2000), placement: clean(body.placement, 60), size: clean(body.size, 30),
      start: hold.start, end: hold.end, price: svc.price, created_at: now,
      attribution_interaction: link?.interaction_id || null, attribution_kind: link ? (link.client_id === client.id ? 'link' : 'link_other') : null,
    };
    db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, client_id, customer_id, client_name, client_phone, client_email, notes, placement, size,
      start, end, price, channel, created_by, created_at, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'site', ?, ?, ?, ?)`)
      .run(b.id, estId, b.pro_id, b.service_id, b.client_id, b.customer_id, b.client_name, b.client_phone, b.client_email, b.notes, b.placement, b.size,
        b.start, b.end, b.price, user.id, b.created_at, b.attribution_interaction, b.attribution_kind);
    const moved = db.prepare("UPDATE slot_units SET kind = 'booking', ref = ?, owner = ?, expires_at = NULL WHERE ref = ?").run(b.id, user.id, hold.id);
    if (moved.changes !== unitsOf(hold.start, hold.end).length) throw new HttpError(409, 'Esse horário não está mais disponível.');
    db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
    if (link) {
      db.prepare('UPDATE tracking_links SET booking_id = ? WHERE token_hash = ?').run(b.id, link.token_hash);
      if (link.client_id === client.id) {
        db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, updated_at = ? WHERE id = ? AND status NOT IN ('do_not_contact')").run(b.id, now, link.interaction_id);
        db.prepare("UPDATE waitlist SET status = 'booked' WHERE client_id = ? AND status = 'active' AND service_id = ?").run(client.id, b.service_id);
        db.prepare("UPDATE waitlist_offers SET status = 'booked' WHERE id = (SELECT waitlist_offer_id FROM crm_interactions WHERE id = ?)").run(link.interaction_id);
      }
    }
    return b;
  });

  broadcast({ type: 'slots', proId: booking.pro_id }, estId);
  broadcast({ type: 'bookings', proId: booking.pro_id }, estId);
  if (previous) await removeFromGoogle(previous);
  await syncToGoogle(estId, booking.id);
  return getBooking(estId, booking.id, true);
}

/** Agendamento do próprio cliente que ainda pode ser alterado pelo site. */
function ownBookingForChange(estId, user, id, { proId, serviceId } = {}) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ? AND client_id = ?').get(id, estId, user.id);
  if (!b || b.status !== 'confirmed') throw new HttpError(404, 'Agendamento não encontrado');
  const hours = getSettings(estId).cancelNoticeHours;
  if (b.start - Date.now() < hours * 3600_000) throw new HttpError(400, `Alterações pelo site só até ${hours}h antes. Fale com o estabelecimento.`, { code: 'too_late' });
  if (proId && (b.pro_id !== proId || b.service_id !== serviceId)) throw new HttpError(400, 'Para trocar serviço ou profissional, cancele e agende de novo');
  return b;
}

/* ═════════════ Google Agenda ═════════════ */
function eventFor(b, pro, svc, forClient) {
  const lines = [
    `Serviço: ${svc.name}`, `Profissional: ${pro.name}`,
    !forClient && `Cliente: ${b.client_name}`, !forClient && b.client_phone && `WhatsApp: ${b.client_phone}`,
    b.placement && `Local do corpo: ${b.placement}`, b.size && `Tamanho: ${b.size}`,
    b.notes && `\nObservações:\n${b.notes}`,
  ].filter(Boolean);
  return {
    summary: forClient ? `${svc.name} com ${pro.name}` : `${svc.name} · ${b.client_name}`,
    description: lines.join('\n'),
    start: { dateTime: new Date(b.start).toISOString(), timeZone: config.timezone },
    end: { dateTime: new Date(b.end).toISOString(), timeZone: config.timezone },
    colorId: pro.category === 'barber' ? '5' : '11',
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }] },
    extendedProperties: { private: { app: 'navalha-tinta', bookingId: b.id } },
  };
}

async function syncToGoogle(estId, bookingId) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
  const pro = getPro(estId, b.pro_id), svc = getService(estId, b.service_id);
  const owner = proUser(b.pro_id);
  const client = b.client_id && db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id);
  const tasks = [];
  if (isLinked(owner)) tasks.push(insertEvent(owner, eventFor(b, pro, svc, false)).then((ev) => ev && db.prepare('UPDATE bookings SET gcal_pro_event = ? WHERE id = ?').run(ev.id, b.id)));
  if (isLinked(client) && client.id !== owner?.id) tasks.push(insertEvent(client, eventFor(b, pro, svc, true)).then((ev) => ev && db.prepare('UPDATE bookings SET gcal_client_event = ? WHERE id = ?').run(ev.id, b.id)));
  for (const r of await Promise.allSettled(tasks)) if (r.status === 'rejected') console.warn('[google] insert:', r.reason.message);
}

async function removeFromGoogle(b) {
  const owner = proUser(b.pro_id);
  const client = b.client_id && db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id);
  await Promise.allSettled([
    b.gcal_pro_event && isLinked(owner) && deleteEvent(owner, b.gcal_pro_event),
    b.gcal_client_event && isLinked(client) && deleteEvent(client, b.gcal_client_event),
  ].filter(Boolean));
  db.prepare('UPDATE bookings SET gcal_pro_event = NULL, gcal_client_event = NULL WHERE id = ?').run(b.id);
}

/* ═════════════ Leitura ═════════════ */
export function getBooking(estId, id, full) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, estId);
  return b && toPublicBooking(b, full);
}

export function toPublicBooking(b, full) {
  const svc = db.prepare('SELECT name FROM services WHERE id = ?').get(b.service_id);
  const out = {
    id: b.id, proId: b.pro_id, serviceId: b.service_id, serviceName: svc?.name, start: b.start, end: b.end,
    price: b.price, status: b.status, confirmation: b.confirmation, channel: b.channel, rescheduleCount: b.reschedule_count,
    synced: { pro: Boolean(b.gcal_pro_event), client: Boolean(b.gcal_client_event) },
  };
  if (full) Object.assign(out, {
    clientName: b.client_name, clientPhone: b.client_phone, clientEmail: b.client_email, customerId: b.customer_id,
    notes: b.notes, placement: b.placement, size: b.size, attributed: Boolean(b.attribution_interaction),
  });
  return out;
}

export function myBookings(estId, user) {
  const hours = getSettings(estId).cancelNoticeHours;
  return db.prepare('SELECT * FROM bookings WHERE client_id = ? AND establishment_id = ? ORDER BY start DESC LIMIT 100').all(user.id, estId)
    .map((b) => ({ ...toPublicBooking(b, false), canChange: b.status === 'confirmed' && b.start - Date.now() >= hours * 3600_000 }));
}

/* ═════════════ Cancelamento ═════════════ */
async function doCancel(estId, b, actorId) {
  tx(() => {
    db.prepare("UPDATE bookings SET status = 'cancelled', cancelled_at = ?, cancelled_by = ? WHERE id = ?").run(Date.now(), actorId, b.id);
    db.prepare('DELETE FROM slot_units WHERE ref = ?').run(b.id);
  });
  broadcast({ type: 'slots', proId: b.pro_id }, estId);
  broadcast({ type: 'bookings', proId: b.pro_id }, estId);
  const { onSlotFreed } = await import('./waitlist.js');
  onSlotFreed(estId, b);
  await removeFromGoogle(b);
}

export async function cancelOwnBooking(estId, user, id) {
  const b = ownBookingForChange(estId, user, id);
  await doCancel(estId, b, user.id);
  return { ok: true };
}

/* ═════════════ Equipe: agenda operacional ═════════════ */
function staffBooking(ctx, id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!b) throw new HttpError(404, 'Agendamento não encontrado');
  const scope = proScope(ctx);
  if (scope && b.pro_id !== scope) throw new HttpError(403, 'Você só pode alterar a sua própria agenda');
  return b;
}

function checkPro(ctx, proId) {
  requirePerm(ctx, 'agenda.manage');
  const scope = proScope(ctx);
  if (scope && proId !== scope) throw new HttpError(403, 'Você só pode alterar a sua própria agenda');
}

/** Slot válido para a equipe: dentro do expediente e fora do intervalo; aceita registrar até 24 h atrás. */
function staffSlot(pro, svc, start) {
  const day = startOfDay(new Date(start));
  const slots = candidateSlots(pro, svc, day, { minStart: Date.now() - 24 * 3600_000 }) || [];
  const hit = slots.find((s) => s.start === start);
  if (hit) return hit;
  // Encaixe em horário fora da grade do profissional (ex.: 10:15), ainda dentro do expediente
  const h = pro.hours[day.getDay()];
  const t = Math.round((start - +day) / MIN);
  if (!h || t < toMin(h[0]) || t + svc.duration > toMin(h[1]) || t % 15) throw new HttpError(400, 'Horário fora do expediente deste profissional');
  if (pro.breaks.some(([a, b]) => t < toMin(b) && t + svc.duration > toMin(a))) throw new HttpError(400, 'Horário cai no intervalo do profissional');
  if (start > Date.now() + 120 * 86400_000) throw new HttpError(400, 'Data muito distante');
  return { start, end: start + svc.duration * MIN };
}

export async function staffCreateBooking(ctx, body) {
  const { pro, svc } = loadPair(ctx.est.id, body.proId, body.serviceId);
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, Number(body.start));
  await assertNoExternal(pro, slot.start, slot.end);
  let client;
  if (body.clientId) {
    client = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(body.clientId, ctx.est.id);
    if (!client) throw new HttpError(404, 'Cliente não encontrado');
  } else {
    requirePerm(ctx, 'clients.edit');
    const phone = clean(body.phone, 30);
    if (!normalizePhone(phone)) throw new HttpError(400, 'Telefone do cliente inválido');
    if (clean(body.name, 120).length < 2) throw new HttpError(400, 'Informe o nome do cliente');
    client = findOrCreateClient(ctx.est.id, { name: body.name, phone, email: clean(body.email, 120) || null, source: body.channel === 'presencial' ? 'presencial' : 'telefone', consent: body.consent === true ? 'granted' : null });
  }
  const channel = ['telefone', 'presencial', 'painel'].includes(body.channel) ? body.channel : 'painel';
  const id = uid('b_');
  const link = body.interactionId && db.prepare('SELECT id FROM crm_interactions WHERE id = ? AND establishment_id = ? AND client_id = ?').get(body.interactionId, ctx.est.id, client.id);
  try {
    tx(() => {
      db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, client_id, customer_id, client_name, client_phone, client_email, notes, start, end, price,
        status, confirmation, channel, created_by, created_at, attribution_interaction, attribution_kind) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, ctx.est.id, pro.id, svc.id, client.user_id || null, client.id, client.name, formatPhone(client.phone_e164) || client.phone_raw, client.email,
          clean(body.notes, 2000), slot.start, slot.end, svc.price, slot.end < Date.now() ? 'completed' : 'confirmed', 'confirmed', channel, ctx.user.id, Date.now(),
          link ? link.id : null, link ? 'staff' : null);
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner) VALUES (?,?, 'booking', ?, ?)");
      for (const u of unitsOf(slot.start, slot.end)) ins.run(pro.id, u, id, ctx.user.id);
      if (link) db.prepare("UPDATE crm_interactions SET status = 'booked', booking_id = ?, updated_at = ? WHERE id = ?").run(id, Date.now(), link.id);
      if (body.waitlistOfferId) db.prepare("UPDATE waitlist_offers SET status = 'booked' WHERE id = ? AND establishment_id = ?").run(body.waitlistOfferId, ctx.est.id);
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'Este horário já está ocupado (ou foi reservado agora há pouco).', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'booking.created', id, { channel, proId: pro.id, start: slot.start });
  broadcast({ type: 'slots', proId: pro.id }, ctx.est.id);
  broadcast({ type: 'bookings', proId: pro.id }, ctx.est.id);
  await syncToGoogle(ctx.est.id, id);
  return getBooking(ctx.est.id, id, true);
}

/** Reagendamento pela equipe (pode trocar profissional). Atômico: ou move tudo ou nada. */
export async function staffReschedule(ctx, id, body) {
  const b = staffBooking(ctx, id);
  if (b.status !== 'confirmed') throw new HttpError(400, 'Só atendimentos confirmados podem ser remarcados');
  const proId = body.proId || b.pro_id;
  const { pro, svc } = loadPair(ctx.est.id, proId, b.service_id);
  checkPro(ctx, pro.id);
  const slot = staffSlot(pro, svc, Number(body.start));
  await assertNoExternal(pro, slot.start, slot.end);
  try {
    tx(() => {
      db.prepare('DELETE FROM slot_units WHERE ref = ?').run(b.id);
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner) VALUES (?,?, 'booking', ?, ?)");
      for (const u of unitsOf(slot.start, slot.end)) ins.run(pro.id, u, b.id, ctx.user.id);
      db.prepare("UPDATE bookings SET pro_id = ?, start = ?, end = ?, rescheduled_from = ?, reschedule_count = reschedule_count + 1, confirmation = 'pending' WHERE id = ?")
        .run(pro.id, slot.start, slot.end, b.start, b.id);
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'O novo horário já está ocupado. Nada foi alterado.', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'booking.rescheduled', b.id, { from: b.start, to: slot.start, fromPro: b.pro_id, toPro: pro.id });
  for (const p of new Set([b.pro_id, pro.id])) { broadcast({ type: 'slots', proId: p }, ctx.est.id); broadcast({ type: 'bookings', proId: p }, ctx.est.id); }
  const { onSlotFreed } = await import('./waitlist.js');
  onSlotFreed(ctx.est.id, b);
  await removeFromGoogle(b);
  await syncToGoogle(ctx.est.id, b.id);
  return getBooking(ctx.est.id, b.id, true);
}

export async function staffCancel(ctx, id, reason = '') {
  const b = staffBooking(ctx, id);
  requirePerm(ctx, 'agenda.manage');
  if (b.status === 'cancelled') throw new HttpError(400, 'Já cancelado');
  await doCancel(ctx.est.id, b, ctx.user.id);
  audit(ctx, 'booking.cancelled', b.id, { start: b.start, reason: clean(reason, 200) });
  return { ok: true };
}

/** confirmado pelo cliente | realizado | falta | voltar para "agendado" */
export function staffSetStatus(ctx, id, body) {
  const b = staffBooking(ctx, id);
  requirePerm(ctx, 'agenda.manage');
  const now = Date.now();
  if (body.confirmation === 'confirmed' || body.confirmation === 'pending') {
    db.prepare('UPDATE bookings SET confirmation = ? WHERE id = ?').run(body.confirmation, b.id);
  }
  if (body.status) {
    if (!['completed', 'no_show', 'confirmed'].includes(body.status)) throw new HttpError(400, 'Status inválido');
    if (b.status === 'cancelled') throw new HttpError(400, 'Atendimento cancelado');
    if ((body.status === 'completed' || body.status === 'no_show') && b.start > now) throw new HttpError(400, 'Só é possível concluir ou marcar falta depois do início do horário');
    db.prepare('UPDATE bookings SET status = ?, completed_at = ? WHERE id = ?').run(body.status, body.status === 'completed' ? now : null, b.id);
    audit(ctx, `booking.${body.status}`, b.id);
  }
  broadcast({ type: 'bookings', proId: b.pro_id }, ctx.est.id);
  return getBooking(ctx.est.id, b.id, true);
}

export function staffCreateBlock(ctx, body) {
  const pro = getPro(ctx.est.id, body.proId);
  if (!pro) throw new HttpError(404, 'Profissional não encontrado');
  checkPro(ctx, pro.id);
  const start = Math.floor(Number(body.start) / UNIT_MS) * UNIT_MS;
  const end = Math.ceil(Number(body.end) / UNIT_MS) * UNIT_MS;
  if (!(end > start) || end - start > 14 * 3600_000) throw new HttpError(400, 'Período de bloqueio inválido (até 14 horas)');
  const id = uid('blk_');
  try {
    tx(() => {
      db.prepare('INSERT INTO blocks (id, establishment_id, pro_id, start, end, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, ctx.est.id, pro.id, start, end, clean(body.reason, 120), ctx.user.id, Date.now());
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner) VALUES (?,?, 'block', ?, ?)");
      for (const u of unitsOf(start, end)) ins.run(pro.id, u, id, ctx.user.id);
    });
  } catch (err) {
    if (isConflict(err)) throw new HttpError(409, 'Há atendimentos ou reservas neste período. Remarque-os antes de bloquear.', { code: 'slot_taken' });
    throw err;
  }
  audit(ctx, 'block.created', id, { proId: pro.id, start, end });
  broadcast({ type: 'slots', proId: pro.id }, ctx.est.id);
  broadcast({ type: 'bookings', proId: pro.id }, ctx.est.id);
  return { id, start, end };
}

export function staffDeleteBlock(ctx, id) {
  const blk = db.prepare('SELECT * FROM blocks WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!blk) throw new HttpError(404, 'Bloqueio não encontrado');
  checkPro(ctx, blk.pro_id);
  tx(() => { db.prepare('DELETE FROM slot_units WHERE ref = ?').run(id); db.prepare('DELETE FROM blocks WHERE id = ?').run(id); });
  audit(ctx, 'block.deleted', id);
  broadcast({ type: 'slots', proId: blk.pro_id }, ctx.est.id);
  broadcast({ type: 'bookings', proId: blk.pro_id }, ctx.est.id);
  return { ok: true };
}

/** Agenda do dia (ou intervalo curto) para a equipe. */
export function staffAgenda(ctx, q) {
  const day = parseDay(q.get('date')) || startOfDay(new Date());
  const days = Math.min(Math.max(Number(q.get('days')) || 1, 1), 7);
  const from = +day, to = +addDays(day, days);
  const scope = proScope(ctx);
  const pros = getPros(ctx.est.id).filter((p) => !scope || p.id === scope);
  const want = q.get('pro') && pros.some((p) => p.id === q.get('pro')) ? [q.get('pro')] : pros.map((p) => p.id);
  if (!want.length) return { date: dayKey(day), pros: [], bookings: [], blocks: [] };
  const marks = want.map(() => '?').join(',');
  const bookings = db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND pro_id IN (${marks}) AND start < ? AND end > ? ORDER BY start`)
    .all(ctx.est.id, ...want, to, from).map((b) => toPublicBooking(b, true));
  const blocks = db.prepare(`SELECT * FROM blocks WHERE establishment_id = ? AND pro_id IN (${marks}) AND start < ? AND end > ? ORDER BY start`)
    .all(ctx.est.id, ...want, to, from).map((x) => ({ id: x.id, proId: x.pro_id, start: x.start, end: x.end, reason: x.reason }));
  const holds = db.prepare(`SELECT pro_id, start, end FROM holds WHERE establishment_id = ? AND pro_id IN (${marks}) AND start < ? AND end > ? AND expires_at > ?`)
    .all(ctx.est.id, ...want, to, from, Date.now()).map((h) => ({ proId: h.pro_id, start: h.start, end: h.end }));
  return { date: dayKey(day), days, pros: pros.filter((p) => want.includes(p.id)).map(({ email, ...p }) => p), bookings, blocks, holds };
}

/** Horários livres para a equipe (mesma regra do site, sem antecedência mínima). */
export async function staffSlots(ctx, q) {
  const { pro, svc } = loadPair(ctx.est.id, q.get('pro'), q.get('service'));
  checkPro(ctx, pro.id);
  const day = parseDay(q.get('date')) || startOfDay(new Date());
  const slots = candidateSlots(pro, svc, day, { minStart: Date.now() - 24 * 3600_000 }) || [];
  const busy = db.prepare('SELECT unit FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ? AND (kind <> \'hold\' OR expires_at > ?)')
    .all(pro.id, Math.floor(+day / UNIT_MS), Math.ceil(+addDays(day, 1) / UNIT_MS), Date.now());
  const taken = new Set(busy.map((u) => u.unit));
  let ext = [];
  try { ext = await busyIntervals(proUser(pro.id), +day, +addDays(day, 1)); } catch { /* ignore */ }
  return {
    date: dayKey(day),
    slots: slots.map((s) => ({ time: s.time, start: s.start, free: !unitsOf(s.start, s.end).some((u) => taken.has(u)) && !ext.some((e) => overlaps(s.start, s.end, e.start, e.end)) })),
  };
}
