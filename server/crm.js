// CRM de recorrência: quem precisa voltar, contato manual pelo WhatsApp e registro do resultado.
import { audit } from './audit.js';
import { clientIndex, contactState, summarize } from './clients.js';
import { config } from './config.js';
import { DEFAULT_CRM, db, EST, getPro, getService, getSettings, saveSettings, sha256, token, tx, uid } from './db.js';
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
  const { rows, rules } = clientIndex();
  const service = q.get('service') || null;
  // Com filtro de serviço vale a situação daquele serviço; sem filtro, a que mais pede atenção
  const situation = (r) => (service ? r.a.services.find((x) => x.serviceId === service)?.cls : r.a.cls);
  const pool = [...rows.values()].filter((r) => ['overdue', 'due_soon', 'inactive'].includes(situation(r)) && (!q.get('pro') || r.a.habitualPro === q.get('pro')));
  const cls = ['overdue', 'due_soon', 'inactive'].includes(q.get('cls')) ? q.get('cls') : 'overdue';
  const list = pool.filter((r) => situation(r) === cls).map((r) => summarize(r, rules, ctx.perms.has('finance.view'), service));
  // Primeiro quem pode ser contatado; depois os atrasos mais recentes, que têm mais chance de voltar
  const rank = (c) => (c.contact.ok ? (c.contact.warning ? 1 : 0) : 2);
  list.sort((a, b) => rank(a) - rank(b) || a.daysLate - b.daysLate || b.visits - a.visits);
  const limit = Math.min(Math.max(Number(q.get('limit')) || 30, 1), 200);
  return { cls, total: list.length, counts: Object.fromEntries(['overdue', 'due_soon', 'inactive'].map((k) => [k, pool.filter((r) => situation(r) === k).length])), classes: CLASSES, items: list.slice(0, limit), results: results(rules, ctx.perms.has('finance.view')) };
}

/** Quanto os contatos dos últimos 30 dias renderam (agendou até N dias depois do contato). */
function results(rules, money, now = Date.now()) {
  const contacts = db.prepare(`SELECT client_id, MIN(COALESCE(contacted_at, created_at)) AS at FROM crm_interactions
    WHERE establishment_id = ? AND created_at >= ? AND reason IN ('recovery','slot_freed') AND status NOT IN ('pending','whatsapp_opened') GROUP BY client_id`).all(EST, now - 30 * DAY);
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

/** 1) Sugere a mensagem. A interação nasce "pendente" e some em um dia se ninguém abrir o WhatsApp. */
export function prepareContact(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { clientId: v.id(), reason: v.oneOf(Object.keys(REASONS)), bookingId: v.nullable(v.id()), offerId: v.nullable(v.id()), serviceId: v.nullable(v.id()) }, { required: ['clientId'] });
  const reason = f.reason || 'recovery';
  const { rows, rules } = clientIndex();
  const row = rows.get(f.clientId);
  if (!row) throw new HttpError(404, 'Cliente não encontrado');
  const state = contactState(row, rules, { marketing: reason !== 'confirmation' });
  if (!state.ok) throw new HttpError(409, state.why, { code: state.code });

  const booking = f.bookingId ? db.prepare("SELECT * FROM bookings WHERE id = ? AND establishment_id = ? AND customer_id = ? AND status = 'confirmed'").get(f.bookingId, EST, row.client.id) : reason === 'confirmation' ? row.next : null;
  if (reason === 'confirmation' && !booking) throw new HttpError(400, 'Este cliente não tem horário marcado');
  const offer = f.offerId ? db.prepare('SELECT o.* FROM waitlist_offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.id = ? AND o.establishment_id = ? AND w.client_id = ?').get(f.offerId, EST, row.client.id) : null;
  if (f.offerId && !offer) throw new HttpError(404, 'Horário liberado não encontrado');

  const id = uid('i_'), t = token(12), now = Date.now();
  const list = templates();
  const tpl = list.find((x) => x.reason === reason) || list[0];
  const ref = offer || booking;
  const at = ref && new Date(ref.start);
  // O convite fala do serviço que está para voltar, não do último que a pessoa fez
  const back = row.a.services.find((x) => x.serviceId === (f.serviceId || row.a.service)), about = reason === 'recovery' && back ? back.serviceId : row.a.lastService;
  const vars = {
    primeiro_nome: firstName(row.client.name), nome: row.client.name, empresa: getSettings(EST).name,
    profissional: getPro(EST, ref?.pro_id || back?.proId || row.a.habitualPro || '')?.name || '', ultimo_servico: (getService(EST, about || '')?.name || '').toLowerCase(),
    link_agendamento: `${config.publicOrigin}/?r=${t}`, dias_desde_ultimo: back?.daysSince ?? row.a.daysSince ?? '',
    data: at ? at.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }) : '', hora: at ? at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
  };
  tx(() => {
    db.prepare("DELETE FROM crm_interactions WHERE establishment_id = ? AND status = 'pending' AND created_at < ?").run(EST, now - DAY);
    db.prepare("INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, template_id, status, waitlist_offer_id, created_at, updated_at) VALUES (?,?,?,?,?,?, 'pending', ?,?,?)")
      .run(id, EST, row.client.id, ctx.user.id, reason, tpl?.id || null, offer?.id || null, now, now);
    db.prepare('INSERT INTO tracking_links (token_hash, establishment_id, interaction_id, client_id, pro_id, service_id, slot_start, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(sha256(t), EST, id, row.client.id, offer?.pro_id || back?.proId || row.a.habitualPro, offer?.service_id || back?.serviceId || row.a.habitualService, offer?.start || null, now, now + 30 * DAY);
  });
  return {
    interactionId: id, warning: state.warning || null, templateId: tpl?.id || null, message: tidy(renderTemplate(tpl?.body || '', vars)),
    templates: list.map((x) => ({ id: x.id, name: x.name, message: tidy(renderTemplate(x.body, vars)) })), client: summarize(row, rules, false),
  };
}
// Variável vazia não deixa "()" nem espaços sobrando na mensagem
const tidy = (s) => s.replace(/ ?\(\s*\)/g, '').replace(/ {2,}/g, ' ').trim();

