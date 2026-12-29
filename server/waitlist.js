// Lista de espera: quando um horário é liberado, aponta os clientes compatíveis para a equipe.
// Nada é reservado automaticamente: o contato é individual e a reserva passa pela mesma trava.
import { audit } from './audit.js';
import { findOrCreateClient } from './clients.js';
import { db, EST, getPro, getService, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { normalizePhone } from './phone.js';
import { dayKey, minutesOfDay, toMin, unitsOf } from './time.js';
import { parse, v } from './validate.js';

function isFree(proId, start, end) {
  const units = unitsOf(start, end);
  return !db.prepare(`SELECT 1 FROM slot_units WHERE pro_id = ? AND unit IN (${units.map(() => '?').join(',')}) AND (kind <> 'hold' OR expires_at > ?) LIMIT 1`).get(proId, ...units, Date.now());
}

/** Dentro do expediente, fora de intervalo e ausência, e ainda livre. */
function works(pro, start, end) {
  const at = new Date(start), date = dayKey(at), from = minutesOfDay(at), to = from + (end - start) / 60000, h = pro.hours[at.getDay()];
  if (!h || from < toMin(h[0]) || to > toMin(h[1]) || pro.breaks.some(([a, b]) => from < toMin(b) && to > toMin(a))) return false;
  if (db.prepare('SELECT 1 FROM time_off WHERE pro_id = ? AND date_from <= ? AND date_to >= ?').get(pro.id, date, date)) return false;
  return isFree(pro.id, start, end);
}

/** Chamado depois de cancelar ou remarcar. Devolve as oportunidades criadas. */
export function onSlotFreed(booking) {
  if (booking.start < Date.now()) return [];
  const pro = getPro(EST, booking.pro_id);
  if (!pro?.active) return [];
  const at = new Date(booking.start), date = dayKey(at), startMin = minutesOfDay(at);
  const created = [];
  for (const w of db.prepare("SELECT * FROM waitlist WHERE establishment_id = ? AND status = 'active' AND (pro_id IS NULL OR pro_id = ?) AND date_from <= ? AND date_to >= ?").all(EST, pro.id, date, date)) {
    const svc = getService(EST, w.service_id);
    if (!svc?.active || !pro.services.includes(svc.id) || !JSON.parse(w.weekdays).includes(at.getDay())) continue;
    const end = booking.start + svc.duration * 60000;
    if (startMin < toMin(w.time_from) || startMin > toMin(w.time_to) || !works(pro, booking.start, end)) continue;
    if (db.prepare("SELECT 1 FROM waitlist_offers WHERE waitlist_id = ? AND start = ? AND pro_id = ? AND status IN ('open','contacted')").get(w.id, booking.start, pro.id)) continue;
    const id = uid('wo_');
    db.prepare('INSERT INTO waitlist_offers (id, establishment_id, waitlist_id, pro_id, service_id, start, end, source_booking, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(id, EST, w.id, pro.id, svc.id, booking.start, end, booking.id, Date.now());
    created.push(id);
  }
  if (created.length) broadcast({ type: 'waitlist' });
  return created;
}

export function listWaitlist(ctx) {
  requirePerm(ctx, 'crm.use');
  const base = 'c.name AS clientName, c.phone_e164 IS NOT NULL AND c.do_not_contact = 0 AND c.consent <> \'denied\' AS contactable, s.name AS serviceName, p.name AS proName';
  const entries = db.prepare(`SELECT w.id, w.client_id AS clientId, w.service_id AS serviceId, w.pro_id AS proId, w.date_from AS dateFrom, w.date_to AS dateTo, w.time_from AS timeFrom, w.time_to AS timeTo, ${base}
    FROM waitlist w JOIN clients c ON c.id = w.client_id JOIN services s ON s.id = w.service_id LEFT JOIN professionals p ON p.id = w.pro_id
    WHERE w.establishment_id = ? AND w.status = 'active' AND w.date_to >= ? ORDER BY w.created_at`).all(EST, dayKey(new Date()));
  const offers = db.prepare(`SELECT o.id, o.status, o.start, o.end, o.pro_id AS proId, o.service_id AS serviceId, w.client_id AS clientId, ${base}
    FROM waitlist_offers o JOIN waitlist w ON w.id = o.waitlist_id JOIN clients c ON c.id = w.client_id JOIN services s ON s.id = o.service_id JOIN professionals p ON p.id = o.pro_id
    WHERE o.establishment_id = ? AND o.status IN ('open','contacted') AND w.status = 'active' AND o.start > ? ORDER BY o.start`).all(EST, Date.now()).filter((o) => { const pro = getPro(EST, o.proId); return pro?.active && works(pro, o.start, o.end); });
  const flag = (x) => ({ ...x, contactable: Boolean(x.contactable) });
  return { entries: entries.map(flag), offers: offers.map(flag) };
}

const FIELDS = { serviceId: v.id(), proId: v.nullable(v.id()), dateFrom: v.date(), dateTo: v.date(), timeFrom: v.time(), timeTo: v.time() };
function insert(clientId, f, source, by) {
  if (!getService(EST, f.serviceId)?.active) throw new HttpError(409, 'Este serviço não está mais disponível.', { code: 'unavailable' });
  if (f.proId && !getPro(EST, f.proId)?.active) throw new HttpError(409, 'Este profissional não está mais atendendo.', { code: 'unavailable' });
  if (f.dateTo < f.dateFrom || f.dateTo < dayKey(new Date())) throw new HttpError(400, 'Período inválido', { fields: { dateTo: 'Confira as datas' } });
  const id = uid('w_');
  if (db.prepare("SELECT 1 FROM waitlist WHERE client_id = ? AND service_id = ? AND date_from = ? AND date_to = ? AND status = 'active'").get(clientId, f.serviceId, f.dateFrom, f.dateTo)) return { ok: true, repeated: true };
  db.prepare('INSERT INTO waitlist (id, establishment_id, client_id, service_id, pro_id, date_from, date_to, time_from, time_to, source, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, EST, clientId, f.serviceId, f.proId || null, f.dateFrom, f.dateTo, f.timeFrom || '00:00', f.timeTo || '23:59', source, by, Date.now());
  broadcast({ type: 'waitlist' });
  return { ok: true, id };
}

export function addToWaitlist(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { ...FIELDS, clientId: v.id() }, { required: ['clientId', 'serviceId', 'dateFrom', 'dateTo'] });
  if (!db.prepare('SELECT 1 FROM clients WHERE id = ? AND establishment_id = ?').get(f.clientId, EST)) throw new HttpError(404, 'Cliente não encontrado');
  return insert(f.clientId, f, 'painel', ctx.user.id);
}

/** Consumidor entra na lista pelo site quando o dia está cheio. */
export function publicJoin(user, body) {
  const f = parse(body, { ...FIELDS, phone: v.text(30) }, { required: ['serviceId', 'dateFrom', 'dateTo', 'phone'] });
  const e164 = normalizePhone(f.phone);
  if (!e164) throw new HttpError(400, 'Informe um WhatsApp válido, com DDD', { fields: { phone: 'WhatsApp inválido' } });
  return tx(() => insert(findOrCreateClient({ userId: user.id, name: user.name, phone: e164, email: user.demo ? null : user.email }).id, f, 'site', user.id));
}

export function removeFromWaitlist(ctx, id) {
  requirePerm(ctx, 'crm.use');
  if (!db.prepare("UPDATE waitlist SET status = 'cancelled' WHERE id = ? AND establishment_id = ?").run(id, EST).changes) throw new HttpError(404, 'Registro não encontrado');
  audit(ctx, 'waitlist.removed', id);
  return { ok: true };
}
