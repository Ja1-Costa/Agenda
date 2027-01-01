// Clientes do estabelecimento: cadastro sem duplicidade e ficha com a recorrência calculada.
import { audit } from './audit.js';
import { mailOf } from './auth.js';
import { db, EST, getServices, getSettings, tx, uid } from './db.js';
import { HttpError } from './http-error.js';
import { contactHistory, contactState, forgetRefusal, hasRefused, rememberRefusal } from './contact-rules.js';
import { requirePerm } from './permissions.js';
import { formatPhone, normalizePhone } from './phone.js';
import { analyze, CLASSES } from './recurrence.js';
import { parse, v } from './validate.js';

const phoneRule = () => (x) => (x === null || x === '' ? { value: null } : typeof x === 'string' && x.length <= 30 && normalizePhone(x) ? { value: normalizePhone(x) } : { error: 'Telefone inválido. Use DDD + número, ex.: (11) 91234-5678' });
const FIELDS = {
  name: v.text(120, { min: 2, label: 'Nome' }), phone: phoneRule(), email: v.nullable(v.email()), consent: v.oneOf(['granted', 'unknown', 'denied']),
  doNotContact: v.bool(), notes: v.text(2000), source: v.oneOf(['telefone', 'presencial', 'painel']),
};
const fold = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim();
/** "Maria" e "Maria Silva" são a mesma pessoa para quem atende o telefone; "Maria" e "Pedro", não. */
const sameName = (a, b) => { const [x, y] = [a, b].map((n) => fold(n).split(' ')).sort((p, q) => p.length - q.length); return x[0] === y[0] && x.every((w) => y.includes(w)); };
/** Pode haver mais de um: família que divide o número, conta do aplicativo e cadastro da recepção. */
const withPhone = (e164) => (e164 ? db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND phone_e164 = ? ORDER BY created_at, rowid').all(EST, e164) : []);

/** O cadastro desta conta do aplicativo. Só o vínculo com a conta conta: telefone igual não dá acesso a nada. */
export const ownClient = (user) => db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, user.id);

/** O cadastro a que este acesso foi juntado, sem ser o dono dele. */
const linkedClient = (userId) => db.prepare('SELECT c.* FROM users u JOIN clients c ON c.id = u.linked_client WHERE u.id = ? AND c.establishment_id = ?').get(userId, EST);
/** O que o aplicativo mostra sobre mensagens. De um cadastro que não é dele, nunca revela uma recusa. */
export const consentOf = (user) => ownClient(user)?.consent || (linkedClient(user.id)?.consent === 'granted' ? 'granted' : 'unknown');
const isGuest = (userId) => Boolean(userId && db.prepare('SELECT 1 FROM users WHERE id = ? AND guest = 1').get(userId));
/** Há mais alguém neste cadastro além deste acesso? */
export const sharedWith = (client, userId) => Boolean(db.prepare('SELECT 1 FROM bookings WHERE customer_id = ? AND (client_id IS NULL OR client_id <> ?) LIMIT 1').get(client.id, userId) || db.prepare('SELECT 1 FROM users WHERE linked_client = ? AND id <> ? LIMIT 1').get(client.id, userId));

/**
 * Pelo APLICATIVO (userId): o cadastro ligado à conta ou, na primeira vez, um cadastro sem conta com o mesmo e-mail
 * VERIFICADO pelo Google. Depois, joinRepeated() junta, só para a equipe, o que tem o mesmo contato e nome compatível. Para a
 * pessoa nada muda: ela continua vendo apenas o que marcou neste acesso.
 * Pela EQUIPE (sem userId): mesmo telefone e mesmo nome reaproveita; nome diferente pede uma decisão. Cadastro ligado a uma
 * conta nunca é escolhido sozinho: o telefone dele foi digitado pela própria pessoa, e o agendamento apareceria para ela.
 */
