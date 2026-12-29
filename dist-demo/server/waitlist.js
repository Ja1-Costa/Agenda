// Lista de espera: quando um horário é liberado, aponta os clientes compatíveis para a equipe.
// Nada é reservado automaticamente: o contato é individual e a reserva passa pela mesma trava.
import { audit } from './audit.js';
import { db, getPro, getService, uid } from './db.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { dayKey, minutesOfDay, toMin, unitsOf } from './time.js';

const clean = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** O horário [start, start+duração) cabe no período liberado e continua livre agora? */
function fits(proId, start, end) {
  const units = unitsOf(start, end);
  const marks = units.map(() => '?').join(',');
  return !db.prepare(`SELECT 1 FROM slot_units WHERE pro_id = ? AND unit IN (${marks}) AND (kind <> 'hold' OR expires_at > ?) LIMIT 1`).get(proId, ...units, Date.now());
}

export function onSlotFreed(estId, booking) {
  if (booking.start < Date.now()) return [];
  const pro = getPro(estId, booking.pro_id);
  if (!pro) return [];
  const date = dayKey(new Date(booking.start));
  const dow = new Date(booking.start).getDay();
  const startMin = minutesOfDay(new Date(booking.start));
  const entries = db.prepare(`SELECT w.* FROM waitlist w JOIN services s ON s.id = w.service_id
    WHERE w.establishment_id = ? AND w.status = 'active' AND s.category = ? AND (w.pro_id IS NULL OR w.pro_id = ?)
      AND w.date_from <= ? AND w.date_to >= ?`).all(estId, pro.category, pro.id, date, date);
  const created = [];
  for (const w of entries) {
    if (!JSON.parse(w.weekdays).includes(dow)) continue;
    const svc = getService(estId, w.service_id);
    if (!svc?.active) continue;
    const end = booking.start + svc.duration * 60000;
    if (end > booking.end + 0 && !fits(pro.id, booking.end, end)) continue; // serviço maior que o horário liberado
    if (startMin < toMin(w.time_from) || startMin + svc.duration > toMin(w.time_to)) continue;
    if (!fits(pro.id, booking.start, end)) continue;
    const dup = db.prepare("SELECT 1 FROM waitlist_offers WHERE waitlist_id = ? AND start = ? AND pro_id = ? AND status IN ('open','contacted')").get(w.id, booking.start, pro.id);
    if (dup) continue;
    const id = uid('wo_');
    db.prepare('INSERT INTO waitlist_offers (id, establishment_id, waitlist_id, pro_id, service_id, start, end, source_booking, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, estId, w.id, pro.id, svc.id, booking.start, end, booking.id, Date.now());
    created.push(id);
  }
  if (created.length) broadcast({ type: 'waitlist', count: created.length }, estId);
  return created;
}

export function listWaitlist(ctx) {
  requirePerm(ctx, 'crm.use');
  const entries = db.prepare(`SELECT w.*, c.name AS client_name, c.phone_e164, c.consent, c.do_not_contact, s.name AS service_name, p.name AS pro_name
    FROM waitlist w JOIN clients c ON c.id = w.client_id JOIN services s ON s.id = w.service_id LEFT JOIN professionals p ON p.id = w.pro_id
    WHERE w.establishment_id = ? AND w.status = 'active' ORDER BY w.created_at DESC`).all(ctx.est.id);
  // Ofertas abertas: horário ainda livre e no futuro
  const offers = db.prepare(`SELECT o.*, w.client_id, c.name AS client_name, c.phone_e164, c.consent, c.do_not_contact, s.name AS service_name, p.name AS pro_name
    FROM waitlist_offers o JOIN waitlist w ON w.id = o.waitlist_id JOIN clients c ON c.id = w.client_id JOIN services s ON s.id = o.service_id JOIN professionals p ON p.id = o.pro_id
    WHERE o.establishment_id = ? AND o.status IN ('open','contacted') AND o.start > ? ORDER BY o.start`).all(ctx.est.id, Date.now())
    .map((o) => ({ ...o, stillFree: fits(o.pro_id, o.start, o.end) }));
  db.prepare("UPDATE waitlist_offers SET status = 'expired' WHERE establishment_id = ? AND status IN ('open','contacted') AND start <= ?").run(ctx.est.id, Date.now());
  return {
    entries: entries.map((w) => ({ id: w.id, clientId: w.client_id, clientName: w.client_name, serviceId: w.service_id, serviceName: w.service_name, proId: w.pro_id, proName: w.pro_name,
      dateFrom: w.date_from, dateTo: w.date_to, weekdays: JSON.parse(w.weekdays), timeFrom: w.time_from, timeTo: w.time_to, notes: w.notes, source: w.source, createdAt: w.created_at })),
    offers: offers.map((o) => ({ id: o.id, waitlistId: o.waitlist_id, clientId: o.client_id, clientName: o.client_name, serviceId: o.service_id, serviceName: o.service_name,
      proId: o.pro_id, proName: o.pro_name, start: o.start, end: o.end, status: o.status, stillFree: o.stillFree,
      contactable: Boolean(o.phone_e164) && !o.do_not_contact && o.consent !== 'denied' })),
  };
}

function validEntry(ctx, body) {
  const svc = getService(ctx.est.id, body.serviceId);
  if (!svc) throw new HttpError(400, 'Serviço inválido');
  if (body.proId && !getPro(ctx.est.id, body.proId)) throw new HttpError(400, 'Profissional inválido');
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(body.dateFrom || '') || !re.test(body.dateTo || '') || body.dateTo < body.dateFrom) throw new HttpError(400, 'Período inválido');
  const tre = /^\d{2}:\d{2}$/;
  const tf = tre.test(body.timeFrom || '') ? body.timeFrom : '00:00', tt = tre.test(body.timeTo || '') ? body.timeTo : '23:59';
  const weekdays = Array.isArray(body.weekdays) && body.weekdays.length ? [...new Set(body.weekdays.map(Number).filter((d) => d >= 0 && d <= 6))] : [0, 1, 2, 3, 4, 5, 6];
  return { svc, tf, tt, weekdays };
}

