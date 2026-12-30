// CRM de recorrência: quem precisa voltar, contato manual pelo WhatsApp e registro do resultado.
import { audit } from './audit.js';
import { clientIndex, summarize } from './clients.js';
import { contactHistory, contactState, HAPPENED, OPERATIONAL, PREPARING_MS, rememberRefusal } from './contact-rules.js';
import { config } from './config.js';
import { DEFAULT_CRM, db, EST, getPro, getService, getSettings, MIN_COOLDOWN_DAYS, saveSettings, sha256, token, tx, uid } from './db.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { CLASSES } from './recurrence.js';
import { parse, v } from './validate.js';
import { firstName, renderTemplate, VARIABLES, waLink } from './whatsapp.js';

const DAY = 86400_000;
export const REASONS = { recovery: 'Convite para voltar', confirmation: 'Lembrete de horário', slot_freed: 'Horário liberado', reschedule: 'Remarcação', other: 'Outro' };

/** Lista de clientes para chamar, com filtros. Quem já tem horário marcado não aparece. */
export function returns(ctx, q) {
  requirePerm(ctx, 'crm.use');
  const index = clientIndex(), { rows, rules } = index, view = { ...index, userId: ctx.user.id };
  const service = q.get('service') || null;
  // Com filtro de serviço vale a situação daquele serviço; sem filtro, a que mais pede atenção
  const situation = (r) => (service ? r.a.services.find((x) => x.serviceId === service)?.cls : r.a.cls);
  const pool = [...rows.values()].filter((r) => ['overdue', 'due_soon', 'inactive'].includes(situation(r)) && (!q.get('pro') || r.a.habitualPro === q.get('pro')));
  const cls = ['overdue', 'due_soon', 'inactive'].includes(q.get('cls')) ? q.get('cls') : 'overdue';
  const list = pool.filter((r) => situation(r) === cls).map((r) => summarize(r, view, ctx.perms.has('finance.view'), service));
  // Primeiro quem pode ser contatado; depois os atrasos mais recentes, que têm mais chance de voltar
  const rank = (c) => (c.contact.ok ? 0 : 1);
  list.sort((a, b) => rank(a) - rank(b) || a.daysLate - b.daysLate || b.visits - a.visits);
  const limit = Math.min(Math.max(Number(q.get('limit')) || 30, 1), 200);
  return { cls, total: list.length, counts: Object.fromEntries(['overdue', 'due_soon', 'inactive'].map((k) => [k, pool.filter((r) => situation(r) === k).length])), classes: CLASSES, items: list.slice(0, limit), results: results(rules, ctx.perms.has('finance.view')) };
}

/** Quanto os contatos dos últimos 30 dias renderam (agendou até N dias depois do contato). */
function results(rules, money, now = Date.now()) {
  const contacts = db.prepare(`SELECT client_id, MIN(COALESCE(contacted_at, created_at)) AS at FROM crm_interactions
    WHERE establishment_id = ? AND created_at >= ? AND reason IN ('recovery','slot_freed') AND status NOT IN ('pending','whatsapp_opened','not_sent') GROUP BY client_id`).all(EST, now - 30 * DAY);
  let booked = 0, revenue = 0;
  for (const c of contacts) {
    const b = db.prepare("SELECT status, price FROM bookings WHERE customer_id = ? AND created_at BETWEEN ? AND ? AND status <> 'cancelled' ORDER BY created_at LIMIT 1").get(c.client_id, c.at, c.at + rules.attributionWindowDays * DAY);
    if (b) { booked++; if (b.status === 'completed') revenue += b.price; }
  }
  return { contacted: contacts.length, booked, ...(money ? { revenue } : {}) };
}

/** Taxa de retorno e atrasados, para o dashboard. */
export function returnStats(now = Date.now()) {
  const { rows } = clientIndex(now);
  const all = [...rows.values()];
  const seen = all.filter((r) => r.a.lastVisit && now - r.a.lastVisit <= 90 * DAY);
  return { overdue: all.filter((r) => r.a.cls === 'overdue').length, base: seen.length, rate: seen.length ? seen.filter((r) => r.a.visits > 1).length / seen.length : null };
}