export function findOrCreateClient({ userId = null, name, phone: e164 = null, email = null, source = 'site', consent = null, createNew = false, dropPhone = null }) {
  const now = Date.now();
  let c = null;
  if (userId) {
    c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, userId)
      // Só e-mail conferido pelo Google liga a conta a um cadastro da equipe; o digitado em uma conta com senha não prova nada
      || (email && db.prepare('SELECT google_sub FROM users WHERE id = ? AND linked_client IS NULL').get(userId)?.google_sub && db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id IS NULL AND lower(email) = ? ORDER BY created_at LIMIT 1').get(EST, email.toLowerCase()));
    // Trocou de número em um cadastro que tem visitas de outros acessos: começa um novo, em vez de mudar o contato dos outros
    if (c?.user_id === userId && isGuest(userId) && ((e164 && e164 !== c.phone_e164) || dropPhone) && sharedWith(c, userId)) { db.prepare('UPDATE clients SET user_id = NULL WHERE id = ?').run(c.id); c = null; }
    if (!c) { const l = linkedClient(userId); if (l && (!e164 || e164 === l.phone_e164)) { if (consent && l.consent === 'unknown') db.prepare('UPDATE clients SET consent = ?, consent_at = ? WHERE id = ?').run(consent, now, l.id); return { ...l, consent: l.consent === 'unknown' && consent ? consent : l.consent }; } }
  } else if (!createNew) {
    const same = withPhone(e164), ours = same.filter((x) => !x.user_id), near = ours.filter((x) => sameName(x.name, name));
    c = near.length === 1 ? near[0] : ours.find((x) => fold(x.name) === fold(name));
    if (!c && same.length) throw new HttpError(409, `Este WhatsApp já é de ${same.map((x) => x.name).join(' e ')}.`, { code: 'phone_exists', clients: same.map((x) => ({ id: x.id, name: x.name, hasAccount: Boolean(x.user_id) })) });
  }
  if (c) {
    const patch = {};
    if (userId && !c.user_id) patch.user_id = userId;
    if (userId && e164 && e164 !== c.phone_e164) Object.assign(patch, { phone_e164: e164, phone_raw: formatPhone(e164) }); // a própria pessoa corrigiu o número
    if (userId && dropPhone && !e164 && c.user_id === userId && c.phone_e164 === dropPhone) Object.assign(patch, { phone_e164: null, phone_raw: null }); // ou apagou o que ela mesma tinha informado
    if (userId && email && !c.email) patch.email = email;
    if (consent && c.consent === 'unknown') Object.assign(patch, { consent, consent_at: now });
    const keys = Object.keys(patch);
    if (keys.length) db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), now, c.id);
    return userId ? joinRepeated(c.id) : { ...c, ...patch };
  }
  // Número que já recusou contato: o cadastro novo da equipe nasce com a recusa, e só muda se alguém registrar que a pessoa mudou de ideia
  const refused = !userId && hasRefused(e164);
  if (refused) consent = 'denied';
  const id = uid('c_');
  db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, user_id, consent, consent_at, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, EST, name, e164, formatPhone(e164) || null, email, userId, consent || 'unknown', consent ? now : null, source, now, now);
  if (refused) db.prepare('UPDATE clients SET do_not_contact = 1 WHERE id = ?').run(id);
  if (createNew) setApart(id, e164); // a equipe disse que é outra pessoa com o mesmo número
  return userId ? joinRepeated(id) : byId(id);
}
const byId = (id) => db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
const setApart = (id, e164, actor = null) => { for (const x of withPhone(e164)) if (x.id !== id && sameName(x.name, byId(id).name)) { const [a, b] = [id, x.id].sort(); db.prepare('INSERT OR IGNORE INTO client_distinct (a, b, created_by, created_at) VALUES (?,?,?,?)').run(a, b, actor, Date.now()); } };

