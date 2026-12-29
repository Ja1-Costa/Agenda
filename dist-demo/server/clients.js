// Central de clientes do estabelecimento (base do CRM).
import { audit } from './audit.js';
import { db, getServices, getSettings, tx, uid } from './db.js';
import { HttpError } from './http-error.js';
import { proScope, requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { analyze, CLASSES, potentialValue, priority } from './recurrence.js';

const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * Encontra o cliente por conta, telefone normalizado ou e-mail; cria se não existir.
 * Telefone normalizado é a chave de deduplicação (índice único no banco).
 */
export function findOrCreateClient(estId, { userId = null, name, phone, email = null, source = 'site', consent = null }) {
  const e164 = normalizePhone(phone);
  const now = Date.now();
  let c = userId && db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(estId, userId);
  if (!c && e164) {
    c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND phone_e164 = ?').get(estId, e164);
    // Não liga uma conta a um cadastro que já pertence a outra conta ou a outro e-mail
    if (c && userId && ((c.user_id && c.user_id !== userId) || (c.email && email && c.email.toLowerCase() !== email.toLowerCase()))) c = null;
  }
  if (!c && email) c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND email = ? COLLATE NOCASE AND (user_id IS NULL OR user_id = ?)').get(estId, email, userId || '');
  if (c) {
    const patch = {};
    if (userId && !c.user_id) patch.user_id = userId;
    if (e164 && !c.phone_e164 && !db.prepare('SELECT 1 FROM clients WHERE establishment_id = ? AND phone_e164 = ?').get(estId, e164)) { patch.phone_e164 = e164; patch.phone_raw = phone; }
    if (email && !c.email) patch.email = email;
    if (consent && c.consent === 'unknown') { patch.consent = consent; patch.consent_at = now; }
    const keys = Object.keys(patch);
    if (keys.length) db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), now, c.id);
    return { ...c, ...patch };
  }
  const id = uid('c_');
  const conflict = e164 && db.prepare('SELECT 1 FROM clients WHERE establishment_id = ? AND phone_e164 = ?').get(estId, e164);
  db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, user_id, consent, consent_at, source, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, estId, clean(name, 120) || 'Cliente', conflict ? null : e164, phone || null, email || null, userId, consent || 'unknown', consent ? now : null, source, now, now);
  return db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
}

/** Análise de todos os clientes do estabelecimento de uma vez (uma leitura por tabela). */
export function clientIndex(estId, { now = Date.now() } = {}) {
  const rules = getSettings(estId).crm;
  const services = new Map(getServices(estId, true).map((s) => [s.id, s]));
  const clients = db.prepare('SELECT * FROM clients WHERE establishment_id = ?').all(estId);
  const bookings = db.prepare('SELECT id, customer_id, pro_id, service_id, start, end, price, status, attribution_interaction FROM bookings WHERE establishment_id = ? AND customer_id IS NOT NULL ORDER BY start').all(estId);
  const lastContact = new Map(db.prepare(`SELECT client_id, MAX(created_at) AS at FROM crm_interactions WHERE establishment_id = ?
    AND status <> 'pending' GROUP BY client_id`).all(estId).map((r) => [r.client_id, r.at]));
  const openFollowup = new Map(db.prepare(`SELECT client_id, MIN(next_contact_at) AS at FROM crm_interactions WHERE establishment_id = ?
    AND next_contact_at IS NOT NULL AND status IN ('contacted','awaiting','interested','whatsapp_opened') GROUP BY client_id`).all(estId).map((r) => [r.client_id, r.at]));
  const by = new Map(clients.map((c) => [c.id, []]));
  for (const b of bookings) by.get(b.customer_id)?.push(b);

  const out = new Map();
  for (const c of clients) {
    const list = by.get(c.id) || [];
    const done = list.filter((b) => b.status === 'completed');
    const a = analyze(done.map((b) => ({ start: b.start, serviceId: b.service_id, proId: b.pro_id, price: b.price })), services, rules, now);
    const future = list.filter((b) => b.status === 'confirmed' && b.start > now);
    const potential = potentialValue(a, services);
    out.set(c.id, {
      client: c, analysis: a, potential,
      score: priority(a, potential),
      cancellations: list.filter((b) => b.status === 'cancelled').length,
      noShows: list.filter((b) => b.status === 'no_show').length,
      nextBooking: future[0] || null,
      pros: [...new Set(list.map((b) => b.pro_id))],
      services: [...new Set(list.map((b) => b.service_id))],
      lastContact: lastContact.get(c.id) || null,
      followupAt: openFollowup.get(c.id) || null,
    });
  }
  return { index: out, rules, services };
}

