// Disponibilidade, reserva temporária (lock) e confirmação de agendamentos.
import { config } from './config.js';
import { db, getPro, getService, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { busyIntervals, deleteEvent, insertEvent, isLinked } from './google.js';
import { HttpError } from './http-error.js';
import { addDays, atMinutes, dayKey, fromMin, MIN, overlaps, parseDay, startOfDay, toMin, UNIT_MS, unitsOf } from './time.js';

const proUser = (proId) => db.prepare('SELECT * FROM users WHERE pro_id = ? AND refresh_token IS NOT NULL ORDER BY role DESC LIMIT 1').get(proId);

/** Libera reservas temporárias vencidas. Sempre chamado dentro de transação. */
function releaseExpired(now = Date.now()) {
  const expired = db.prepare('SELECT DISTINCT pro_id FROM holds WHERE expires_at <= ?').all(now);
  if (!expired.length) return [];
  db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND expires_at <= ?").run(now);
  db.prepare('DELETE FROM holds WHERE expires_at <= ?').run(now);
  return expired.map((r) => r.pro_id);
}

export function sweepHolds() {
  const pros = tx(() => releaseExpired());
  for (const proId of pros) broadcast({ type: 'slots', proId });
}

/** Horários candidatos de um dia, só pelo expediente (sem olhar ocupação). */
function candidateSlots(pro, svc, day) {
  const hours = pro.hours[day.getDay()];
  if (!hours) return null;
  const [open, close] = hours.map(toMin);
  const breaks = pro.breaks.map(([a, b]) => [toMin(a), toMin(b)]);
  const minStart = Date.now() + config.minNoticeMin * MIN;
  const out = [];
  for (let t = open; t + svc.duration <= close; t += pro.slot_step) {
    if (breaks.some(([a, b]) => t < b && t + svc.duration > a)) continue;
    const start = +atMinutes(day, t);
    if (start < minStart) continue;
    out.push({ t, time: fromMin(t), start, end: start + svc.duration * MIN });
  }
  return out;
}

function loadPair(proId, serviceId) {
  const pro = getPro(proId);
  const svc = getService(serviceId);
  if (!pro || !pro.active) throw new HttpError(404, 'Profissional não encontrado');
  if (!svc || !svc.active || svc.category !== pro.category) throw new HttpError(400, 'Serviço indisponível para este profissional');
  return { pro, svc };
}

/** Disponibilidade dia a dia: free | busy | held (reservando por outra pessoa) | mine. */
export async function availability({ proId, serviceId, from, days }, user) {
  const { pro, svc } = loadPair(proId, serviceId);
  const today = startOfDay(new Date());
  const first = parseDay(from) && parseDay(from) > today ? parseDay(from) : today;
  const n = Math.min(Number(days) || config.bookingWindowDays, config.bookingWindowDays);
  const last = addDays(today, config.bookingWindowDays);
  const rangeEnd = addDays(first, n) < last ? addDays(first, n) : last;

  const units = new Map(
    db.prepare('SELECT unit, kind, owner, expires_at FROM slot_units WHERE pro_id = ? AND unit >= ? AND unit < ?')
      .all(pro.id, Math.floor(+first / UNIT_MS), Math.ceil(+rangeEnd / UNIT_MS))
      .filter((u) => u.kind === 'booking' || u.expires_at > Date.now())
      .map((u) => [u.unit, u]),
  );
  let external = [];
  const owner = proUser(pro.id);
  try { external = await busyIntervals(owner, +first, +rangeEnd); } catch (err) { console.warn('[google] busy:', err.message); }

  const out = [];
  for (let d = new Date(first); d < rangeEnd; d = addDays(d, 1)) {
    const slots = candidateSlots(pro, svc, d);
    if (!slots) { out.push({ date: dayKey(d), closed: true, slots: [] }); continue; }
    out.push({
      date: dayKey(d),
      closed: false,
      slots: slots.map((s) => {
        let status = 'free';
        for (const u of unitsOf(s.start, s.end)) {
          const hit = units.get(u);
          if (!hit) continue;
          if (hit.kind === 'booking') { status = 'busy'; break; }
          if (hit.owner === user?.id) { if (status === 'free') status = 'mine'; } else status = 'held';
        }
        if (status !== 'busy' && external.some((e) => overlaps(s.start, s.end, e.start, e.end))) status = 'busy';
        return { time: s.time, start: s.start, status };
      }),
    });
  }
  return { proId: pro.id, serviceId: svc.id, holdMinutes: config.holdMinutes, days: out };
}

/** Trava o horário para o usuário durante o checkout. Atômico: o primeiro que chegar leva. */
export async function createHold(user, { proId, serviceId, start }) {
  const { pro, svc } = loadPair(proId, serviceId);
  start = Number(start);
  const day = startOfDay(new Date(start));
  if (day >= addDays(startOfDay(new Date()), config.bookingWindowDays)) throw new HttpError(400, 'Data fora da janela de agendamento');
  const slot = (candidateSlots(pro, svc, day) || []).find((s) => s.start === start);
  if (!slot) throw new HttpError(400, 'Horário inválido para este serviço');

  // Compromissos pessoais no Google do profissional (consulta sem cache)
  try {
    const ext = await busyIntervals(proUser(pro.id), +day, +addDays(day, 1), { fresh: true });
    if (ext.some((e) => overlaps(slot.start, slot.end, e.start, e.end))) throw new HttpError(409, 'Esse horário não está mais disponível.');
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.warn('[google] busy:', err.message);
  }

  const now = Date.now();
  const hold = { id: uid('h_'), expiresAt: now + config.holdMinutes * MIN };
  const released = [];
  try {
    tx(() => {
      released.push(...releaseExpired(now));
      // Um checkout por vez: libera outra reserva temporária do mesmo usuário
      const mine = db.prepare('SELECT DISTINCT pro_id FROM holds WHERE user_id = ?').all(user.id);
      released.push(...mine.map((r) => r.pro_id));
      db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(user.id);
      db.prepare('DELETE FROM holds WHERE user_id = ?').run(user.id);

      db.prepare('INSERT INTO holds (id, user_id, pro_id, service_id, start, end, expires_at) VALUES (?,?,?,?,?,?,?)')
        .run(hold.id, user.id, pro.id, svc.id, slot.start, slot.end, hold.expiresAt);
      const ins = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner, expires_at) VALUES (?,?, 'hold', ?,?,?)");
      for (const u of unitsOf(slot.start, slot.end)) ins.run(pro.id, u, hold.id, user.id, hold.expiresAt);
    });
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(err.message)) {
      throw new HttpError(409, 'Alguém acabou de reservar esse horário. Escolha outro, por favor.', { code: 'slot_taken' });
    }
    throw err;
  }
  for (const p of new Set([...released, pro.id])) broadcast({ type: 'slots', proId: p });
  return { holdId: hold.id, expiresAt: hold.expiresAt, start: slot.start, end: slot.end, holdMinutes: config.holdMinutes };
}

