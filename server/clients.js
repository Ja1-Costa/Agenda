// Clientes do estabelecimento: cadastro sem duplicidade e ficha com a recorrência calculada.
import { audit } from './audit.js';
import { db, EST, getServices, getSettings, tx, uid } from './db.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { analyze, CLASSES } from './recurrence.js';
import { parse, v } from './validate.js';

const phoneRule = () => (x) => (x === null || x === '' ? { value: null } : typeof x === 'string' && x.length <= 30 && normalizePhone(x) ? { value: normalizePhone(x) } : { error: 'Telefone inválido. Use DDD + número, ex.: (11) 91234-5678' });
const FIELDS = {
  name: v.text(120, { min: 2, label: 'Nome' }), phone: phoneRule(), email: v.nullable(v.email()), consent: v.oneOf(['granted', 'unknown', 'denied']),
  doNotContact: v.bool(), notes: v.text(2000), source: v.oneOf(['telefone', 'presencial', 'painel']),
};
const byPhone = (e164) => e164 && db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND phone_e164 = ?').get(EST, e164);

/**
 * Cadastros que pertencem a esta conta do site: o vinculado e, se ainda não for de outra conta, aquele em que a pessoa
 * já foi ATENDIDA. Só ter digitado o telefone num agendamento não basta: senão qualquer um mudaria a preferência alheia.
 */
export const ownClients = (user) => db.prepare(`SELECT * FROM clients WHERE establishment_id = ? AND (user_id = ? OR (user_id IS NULL AND id IN (SELECT customer_id FROM bookings WHERE client_id = ? AND status = 'completed')))
  ORDER BY user_id IS NULL, updated_at DESC`).all(EST, user.id, user.id);

/**
 * Encontra pelo vínculo com a conta, pelo telefone normalizado ou pelo e-mail; cria se não existir.
 * O telefone digitado no site não é prova de identidade: ele associa o agendamento ao cadastro,
 * mas só um e-mail verificado liga a conta a um cadastro que já existia.
 */
export function findOrCreateClient({ userId = null, name, phone: e164 = null, email = null, source = 'site', consent = null }) {
  const now = Date.now();
  let c = userId && db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, userId);
  // Conta sem telefone (só mudou a preferência no Perfil): o histórico continua no cadastro que tem o telefone
  if (!c || !c.phone_e164) c = byPhone(e164) || c;
  if (!c && email) c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND email = ? AND (user_id IS NULL OR user_id = ?)').get(EST, email, userId || '');
  if (c) {
    const patch = {};
    if (userId && !c.user_id && email && c.email?.toLowerCase() === email.toLowerCase()) patch.user_id = userId;
    if (e164 && !c.phone_e164 && !byPhone(e164)) Object.assign(patch, { phone_e164: e164, phone_raw: formatPhone(e164) });
    if (email && !c.email && c.user_id === userId) patch.email = email;
    if (consent && c.consent === 'unknown') Object.assign(patch, { consent, consent_at: now });
    const keys = Object.keys(patch);
    if (keys.length) db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), now, c.id);
    return { ...c, ...patch };
  }
  const id = uid('c_');
  db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, user_id, consent, consent_at, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, EST, name, e164, formatPhone(e164) || null, email, userId, consent || 'unknown', consent ? now : null, source, now, now);
  return db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
}