export function summarize(row) {
  const { client: c, analysis: a } = row;
  return {
    id: c.id, name: c.name, phone: formatPhone(c.phone_e164) || c.phone_raw || '', phoneE164: c.phone_e164, email: c.email,
    consent: c.consent, doNotContact: Boolean(c.do_not_contact), source: c.source, linkedAccount: Boolean(c.user_id),
    cls: a.cls, clsLabel: CLASSES[a.cls], visits: a.visits, firstVisit: a.firstVisit, lastVisit: a.lastVisit,
    ticket: Math.round(a.ticket * 100) / 100, revenue: a.revenue, interval: a.interval, intervalSource: a.intervalSource,
    nextExpected: a.nextExpected, daysLate: a.daysLate, daysSinceLast: a.daysSinceLast,
    preferredPro: a.preferredPro, habitualService: a.habitualService,
    cancellations: row.cancellations, noShows: row.noShows,
    nextBooking: row.nextBooking ? { id: row.nextBooking.id, start: row.nextBooking.start, proId: row.nextBooking.pro_id, serviceId: row.nextBooking.service_id } : null,
    potential: row.potential, score: row.score, lastContact: row.lastContact, followupAt: row.followupAt,
  };
}

function scoped(ctx, row) {
  const scope = proScope(ctx);
  return !scope || row.pros.includes(scope);
}

export function listClients(ctx, q) {
  requirePerm(ctx, 'clients.view');
  const { index } = clientIndex(ctx.est.id);
  const term = clean(q.get('q') || '', 80).toLowerCase();
  const digits = term.replace(/\D/g, '');
  let rows = [...index.values()].filter((r) => scoped(ctx, r));
  if (term) {
    rows = rows.filter((r) => r.client.name.toLowerCase().includes(term) || (r.client.email || '').toLowerCase().includes(term)
      || (digits.length >= 3 && (r.client.phone_e164 || '').includes(digits)));
  }
  const cls = q.get('cls');
  if (cls) rows = rows.filter((r) => r.analysis.cls === cls);
  const sort = q.get('sort') || 'recent';
  const sorters = {
    recent: (a, b) => (b.analysis.lastVisit || b.client.created_at) - (a.analysis.lastVisit || a.client.created_at),
    name: (a, b) => a.client.name.localeCompare(b.client.name, 'pt-BR'),
    revenue: (a, b) => b.analysis.revenue - a.analysis.revenue,
    visits: (a, b) => b.analysis.visits - a.analysis.visits,
  };
  rows.sort(sorters[sort] || sorters.recent);
  const total = rows.length;
  const limit = Math.min(Number(q.get('limit')) || 50, 200);
  const offset = Math.max(0, Number(q.get('offset')) || 0);
  return { total, clients: rows.slice(offset, offset + limit).map(summarize), classes: CLASSES };
}

export function getClient(ctx, id) {
  requirePerm(ctx, 'clients.view');
  const { index } = clientIndex(ctx.est.id);
  const row = index.get(id);
  if (!row || !scoped(ctx, row)) throw new HttpError(404, 'Cliente não encontrado');
  const scope = proScope(ctx);
  const history = db.prepare(`SELECT b.*, s.name AS service_name, p.name AS pro_name FROM bookings b JOIN services s ON s.id = b.service_id JOIN professionals p ON p.id = b.pro_id
    WHERE b.customer_id = ? AND b.establishment_id = ? ${scope ? 'AND b.pro_id = ?' : ''} ORDER BY b.start DESC LIMIT 200`)
    .all(...[id, ctx.est.id, ...(scope ? [scope] : [])])
    .map((b) => ({ id: b.id, start: b.start, end: b.end, status: b.status, channel: b.channel, serviceId: b.service_id, serviceName: b.service_name, proId: b.pro_id, proName: b.pro_name, price: b.price, attributed: Boolean(b.attribution_interaction) }));
  const interactions = ctx.perms.has('crm.use') ? db.prepare(`SELECT i.*, u.name AS user_name, t.name AS template_name FROM crm_interactions i LEFT JOIN users u ON u.id = i.user_id
    LEFT JOIN message_templates t ON t.id = i.template_id WHERE i.client_id = ? AND i.establishment_id = ? ORDER BY i.created_at DESC LIMIT 100`).all(id, ctx.est.id)
    .map(publicInteraction) : [];
  const waitlist = db.prepare("SELECT * FROM waitlist WHERE client_id = ? AND establishment_id = ? AND status = 'active'").all(id, ctx.est.id);
  return {
    ...summarize(row), preferences: row.client.preferences, notes: ctx.perms.has('clients.edit') || ctx.perms.has('crm.use') ? row.client.notes : '',
    createdAt: row.client.created_at, history, interactions, waitlist, gaps: row.analysis.gaps || [], tolerance: row.analysis.tolerance, inactiveAfter: row.analysis.inactiveAfter,
  };
}