export function releaseHold(user, holdId) {
  const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ?').get(holdId, user.id);
  if (!hold) return { ok: true };
  tx(() => {
    db.prepare('DELETE FROM slot_units WHERE ref = ?').run(hold.id);
    db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
  });
  broadcast({ type: 'slots', proId: hold.pro_id });
  return { ok: true };
}

const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Converte a reserva temporária em agendamento. */
export async function confirmHold(user, body) {
  const phone = clean(body.phone, 30);
  if (phone.replace(/\D/g, '').length < 10) throw new HttpError(400, 'Informe um WhatsApp válido');
  const now = Date.now();

  const booking = tx(() => {
    releaseExpired(now);
    const hold = db.prepare('SELECT * FROM holds WHERE id = ? AND user_id = ?').get(body.holdId, user.id);
    if (!hold) throw new HttpError(410, `Sua reserva de ${config.holdMinutes} minutos expirou. Escolha o horário de novo.`, { code: 'hold_expired' });
    const svc = getService(hold.service_id);
    const b = {
      id: uid('b_'), pro_id: hold.pro_id, service_id: hold.service_id, client_id: user.id,
      client_name: clean(body.name, 120) || user.name, client_phone: phone, client_email: user.email,
      notes: clean(body.notes, 2000), placement: clean(body.placement, 60), size: clean(body.size, 30),
      start: hold.start, end: hold.end, price: svc.price, created_at: now,
    };
    db.prepare(`INSERT INTO bookings (id, pro_id, service_id, client_id, client_name, client_phone, client_email, notes, placement, size, start, end, price, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(b.id, b.pro_id, b.service_id, b.client_id, b.client_name, b.client_phone, b.client_email, b.notes, b.placement, b.size, b.start, b.end, b.price, b.created_at);
    const moved = db.prepare("UPDATE slot_units SET kind = 'booking', ref = ?, owner = ?, expires_at = NULL WHERE ref = ?").run(b.id, user.id, hold.id);
    if (moved.changes !== unitsOf(hold.start, hold.end).length) throw new HttpError(409, 'Esse horário não está mais disponível.');
    db.prepare('DELETE FROM holds WHERE id = ?').run(hold.id);
    if (!user.phone) db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone, user.id);
    return b;
  });

  broadcast({ type: 'slots', proId: booking.pro_id });
  broadcast({ type: 'bookings', proId: booking.pro_id });
  await syncToGoogle(booking, user);
  return getBooking(booking.id);
}

function eventFor(b, pro, svc, forClient) {
  const lines = [
    `Serviço: ${svc.name}`, `Profissional: ${pro.name}`,
    !forClient && `Cliente: ${b.client_name}`, !forClient && `WhatsApp: ${b.client_phone}`,
    b.placement && `Local do corpo: ${b.placement}`, b.size && `Tamanho: ${b.size}`,
    b.notes && `\nObservações:\n${b.notes}`, '\n— Agendado via Navalha & Tinta',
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

async function syncToGoogle(b, client) {
  const pro = getPro(b.pro_id), svc = getService(b.service_id);
  const owner = proUser(b.pro_id);
  const tasks = [];
  if (isLinked(owner)) {
    tasks.push(insertEvent(owner, eventFor(b, pro, svc, false))
      .then((ev) => ev && db.prepare('UPDATE bookings SET gcal_pro_event = ? WHERE id = ?').run(ev.id, b.id)));
  }
  if (isLinked(client) && client.id !== owner?.id) {
    tasks.push(insertEvent(client, eventFor(b, pro, svc, true))
      .then((ev) => ev && db.prepare('UPDATE bookings SET gcal_client_event = ? WHERE id = ?').run(ev.id, b.id)));
  }
  const results = await Promise.allSettled(tasks);
  for (const r of results) if (r.status === 'rejected') console.warn('[google] insert:', r.reason.message);
}

export function getBooking(id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  return b && toPublicBooking(b, true);
}

export function toPublicBooking(b, full) {
  const svc = getService(b.service_id);
  const out = {
    id: b.id, proId: b.pro_id, serviceId: b.service_id, serviceName: svc?.name, start: b.start, end: b.end,
    price: b.price, status: b.status, synced: { pro: Boolean(b.gcal_pro_event), client: Boolean(b.gcal_client_event) },
  };
  if (full) Object.assign(out, {
    clientName: b.client_name, clientPhone: b.client_phone, clientEmail: b.client_email,
    notes: b.notes, placement: b.placement, size: b.size,
  });
  return out;
}

export function myBookings(user) {
  return db.prepare("SELECT * FROM bookings WHERE client_id = ? ORDER BY start DESC LIMIT 100").all(user.id).map((b) => toPublicBooking(b, true));
}

export async function cancelBooking(user, id) {
  const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
  if (!b || b.status === 'cancelled') throw new HttpError(404, 'Agendamento não encontrado');
  const allowed = b.client_id === user.id || user.role === 'admin' || (user.role === 'professional' && user.pro_id === b.pro_id);
  if (!allowed) throw new HttpError(403, 'Sem permissão para cancelar este agendamento');
  if (b.start < Date.now() && user.role === 'client') throw new HttpError(400, 'Não é possível cancelar um atendimento que já começou');

  tx(() => {
    db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(id);
    db.prepare('DELETE FROM slot_units WHERE ref = ?').run(id);
  });
  broadcast({ type: 'slots', proId: b.pro_id });
  broadcast({ type: 'bookings', proId: b.pro_id });

  const owner = proUser(b.pro_id);
  const client = b.client_id && db.prepare('SELECT * FROM users WHERE id = ?').get(b.client_id);
  await Promise.allSettled([
    b.gcal_pro_event && isLinked(owner) && deleteEvent(owner, b.gcal_pro_event),
    b.gcal_client_event && isLinked(client) && deleteEvent(client, b.gcal_client_event),
  ].filter(Boolean));
  return { ok: true };
}