/** Análise de todos os clientes de uma vez (uma leitura por tabela). */
export function clientIndex(now = Date.now()) {
  const rules = getSettings(EST).crm;
  const services = new Map(getServices(EST, true).map((s) => [s.id, s]));
  const by = new Map(db.prepare('SELECT * FROM clients WHERE establishment_id = ?').all(EST).map((c) => [c.id, { client: c, list: [] }]));
  for (const b of db.prepare('SELECT id, customer_id, pro_id, service_id, start, end, price, status FROM bookings WHERE establishment_id = ? AND customer_id IS NOT NULL ORDER BY start').all(EST)) by.get(b.customer_id)?.list.push(b);
  const lastContact = new Map(db.prepare("SELECT client_id, MAX(created_at) AS at FROM crm_interactions WHERE establishment_id = ? AND status NOT IN ('pending', 'whatsapp_opened') GROUP BY client_id").all(EST).map((r) => [r.client_id, r.at]));
  for (const row of by.values()) {
    const { list } = row;
    row.a = analyze(list.filter((b) => b.status === 'completed').map((b) => ({ start: b.start, serviceId: b.service_id, proId: b.pro_id, price: b.price })), services, rules, now);
    row.next = list.find((b) => b.status === 'confirmed' && b.start > now) || null;
    // Quem já tem horário marcado não está atrasado nem precisa de contato de retorno
    if (row.next && ['overdue', 'due_soon', 'inactive'].includes(row.a.cls)) row.a = { ...row.a, cls: row.a.visits > 1 ? 'recurring' : 'new', daysLate: 0 };
    row.cancellations = list.filter((b) => b.status === 'cancelled').length;
    row.noShows = list.filter((b) => b.status === 'no_show').length;
    row.lastContact = lastContact.get(row.client.id) || null;
  }
  return { rows: by, rules, services };
}

/** Por que (não) convidar este cliente a voltar agora. */
export function contactState(row, rules, { marketing = true, now = Date.now() } = {}) {
  const c = row.client;
  if (!c.phone_e164) return { ok: false, code: 'no_phone', why: 'Sem WhatsApp cadastrado' };
  if (c.do_not_contact || c.consent === 'denied') return { ok: false, code: 'blocked', why: 'Prefere não receber mensagens' };
  if (marketing && rules.requireConsent && c.consent !== 'granted') return { ok: false, code: 'no_consent', why: 'Falta registrar a autorização de contato' };
  const days = row.lastContact && Math.floor((now - row.lastContact) / 86400_000);
  if (marketing && row.lastContact && days < rules.contactCooldownDays) return { ok: true, warning: days ? `Contato feito há ${days} dia${days > 1 ? 's' : ''}` : 'Contato feito hoje' };
  return { ok: true };
}

export function summarize(row, rules, money = true) {
  const { client: c, a } = row;
  return {
    id: c.id, name: c.name, phone: formatPhone(c.phone_e164) || c.phone_raw || '', phoneE164: c.phone_e164, email: c.email, consent: c.consent, doNotContact: Boolean(c.do_not_contact),
    cls: a.cls, clsLabel: CLASSES[a.cls], visits: a.visits, firstVisit: a.firstVisit, lastVisit: a.lastVisit, daysSince: a.daysSince,
    interval: a.interval, intervalSource: a.intervalSource, nextExpected: a.nextExpected, daysLate: a.daysLate,
    habitualService: a.habitualService, habitualPro: a.habitualPro, lastService: a.lastService, cancellations: row.cancellations, noShows: row.noShows,
    next: row.next && { id: row.next.id, start: row.next.start, proId: row.next.pro_id, serviceId: row.next.service_id },
    lastContact: row.lastContact, contact: contactState(row, rules), ...(money ? { ticket: Math.round(a.ticket * 100) / 100, revenue: a.revenue } : {}),
  };
}

export function listClients(ctx, q) {
  requirePerm(ctx, 'clients.view');
  const { rows: index, rules } = clientIndex();
  const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const term = fold((q.get('q') || '').trim().slice(0, 80)), digits = term.replace(/\D/g, '');
  let rows = [...index.values()];
  const counts = Object.fromEntries(Object.keys(CLASSES).map((k) => [k, rows.filter((r) => r.a.cls === k).length]));
  if (term) rows = rows.filter((r) => fold(r.client.name).includes(term) || (r.client.email || '').toLowerCase().includes(term) || (digits.length >= 3 && (r.client.phone_e164 || '').includes(digits)));
  if (CLASSES[q.get('cls')]) rows = rows.filter((r) => r.a.cls === q.get('cls'));
  if (q.get('sort') === 'name') rows.sort((a, b) => a.client.name.localeCompare(b.client.name, 'pt-BR'));
  else rows.sort((a, b) => (b.a.lastVisit || b.client.created_at) - (a.a.lastVisit || a.client.created_at));
  const limit = Math.min(Math.max(Number(q.get('limit')) || 30, 1), 200), offset = Math.max(0, Number(q.get('offset')) || 0);
  return { total: rows.length, counts, classes: CLASSES, clients: rows.slice(offset, offset + limit).map((r) => summarize(r, rules, ctx.perms.has('finance.view'))) };
}