export const publicInteraction = (i) => ({
  id: i.id, clientId: i.client_id, userName: i.user_name || null, reason: i.reason, templateName: i.template_name || null, message: i.message,
  status: i.status, nextContactAt: i.next_contact_at, resultNote: i.result_note, bookingId: i.booking_id, createdAt: i.created_at, updatedAt: i.updated_at, contactedAt: i.contacted_at,
});

export function createClient(ctx, body) {
  requirePerm(ctx, 'clients.edit');
  const name = clean(body.name, 120);
  if (name.length < 2) throw new HttpError(400, 'Informe o nome do cliente');
  const e164 = normalizePhone(body.phone);
  if (body.phone && !e164) throw new HttpError(400, 'Telefone inválido. Use DDD + número, ex.: (11) 91234-5678');
  if (e164) {
    const dup = db.prepare('SELECT id, name FROM clients WHERE establishment_id = ? AND phone_e164 = ?').get(ctx.est.id, e164);
    if (dup) throw new HttpError(409, `Já existe um cliente com este telefone: ${dup.name}`, { code: 'duplicate', clientId: dup.id });
  }
  const email = clean(body.email, 120).toLowerCase() || null;
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail inválido');
  const consent = ['granted', 'unknown', 'denied'].includes(body.consent) ? body.consent : 'unknown';
  const source = ['telefone', 'presencial', 'painel'].includes(body.source) ? body.source : 'painel';
  const id = uid('c_');
  const now = Date.now();
  db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, consent, consent_at, preferences, notes, source, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, ctx.est.id, name, e164, clean(body.phone, 30) || null, email, consent, consent === 'unknown' ? null : now, clean(body.preferences, 500), clean(body.notes, 2000), source, now, now);
  audit(ctx, 'client.created', id, { source });
  return { id };
}

export function updateClient(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const c = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!c) throw new HttpError(404, 'Cliente não encontrado');
  const patch = {};
  if (body.name !== undefined) { patch.name = clean(body.name, 120); if (patch.name.length < 2) throw new HttpError(400, 'Nome inválido'); }
  if (body.phone !== undefined) {
    const e164 = normalizePhone(body.phone);
    if (body.phone && !e164) throw new HttpError(400, 'Telefone inválido');
    if (e164 && db.prepare('SELECT 1 FROM clients WHERE establishment_id = ? AND phone_e164 = ? AND id <> ?').get(ctx.est.id, e164, id)) throw new HttpError(409, 'Outro cliente já usa este telefone', { code: 'duplicate' });
    patch.phone_e164 = e164; patch.phone_raw = clean(body.phone, 30) || null;
  }
  if (body.email !== undefined) {
    const email = clean(body.email, 120).toLowerCase() || null;
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail inválido');
    patch.email = email;
  }
  if (body.preferences !== undefined) patch.preferences = clean(body.preferences, 500);
  if (body.notes !== undefined) patch.notes = clean(body.notes, 2000);
  if (body.consent !== undefined) {
    if (!['granted', 'unknown', 'denied'].includes(body.consent)) throw new HttpError(400, 'Consentimento inválido');
    patch.consent = body.consent; patch.consent_at = Date.now();
  }
  if (body.doNotContact !== undefined) patch.do_not_contact = body.doNotContact ? 1 : 0;
  const keys = Object.keys(patch);
  if (!keys.length) return { ok: true };
  db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), Date.now(), id);
  const sensitive = keys.filter((k) => ['consent', 'do_not_contact', 'phone_e164'].includes(k));
  audit(ctx, 'client.updated', id, { fields: keys, ...(sensitive.length ? { consent: patch.consent, doNotContact: patch.do_not_contact } : {}) });
  return { ok: true };
}

/** Consumidor ajusta a própria preferência de contato pelo site. */
export function setOwnConsent(estId, user, consent) {
  if (!['granted', 'denied'].includes(consent)) throw new HttpError(400, 'Opção inválida');
  const c = findOrCreateClient(estId, { userId: user.id, name: user.name, email: user.email });
  tx(() => db.prepare('UPDATE clients SET consent = ?, consent_at = ?, do_not_contact = ?, updated_at = ? WHERE id = ?')
    .run(consent, Date.now(), consent === 'denied' ? 1 : 0, Date.now(), c.id));
  audit({ user, kind: 'site', establishmentId: estId }, 'client.consent_self', c.id, { consent });
  return { ok: true };
}