/** 2) Grava o texto final e devolve o link oficial. NÃO marca como enviado: só registra que o WhatsApp foi aberto. */
export function openWhatsApp(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const { message } = parse(body, { message: v.text(1500, { min: 2, label: 'Mensagem' }) }, { required: ['message'] });
  const i = db.prepare('SELECT * FROM crm_interactions WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!i) throw new HttpError(404, 'Contato não encontrado');
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(i.client_id);
  if (client.do_not_contact || client.consent === 'denied') throw new HttpError(409, 'Este cliente prefere não receber mensagens', { code: 'blocked' });
  if (!client.phone_e164) throw new HttpError(409, 'Cliente sem WhatsApp cadastrado', { code: 'no_phone' });
  db.prepare("UPDATE crm_interactions SET message = ?, status = CASE WHEN status = 'pending' THEN 'whatsapp_opened' ELSE status END, updated_at = ? WHERE id = ?").run(message, Date.now(), id);
  if (i.waitlist_offer_id) db.prepare("UPDATE waitlist_offers SET status = 'contacted' WHERE id = ? AND status = 'open'").run(i.waitlist_offer_id);
  return { url: waLink(client.phone_e164, message) };
}

/** 3) O que aconteceu, informado por quem fez o contato. */
export function saveResult(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { status: v.oneOf(['contacted', 'booked', 'no_interest', 'do_not_contact']), note: v.text(500) }, { required: ['status'] });
  const i = db.prepare('SELECT * FROM crm_interactions WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!i) throw new HttpError(404, 'Contato não encontrado');
  const now = Date.now();
  db.prepare('UPDATE crm_interactions SET status = ?, result_note = ?, contacted_at = COALESCE(contacted_at, ?), updated_at = ? WHERE id = ?').run(f.status, f.note ?? i.result_note, now, now, id);
  if (f.status === 'do_not_contact') {
    db.prepare('UPDATE clients SET do_not_contact = 1, updated_at = ? WHERE id = ?').run(now, i.client_id);
    audit(ctx, 'client.do_not_contact', i.client_id);
  }
  return { ok: true };
}

/** Contato feito por outro meio (telefone, pessoalmente), registrado sem abrir o WhatsApp. */
export function registerContact(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const f = parse(body, { clientId: v.id(), note: v.text(500) }, { required: ['clientId'] });
  if (!db.prepare('SELECT 1 FROM clients WHERE id = ? AND establishment_id = ?').get(f.clientId, EST)) throw new HttpError(404, 'Cliente não encontrado');
  const now = Date.now();
  db.prepare("INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, status, result_note, created_at, updated_at, contacted_at) VALUES (?,?,?,?, 'recovery', 'contacted', ?,?,?,?)").run(uid('i_'), EST, f.clientId, ctx.user.id, f.note || '', now, now, now);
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
    contactCooldownDays: v.int(0, 90), attributionWindowDays: v.int(1, 90), requireConsent: v.bool(),
  });
  const s = getSettings(EST);
  const crm = { ...DEFAULT_CRM, ...s.crm, ...f };
  saveSettings(EST, { ...s, crm });
  audit(ctx, 'crm.rules_saved', null, f);
  return { rules: crm };
}