/* ───────────── Contato pelo WhatsApp ───────────── */
const templates = () => db.prepare('SELECT * FROM message_templates WHERE establishment_id = ? AND active = 1 ORDER BY sort, name').all(EST);

const deny = (st) => new HttpError(409, st.why, { code: st.code, title: st.title, ...(st.until ? { lastContact: st.lastContact, until: st.until, daysLeft: st.daysLeft } : {}), ...(st.interactionId ? { interactionId: st.interactionId } : {}) });
const getClientRow = (id) => db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, EST);
/** Só o que diz respeito a um horário confirmado e futuro é operacional. O motivo escolhido na tela não basta. */
function operationalBooking(client, bookingId, except = '') {
  const b = db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND customer_id = ? AND status = 'confirmed' AND start > ? ${bookingId ? 'AND id = ?' : ''} ORDER BY start LIMIT 1`).get(...[EST, client.id, Date.now(), ...(bookingId ? [bookingId] : [])]);
  if (!b) throw new HttpError(400, 'Este cliente não tem horário marcado para lembrar');
  // Por pessoa, e não por horário: marcar e cancelar em sequência não rende uma mensagem por vez
  if (db.prepare("SELECT 1 FROM crm_interactions WHERE (client_id = ? OR phone_e164 = ?) AND reason = 'confirmation' AND id <> ? AND status NOT IN ('pending','not_sent') AND COALESCE(opened_at, created_at) > ?").get(client.id, client.phone_e164, except, Date.now() - DAY)) throw new HttpError(409, 'Este cliente já recebeu um lembrete nas últimas 24 horas.', { code: 'reminded' });
  return b;
}

/**
 * 1) Prepara a mensagem e reserva o contato: por 10 minutos ninguém mais prepara outra para a mesma pessoa.
 * Conferir e gravar acontecem na mesma transação, então dois operadores ao mesmo tempo não passam juntos.
 */
export function prepareContact(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { clientId: v.id(), reason: v.oneOf(Object.keys(REASONS)), bookingId: v.nullable(v.id()), offerId: v.nullable(v.id()), serviceId: v.nullable(v.id()) }, { required: ['clientId'] });
  const reason = f.reason || 'recovery', operational = OPERATIONAL.has(reason);
  const index = clientIndex(), { rows, rules } = index, row = rows.get(f.clientId);
  if (!row) throw new HttpError(404, 'Cliente não encontrado');
  const offer = f.offerId ? db.prepare('SELECT o.* FROM waitlist_offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.id = ? AND o.establishment_id = ? AND w.client_id = ?').get(f.offerId, EST, row.client.id) : null;
  if (f.offerId && !offer) throw new HttpError(404, 'Horário liberado não encontrado');

  const id = uid('i_'), t = token(12), now = Date.now();
  // Lembrete usa só os textos de lembrete; convite, só os de convite
  const list = templates().filter((x) => OPERATIONAL.has(x.reason) === operational), tpl = list.find((x) => x.reason === reason) || list[0];
  // O convite fala do serviço que está para voltar, não do último que a pessoa fez
  const back = row.a.services.find((x) => x.serviceId === (f.serviceId || row.a.service)), about = reason === 'recovery' && back ? back.serviceId : row.a.lastService;
  const booking = tx(() => {
    const client = getClientRow(row.client.id), state = contactState(client, contactHistory(client), rules, { operational, userId: ctx.user.id });
    if (!state.ok) throw deny(state);
    const b = operational ? operationalBooking(client, f.bookingId) : null;
    db.prepare("DELETE FROM crm_interactions WHERE establishment_id = ? AND status = 'pending' AND (created_at < ? OR (user_id = ? AND client_id = ? AND (reason = 'confirmation') = ?))").run(EST, now - PREPARING_MS, ctx.user.id, client.id, operational ? 1 : 0);
    db.prepare("INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, template_id, status, booking_id, waitlist_offer_id, created_at, updated_at, phone_e164) VALUES (?,?,?,?,?,?, 'pending', ?,?,?,?,?)")
      .run(id, EST, client.id, ctx.user.id, reason, tpl?.id || null, b?.id || null, offer?.id || null, now, now, client.phone_e164);
    if (!operational) db.prepare('INSERT INTO tracking_links (token_hash, establishment_id, interaction_id, client_id, pro_id, service_id, slot_start, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(sha256(t), EST, id, client.id, offer?.pro_id || back?.proId || row.a.habitualPro, offer?.service_id || back?.serviceId || row.a.habitualService, offer?.start || null, now, now + 30 * DAY);
    return b;
  });
  const ref = offer || booking, at = ref && new Date(ref.start);
  const vars = {
    primeiro_nome: firstName(row.client.name), nome: row.client.name, empresa: getSettings(EST).name,
    profissional: getPro(EST, ref?.pro_id || back?.proId || row.a.habitualPro || '')?.name || '', ultimo_servico: (getService(EST, about || '')?.name || '').toLowerCase(),
    link_agendamento: operational ? `${config.publicOrigin}/` : `${config.publicOrigin}/?r=${t}`, dias_desde_ultimo: back?.daysSince ?? row.a.daysSince ?? '',
    data: at ? at.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }) : '', hora: at ? at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
  };
  return {
    interactionId: id, operational, expiresAt: now + PREPARING_MS, templateId: tpl?.id || null, message: tidy(renderTemplate(tpl?.body || '', vars)),
    templates: list.map((x) => ({ id: x.id, name: x.name, message: tidy(renderTemplate(x.body, vars)) })), client: summarize(row, index, false),
  };
}
// Variável vazia não deixa "()" nem espaços sobrando na mensagem
const tidy = (s) => s.replace(/ ?\(\s*\)/g, '').replace(/ {2,}/g, ' ').trim();

const mine = (id) => { const i = db.prepare('SELECT * FROM crm_interactions WHERE id = ? AND establishment_id = ?').get(id, EST); if (!i) throw new HttpError(404, 'Contato não encontrado. Comece de novo.'); return i; };

/** 2) Confere tudo de novo e só então devolve o link oficial. NÃO marca como enviado: registra que o WhatsApp foi aberto. */
export function openWhatsApp(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const { message } = parse(body, { message: v.text(1500, { min: 2, label: 'Mensagem' }) }, { required: ['message'] });
  return tx(() => {
    const i = mine(id), now = Date.now(), operational = OPERATIONAL.has(i.reason), client = getClientRow(i.client_id);
    if (i.user_id !== ctx.user.id) throw new HttpError(409, 'Este contato foi iniciado por outra pessoa da equipe.', { code: 'in_progress' });
    const state = contactState(client, contactHistory(client), getSettings(EST).crm, { operational, userId: ctx.user.id, except: id });
    if (!state.ok) throw deny(state);
    // Reabrir serve para quando a janela não abriu: vale por alguns minutos, com a mesma mensagem que ficou registrada
    const since = i.status === 'pending' ? i.created_at : i.status === 'whatsapp_opened' ? i.opened_at : 0;
    if (since + PREPARING_MS < now || i.phone_e164 !== client.phone_e164) throw new HttpError(409, 'O tempo para enviar esta mensagem acabou. Comece o contato de novo.', { code: 'contact_expired' });
    if (operational) operationalBooking(client, i.booking_id, id); // o horário pode ter sido cancelado ou lembrado por outra pessoa
    const text = i.status === 'pending' ? message : i.message;
    db.prepare("UPDATE crm_interactions SET message = ?, status = 'whatsapp_opened', opened_at = COALESCE(opened_at, ?), updated_at = ? WHERE id = ?").run(text, now, now, id);
    return { url: waLink(client.phone_e164, text) };
  });
}

/** 3) O que aconteceu, informado por quem fez o contato. É daqui que a carência começa a contar. */
export function saveResult(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { status: v.oneOf([...HAPPENED, 'not_sent']), note: v.text(500) }, { required: ['status'] });
  tx(() => {
    const i = mine(id), now = Date.now();
    // Um contato já registrado pode mudar de resultado, mas não deixar de ter acontecido: seria um atalho para a carência
    if (f.status === 'not_sent' && i.contacted_at) throw new HttpError(409, 'Este contato já foi registrado como realizado.', { code: 'already_contacted' });
    db.prepare('UPDATE crm_interactions SET status = ?, result_note = ?, contacted_at = COALESCE(contacted_at, ?), updated_at = ? WHERE id = ?').run(f.status, f.note ?? i.result_note, f.status === 'not_sent' ? null : now, now, id);
    if (i.waitlist_offer_id && f.status !== 'not_sent') db.prepare("UPDATE waitlist_offers SET status = 'contacted' WHERE id = ? AND status = 'open'").run(i.waitlist_offer_id);
    if (f.status === 'do_not_contact') {
      db.prepare('UPDATE clients SET do_not_contact = 1, updated_at = ? WHERE id = ?').run(now, i.client_id);
      rememberRefusal(i.phone_e164);
      audit(ctx, 'client.do_not_contact', i.client_id);
    }
  });
  return { ok: true };
}

/** Contato feito por outro meio (telefone, pessoalmente). Registra um fato, por isso não é barrado; e conta para a carência. */
export function registerContact(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { clientId: v.id(), note: v.text(500) }, { required: ['clientId'] });
  const client = getClientRow(f.clientId);
  if (!client) throw new HttpError(404, 'Cliente não encontrado');
  const now = Date.now();
  db.prepare("INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, status, result_note, created_at, updated_at, contacted_at, phone_e164) VALUES (?,?,?,?, 'recovery', 'contacted', ?,?,?,?,?)").run(uid('i_'), EST, f.clientId, ctx.user.id, f.note || '', now, now, now, client.phone_e164);
  return { ok: true };
}

/* ───────────── Link rastreável (site público): nada que identifique o cliente ───────────── */
export function publicRef(t) {
  const l = typeof t === 'string' && t.length <= 100 && db.prepare('SELECT * FROM tracking_links WHERE token_hash = ? AND establishment_id = ? AND expires_at > ?').get(sha256(t), EST, Date.now());
  if (!l) return { valid: false };
  return { valid: true, proId: l.pro_id, serviceId: l.service_id, start: l.slot_start > Date.now() ? l.slot_start : null };
}

/* ───────────── Mensagens e regras ───────────── */
export const listTemplates = (ctx) => {
  requirePerm(ctx, 'crm.templates');
  return { templates: templates().map((t) => ({ id: t.id, reason: t.reason, reasonLabel: REASONS[t.reason], name: t.name, body: t.body })), variables: VARIABLES, rules: getSettings(EST).crm };
};

export function saveTemplate(ctx, id, body) {
  requirePerm(ctx, 'crm.templates');
  const f = parse(body, { body: v.text(1000, { min: 5, label: 'Mensagem' }) }, { required: ['body'] });
  const r = db.prepare('UPDATE message_templates SET body = ?, updated_at = ? WHERE id = ? AND establishment_id = ?').run(f.body, Date.now(), id, EST);
  if (!r.changes) throw new HttpError(404, 'Mensagem não encontrada');
  audit(ctx, 'crm.template_saved', id);
  return { ok: true };
}

export function saveRules(ctx, body) {
  requirePerm(ctx, 'crm.templates');
  const f = parse(body, {
    minVisitsForHabit: v.int(2, 10), toleranceDays: v.int(0, 60), dueSoonDays: v.int(0, 60), inactiveDays: v.int(15, 730),
    contactCooldownDays: v.int(MIN_COOLDOWN_DAYS, 90), attributionWindowDays: v.int(1, 90), requireConsent: v.bool(),
  });
  const s = getSettings(EST);
  const crm = { ...DEFAULT_CRM, ...s.crm, ...f };
  saveSettings(EST, { ...s, crm });
  audit(ctx, 'crm.rules_saved', null, f);
  return { rules: crm };
}