export function addToWaitlist(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(body.clientId, ctx.est.id);
  if (!client) throw new HttpError(404, 'Cliente não encontrado');
  const { svc, tf, tt, weekdays } = validEntry(ctx, body);
  const id = uid('w_');
  db.prepare(`INSERT INTO waitlist (id, establishment_id, client_id, service_id, pro_id, date_from, date_to, weekdays, time_from, time_to, notes, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, ctx.est.id, client.id, svc.id, body.proId || null, body.dateFrom, body.dateTo, JSON.stringify(weekdays), tf, tt, clean(body.notes), ctx.user.id, Date.now());
  audit(ctx, 'waitlist.added', id, { clientId: client.id });
  return { id };
}

/** Consumidor entra na lista de espera pelo site (dia cheio). */
export function publicJoinWaitlist(estId, clientId, body) {
  const ctx = { est: { id: estId }, perms: new Set(['crm.use']) };
  const { svc, tf, tt, weekdays } = validEntry(ctx, body);
  const dup = db.prepare("SELECT 1 FROM waitlist WHERE client_id = ? AND service_id = ? AND date_from = ? AND status = 'active'").get(clientId, svc.id, body.dateFrom);
  if (dup) return { ok: true, duplicate: true };
  db.prepare(`INSERT INTO waitlist (id, establishment_id, client_id, service_id, pro_id, date_from, date_to, weekdays, time_from, time_to, source, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'site', ?)`).run(uid('w_'), estId, clientId, svc.id, body.proId || null, body.dateFrom, body.dateTo, JSON.stringify(weekdays), tf, tt, Date.now());
  broadcast({ type: 'waitlist' }, estId);
  return { ok: true };
}

export function removeFromWaitlist(ctx, id) {
  requirePerm(ctx, 'crm.use');
  const r = db.prepare("UPDATE waitlist SET status = 'cancelled' WHERE id = ? AND establishment_id = ?").run(id, ctx.est.id);
  if (!r.changes) throw new HttpError(404, 'Registro não encontrado');
  audit(ctx, 'waitlist.removed', id);
  return { ok: true };
}

export function dismissOffer(ctx, id) {
  requirePerm(ctx, 'crm.use');
  const r = db.prepare("UPDATE waitlist_offers SET status = 'dismissed' WHERE id = ? AND establishment_id = ?").run(id, ctx.est.id);
  if (!r.changes) throw new HttpError(404, 'Oportunidade não encontrada');
  return { ok: true };
}