/**
 * Junta sozinho os cadastros com o mesmo contato e nome compatível ("João" e "João Silva"). Nome diferente, mais de uma
 * possibilidade, duas contas de verdade ou "são pessoas diferentes" já respondido: não junta, e fica para a equipe decidir.
 */
export function joinRepeated(id) {
  const c = byId(id), found = new Map(), add = (list) => { for (const x of list) if (x.id !== id) found.set(x.id, x); };
  add(withPhone(c.phone_e164));
  if (c.email) add(db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND email = ?').all(EST, c.email).filter((x) => !x.phone_e164 || !c.phone_e164));
  const alike = (x, y) => x.id === y.id || (sameName(x.name, y.name) && !db.prepare('SELECT 1 FROM client_distinct WHERE a = ? AND b = ?').get(...[x.id, y.id].sort()));
  const near = [...found.values()].filter((x) => alike(x, c));
  if (!near.length || near.some((x) => near.some((y) => !alike(x, y)))) return c; // todos precisam combinar entre si
  // Fica o cadastro da recepção; sem ele, o de uma conta; por fim, o visitante mais antigo
  const rank = (x) => (!x.user_id ? 0 : isGuest(x.user_id) ? 2 : 1);
  const [keep, ...rest] = [c, ...near].sort((a, b) => rank(a) - rank(b) || a.created_at - b.created_at || (a.id < b.id ? -1 : 1));
  for (const gone of rest) {
    const now = byId(keep.id);
    if (now.user_id && gone.user_id && !isGuest(now.user_id) && !isGuest(gone.user_id)) continue;
    mergeInto(now, gone, true);
    audit(null, 'client.joined', keep.id, { from: gone.id });
  }
  return byId(id) || byId(keep.id);
}
/** Uma vez, ao atualizar: junta o que a entrada sem senha tinha separado. */
export function joinOnce() {
  if (db.prepare("SELECT 1 FROM instance WHERE key = 'joined_repeated'").get()) return;
  tx(() => {
    for (const col of ['phone_e164', 'email']) for (const g of db.prepare(`SELECT ${col} AS v FROM clients WHERE establishment_id = ? AND ${col} <> '' GROUP BY ${col} HAVING COUNT(*) > 1`).all(EST)) {
      for (const x of db.prepare(`SELECT id FROM clients WHERE establishment_id = ? AND ${col} = ?`).all(EST, g.v)) if (byId(x.id)) joinRepeated(x.id);
    }
    db.prepare("INSERT INTO instance (key, value) VALUES ('joined_repeated', '1')").run();
  });
}

/* ───────────── Cadastros possivelmente repetidos ───────────── */
/** Pares com o mesmo telefone ou e-mail que ninguém marcou como "pessoas diferentes". */
const pairs = (id = null) => {
  // Uma busca por índice para cada contato; um OR aqui compararia todos com todos
  const by = (col, extra) => `SELECT a.id AS a, b.id AS b, a.created_at AS at FROM clients a JOIN clients b ON b.establishment_id = a.establishment_id AND b.${col} = a.${col} AND b.${col} IS NOT NULL AND ${id ? 'b.id <> a.id' : 'a.id < b.id'}
    WHERE a.establishment_id = ?${id ? ' AND a.id = ?' : ''} AND a.${col} IS NOT NULL${extra}`;
  const args = [EST, ...(id ? [id] : [])];
  return db.prepare(`SELECT * FROM (${by('phone_e164', '')} UNION ${by('email', " AND a.email <> ''")}) p
    WHERE NOT EXISTS (SELECT 1 FROM client_distinct d WHERE d.a = min(p.a, p.b) AND d.b = max(p.a, p.b)) ORDER BY at LIMIT 200`).all(...args, ...args);
};
const brief = (id) => {
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(id);
  return { id, name: c.name, phone: formatPhone(c.phone_e164) || c.phone_raw || '', email: c.email, hasAccount: Boolean(c.user_id), bookings: db.prepare('SELECT COUNT(*) AS n FROM bookings WHERE customer_id = ?').get(id).n };
};
export function listDuplicates(ctx) {
  requirePerm(ctx, 'clients.merge');
  return { pairs: pairs().map((p) => ({ clients: [brief(p.a), brief(p.b)] })) };
}
const both = (id, other) => {
  const get = (x) => db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(x, EST), a = get(id), b = get(other);
  if (!a || !b || a.id === b.id) throw new HttpError(404, 'Cliente não encontrado');
  return [a, b];
};
/**
 * Passa tudo de `gone` para `keep`, dentro da transação de quem chama. `auto`: ninguém conferiu, então quem só digitou o contato
 * fica ligado ao cadastro, sem virar dono dele.
 */
function mergeInto(keep, gone, auto = false) {
  for (const [table, col] of [['bookings', 'customer_id'], ['crm_interactions', 'client_id'], ['tracking_links', 'client_id'], ['waitlist', 'client_id']]) db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`).run(keep.id, gone.id);
  const no = [keep, gone].some((c) => c.do_not_contact), denied = [keep, gone].some((c) => c.consent === 'denied');
  const consent = denied ? 'denied' : keep.consent !== 'unknown' ? keep.consent : gone.consent;
  const takes = !auto && gone.user_id && (!keep.user_id || (isGuest(keep.user_id) && !isGuest(gone.user_id))), owner = takes ? gone.user_id : keep.user_id;
  // Contato digitado por quem ninguém conferiu não entra no cadastro da recepção nem no de uma conta: as mensagens iriam para essa pessoa
  const contact = !auto || !gone.user_id || isGuest(keep.user_id), mail = contact ? gone.email : null, tel = contact ? gone : {};
  db.prepare('DELETE FROM client_distinct WHERE a = ? OR b = ?').run(gone.id, gone.id);
  if ((gone.do_not_contact || gone.consent === 'denied') && gone.phone_e164) rememberRefusal(gone.phone_e164);
  db.prepare('DELETE FROM clients WHERE id = ?').run(gone.id);
  db.prepare('UPDATE clients SET name = ?, user_id = ?, email = ?, phone_e164 = ?, phone_raw = ?, consent = ?, consent_at = ?, do_not_contact = ?, booking_blocked = ?, notes = ?, created_at = ?, updated_at = ? WHERE id = ?')
    .run(auto && gone.name.length > keep.name.length && !(keep.user_id && !isGuest(keep.user_id)) ? gone.name : keep.name, owner, keep.email || mail, keep.phone_e164 || tel.phone_e164 || null, keep.phone_raw || tel.phone_raw || null, consent, keep.consent === consent ? keep.consent_at : gone.consent_at, no || denied ? 1 : 0, keep.booking_blocked || gone.booking_blocked ? 1 : 0,
      [keep.notes, gone.notes].filter(Boolean).join('\n'), Math.min(keep.created_at, gone.created_at), Date.now(), keep.id);
  db.prepare('UPDATE users SET linked_client = ? WHERE linked_client = ?').run(keep.id, gone.id);
  for (const u of [keep.user_id, gone.user_id]) if (u && u !== owner) db.prepare('UPDATE users SET linked_client = ? WHERE id = ?').run(keep.id, u);
}
/** Junta `otherId` em `id`. Nada do histórico se perde, e a preferência de contato mais restritiva prevalece. */
export function mergeClients(ctx, id, body) {
  requirePerm(ctx, 'clients.merge');
  const { otherId } = parse(body, { otherId: v.id() }, { required: ['otherId'] });
  tx(() => {
    const [keep, gone] = both(id, otherId);
    if (keep.user_id && gone.user_id && !isGuest(keep.user_id) && !isGuest(gone.user_id)) throw new HttpError(409, 'Os dois cadastros têm conta própria no aplicativo: são pessoas ou contas diferentes e não podem ser juntados.', { code: 'two_accounts' });
    mergeInto(keep, gone);
    audit(ctx, 'client.merged', keep.id, { from: gone.id, name: gone.name });
  });
  return { ok: true, id };
}
export function markDistinct(ctx, id, body) {
  requirePerm(ctx, 'clients.merge');
  const { otherId } = parse(body, { otherId: v.id() }, { required: ['otherId'] });
  const [a, b] = both(id, otherId).map((c) => c.id).sort();
  db.prepare('INSERT OR IGNORE INTO client_distinct (a, b, created_by, created_at) VALUES (?,?,?,?)').run(a, b, ctx.user.id, Date.now());
  audit(ctx, 'client.distinct', id, { other: otherId });
  return { ok: true };
}

/** Análise de todos os clientes de uma vez (uma leitura por tabela). */
export function clientIndex(now = Date.now()) {
  const rules = getSettings(EST).crm;
  const services = new Map(getServices(EST, true).map((s) => [s.id, s]));
  const by = new Map(db.prepare('SELECT * FROM clients WHERE establishment_id = ?').all(EST).map((c) => [c.id, { client: c, list: [] }]));
  for (const b of db.prepare('SELECT id, customer_id, pro_id, service_id, start, end, price, status FROM bookings WHERE establishment_id = ? AND customer_id IS NOT NULL ORDER BY start').all(EST)) by.get(b.customer_id)?.list.push(b);
  const history = contactHistory();
  for (const row of by.values()) {
    const { list } = row, ahead = list.filter((b) => b.status === 'confirmed' && b.start > now); // o que já está marcado, por serviço
    row.a = analyze(list.filter((b) => b.status === 'completed').map((b) => ({ start: b.start, serviceId: b.service_id, proId: b.pro_id, price: b.price })), services, rules, now, new Set(ahead.map((b) => b.service_id)));
    row.next = ahead[0] || null;
    row.cancellations = list.filter((b) => b.status === 'cancelled').length;
    row.noShows = list.filter((b) => b.status === 'no_show').length;
    row.lastContact = Math.max(history.last.get(row.client.id)?.at || 0, history.last.get(row.client.phone_e164)?.at || 0) || null;
  }
  return { rows: by, rules, services, history };
}

/** `service`: mostra a situação deste serviço no lugar da que mais pede atenção (lista do CRM filtrada). */
export function summarize(row, { rules, history, userId = null }, money = true, service = null) {
  const { client: c } = row, only = service && row.a.services.find((x) => x.serviceId === service);
  const a = only ? { ...row.a, ...only, daysSince: row.a.daysSince, visits: row.a.visits, lastVisit: row.a.lastVisit, services: row.a.services, service } : row.a, focus = a.services.find((x) => x.serviceId === a.service);
  return {
    id: c.id, name: c.name, phone: formatPhone(c.phone_e164) || c.phone_raw || '', phoneE164: c.phone_e164, email: c.email, consent: c.consent, doNotContact: Boolean(c.do_not_contact),
    cls: a.cls, clsLabel: CLASSES[a.cls], visits: a.visits, firstVisit: a.firstVisit, lastVisit: a.lastVisit, daysSince: a.daysSince,
    interval: a.interval, intervalSource: a.intervalSource, nextExpected: a.nextExpected, daysLate: a.daysLate,
    returnService: a.service, returnPro: focus?.proId ?? a.habitualPro, returnSince: focus?.daysSince ?? a.daysSince,
    returns: a.services.map((x) => ({ serviceId: x.serviceId, cls: x.cls, booked: x.booked, visits: x.visits, lastVisit: x.lastVisit, daysSince: x.daysSince, interval: x.interval, intervalSource: x.intervalSource, nextExpected: x.nextExpected, daysLate: x.daysLate })),
    habitualService: a.habitualService, habitualPro: a.habitualPro, lastService: a.lastService, cancellations: row.cancellations, noShows: row.noShows,
    next: row.next && { id: row.next.id, start: row.next.start, proId: row.next.pro_id, serviceId: row.next.service_id },
    lastContact: row.lastContact, contact: contactState(c, history, rules, { userId }), ...(money ? { ticket: Math.round(a.ticket * 100) / 100, revenue: a.revenue } : {}),
  };
}

export function listClients(ctx, q) {
  requirePerm(ctx, 'clients.view');
  const index0 = clientIndex(), { rows: index } = index0, view = { ...index0, userId: ctx.user.id };
  const term = fold((q.get('q') || '').trim().slice(0, 80)), digits = term.replace(/\D/g, '');
  let rows = [...index.values()];
  const counts = Object.fromEntries(Object.keys(CLASSES).map((k) => [k, rows.filter((r) => r.a.cls === k).length]));
  if (term) rows = rows.filter((r) => fold(r.client.name).includes(term) || (r.client.email || '').toLowerCase().includes(term) || (digits.length >= 3 && (r.client.phone_e164 || '').includes(digits)));
  if (CLASSES[q.get('cls')]) rows = rows.filter((r) => r.a.cls === q.get('cls'));
  if (q.get('sort') === 'name') rows.sort((a, b) => a.client.name.localeCompare(b.client.name, 'pt-BR'));
  else rows.sort((a, b) => (b.a.lastVisit || b.client.created_at) - (a.a.lastVisit || a.client.created_at));
  const limit = Math.min(Math.max(Number(q.get('limit')) || 30, 1), 200), offset = Math.max(0, Number(q.get('offset')) || 0);
  return { total: rows.length, counts, classes: CLASSES, duplicates: ctx.perms.has('clients.merge') ? pairs().length : 0, clients: rows.slice(offset, offset + limit).map((r) => summarize(r, view, ctx.perms.has('finance.view'))) };
}

export function getClient(ctx, id) {
  requirePerm(ctx, 'clients.view');
  const index = clientIndex(), { rows, rules } = index;
  const row = rows.get(id);
  if (!row) throw new HttpError(404, 'Cliente não encontrado');
  const money = ctx.perms.has('finance.view');
  return {
    ...summarize(row, { ...index, userId: ctx.user.id }, money), bookingBlocked: Boolean(row.client.booking_blocked), account: accountOf(row.client), notes: row.client.notes, createdAt: row.client.created_at, minVisits: rules.minVisitsForHabit, duplicates: pairs(id).map((p) => brief(p.a === id ? p.b : p.a)),
    history: db.prepare('SELECT * FROM bookings WHERE customer_id = ? AND establishment_id = ? ORDER BY start DESC LIMIT 100').all(id, EST)
      .map((b) => ({ id: b.id, start: b.start, status: b.status, serviceName: b.service_name, proId: b.pro_id, ...(money ? { price: b.price } : {}) })),
    contacts: db.prepare(`SELECT i.id, i.reason, i.status, i.result_note AS note, i.created_at AS createdAt, u.name AS by FROM crm_interactions i LEFT JOIN users u ON u.id = i.user_id
      WHERE i.client_id = ? AND i.establishment_id = ? AND i.status <> 'pending' ORDER BY i.created_at DESC LIMIT 50`).all(id, EST),
  };
}

const duplicate = (c) => new HttpError(409, `Já existe um cliente com este telefone: ${c.name}`, { code: 'duplicate', clientId: c.id, fields: { phone: 'Telefone já cadastrado' } });

export function createClient(ctx, body) {
  requirePerm(ctx, 'clients.edit');
  const { shared, ...rest } = body || {};
  const f = parse(rest, FIELDS, { required: ['name'] });
  const [same] = withPhone(f.phone);
  if (same && shared !== true) throw duplicate(same); // `shared`: duas pessoas usam mesmo o mesmo número
  if (hasRefused(f.phone)) { f.consent = 'denied'; f.doNotContact = true; } // o número já recusou contato: o cadastro refeito nasce com a recusa
  const id = uid('c_'), now = Date.now();
  db.prepare('INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, consent, consent_at, do_not_contact, notes, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, EST, f.name, f.phone || null, formatPhone(f.phone) || null, f.email || null, f.consent || 'unknown', f.consent && f.consent !== 'unknown' ? now : null, f.doNotContact ? 1 : 0, f.notes || '', f.source || 'painel', now, now);
  if (same) setApart(id, f.phone, ctx.user.id);
  audit(ctx, 'client.created', id);
  return { id };
}

/** Como a pessoa entra no aplicativo: 'visitante', 'senha', 'google' ou null (nunca entrou). */
const accountOf = ({ id, user_id: userId }) => { if (!userId) return db.prepare('SELECT 1 FROM users WHERE linked_client = ?').get(id) ? 'visitante' : null; const u = db.prepare("SELECT u.demo, u.guest, (SELECT 1 FROM credentials WHERE user_id = u.id AND area = 'site') AS pw FROM users u WHERE u.id = ?").get(userId); return !u ? null : u.guest ? 'visitante' : u.pw ? 'senha' : u.demo ? 'demo' : 'google'; };

export function updateClient(ctx, id, body) {
  requirePerm(ctx, 'clients.edit');
  const { shared, ...rest } = body || {}, f = parse(rest, FIELDS);
  const c = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!c) throw new HttpError(404, 'Cliente não encontrado');
  const patch = {};
  if ('phone' in f) {
    const same = f.phone !== c.phone_e164 && withPhone(f.phone).find((x) => x.id !== id);
    if (same && shared !== true) throw duplicate(same);
    Object.assign(patch, { phone_e164: f.phone, phone_raw: formatPhone(f.phone) || null });
    if (f.phone !== c.phone_e164 && hasRefused(f.phone)) { f.consent = 'denied'; f.doNotContact = true; } // o número já recusou contato
  }
  for (const k of ['name', 'email', 'notes']) if (k in f) patch[k] = f[k];
  if ('consent' in f && f.consent !== c.consent) Object.assign(patch, { consent: f.consent, consent_at: Date.now() });
  if ('doNotContact' in f) patch.do_not_contact = f.doNotContact ? 1 : 0;
  const keys = Object.keys(patch), next = { ...c, ...patch }, said = (x) => x.do_not_contact || x.consent === 'denied';
  if (keys.length) tx(() => {
    // A recusa fica com o número. Só sai quando alguém registra, neste mesmo cadastro, que a pessoa passou a aceitar.
    if (said(c)) rememberRefusal(c.phone_e164);
    if (said(next)) rememberRefusal(next.phone_e164); else if (said(c) && next.consent === 'granted' && next.phone_e164 === c.phone_e164) forgetRefusal(c.phone_e164);
    db.prepare(`UPDATE clients SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k]), Date.now(), id);
    if (shared === true && 'phone' in f) setApart(id, f.phone, ctx.user.id);
    audit(ctx, 'client.updated', id, { fields: keys });
  });
  return { ok: true };
}

/** O consumidor decide, no Perfil, se aceita contato. */
export function setOwnConsent(user, body) {
  const { consent } = parse(body, { consent: v.oneOf(['granted', 'denied']) }, { required: ['consent'] });
  tx(() => {
    const c = findOrCreateClient({ userId: user.id, name: user.name, email: mailOf(user) });
    if (consent === 'granted' && c.consent === 'denied' && c.user_id !== user.id) throw new HttpError(409, 'Para voltar a receber mensagens neste contato, fale com o estabelecimento.'); // recusa só sai com quem é dono do cadastro
    db.prepare('UPDATE clients SET consent = ?, consent_at = ?, do_not_contact = ?, updated_at = ? WHERE id = ?').run(consent, Date.now(), consent === 'denied' ? 1 : 0, Date.now(), c.id);
  });
  return { ok: true, consent };
}