export function getClient(ctx, id) {
  requirePerm(ctx, 'clients.view');
  const { rows, rules } = clientIndex();
  const row = rows.get(id);
  if (!row) throw new HttpError(404, 'Cliente não encontrado');
  const money = ctx.perms.has('finance.view');
  return {
    ...summarize(row, rules, money), notes: row.client.notes, createdAt: row.client.created_at, minVisits: rules.minVisitsForHabit,
    history: db.prepare('SELECT * FROM bookings WHERE customer_id = ? AND establishment_id = ? ORDER BY start DESC LIMIT 100').all(id, EST)
      .map((b) => ({ id: b.id, start: b.start, status: b.status, serviceName: b.service_name, proId: b.pro_id, ...(money ? { price: b.price } : {}) })),
    contacts: db.prepare(`SELECT i.id, i.reason, i.status, i.result_note AS note, i.created_at AS createdAt, u.name AS by FROM crm_interactions i LEFT JOIN users u ON u.id = i.user_id
      WHERE i.client_id = ? AND i.establishment_id = ? AND i.status <> 'pending' ORDER BY i.created_at DESC LIMIT 50`).all(id, EST),
  };
}

const duplicate = (c) => new HttpError(409, `Já existe um cliente com este telefone: ${c.name}`, { code: 'duplicate', clientId: c.id, fields: { phone: 'Telefone já cadastrado' } });

export function createClient(ctx, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, FIELDS, { required: ['name'] });
  const same = byPhone(f.phone);
  if (same) throw duplicate(same);
  const id = uid('c_'), now = Date.now();
  db.prepare('INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, consent, consent_at, do_not_contact, notes, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, EST, f.name, f.phone || null, formatPhone(f.phone) || null, f.email || null, f.consent || 'unknown', f.consent && f.consent !== 'unknown' ? now : null, f.doNotContact ? 1 : 0, f.notes || '', f.source || 'painel', now, now);
  audit(ctx, 'client.created', id);
  return { id };
}

export function updateClient(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const f = parse(body, FIELDS);
  const c = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!c) throw new HttpError(404, 'Cliente não encontrado');
  const patch = {};
  if ('phone' in f) {
    const same = byPhone(f.phone);
    if (same && same.id !== id) throw duplicate(same);
    Object.assign(patch, { phone_e164: f.phone, phone_raw: formatPhone(f.phone) || null });
  }
  for (const k of ['name', 'email', 'notes']) if (k in f) patch[k] = f[k];
  if ('consent' in f && f.consent !== c.consent) Object.assign(patch, { consent: f.consent, consent_at: Date.now() });
  if ('doNotContact' in f) patch.do_not_contact = f.doNotContact ? 1 : 0;
  const keys = Object.keys(patch);
  if (keys.length) {
    db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), Date.now(), id);
    audit(ctx, 'client.updated', id, { fields: keys });
  }
  return { ok: true };
}

/** O consumidor decide, no Perfil, se aceita contato. */
export function setOwnConsent(user, body) {
  const { consent } = parse(body, { consent: v.oneOf(['granted', 'denied']) }, { required: ['consent'] });
  tx(() => {
    const own = ownClients(user);
    const targets = own.length ? own : [findOrCreateClient({ userId: user.id, name: user.name, email: user.demo ? null : user.email })];
    for (const c of targets) db.prepare('UPDATE clients SET consent = ?, consent_at = ?, do_not_contact = ?, updated_at = ? WHERE id = ?').run(consent, Date.now(), consent === 'denied' ? 1 : 0, Date.now(), c.id);
  });
  return { ok: true, consent };
}
