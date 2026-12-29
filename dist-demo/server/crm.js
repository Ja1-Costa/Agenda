// CRM de recorrência: indicadores, oportunidades priorizadas, contato manual pelo WhatsApp,
// acompanhamento das interações, modelos de mensagem e links rastreáveis.
import { audit } from './audit.js';
import { clientIndex, publicInteraction, summarize } from './clients.js';
import { DEFAULT_CRM, db, getPro, getPros, getService, getSettings, saveSettings, sha256, token, uid } from './db.js';
import { HttpError } from './http-error.js';
import { proScope, requirePerm } from './permissions.js';
import { CLASSES, daysBetween } from './recurrence.js';
import { siteOrigin } from './tenancy.js';
import { firstName, missingVariables, renderTemplate, VARIABLES, waLink } from './whatsapp.js';

const DAY = 86400_000;
const MARKETING = new Set(['recovery', 'reschedule', 'slot_freed']);
const STATUSES = {
  pending: 'Contato pendente',
  whatsapp_opened: 'WhatsApp aberto',
  contacted: 'Contato realizado (confirmado)',
  awaiting: 'Aguardando retorno',
  interested: 'Cliente interessado',
  booked: 'Agendamento realizado',
  no_interest: 'Sem interesse',
  do_not_contact: 'Não contatar',
};
export const REASONS = { recovery: 'Retorno de cliente', reschedule: 'Reagendamento', slot_freed: 'Horário liberado', confirmation: 'Confirmação de atendimento', other: 'Outro' };
const clean = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/* ───────────── Filtros comuns ───────────── */
function population(ctx, q) {
  const { index, rules, services } = clientIndex(ctx.est.id);
  const scope = proScope(ctx);
  const pro = q.get('pro');
  const service = q.get('service');
  const rows = [...index.values()].filter((r) => {
    if (scope && !r.pros.includes(scope)) return false;
    if (pro && r.analysis.preferredPro !== pro && !r.pros.includes(pro)) return false;
    if (service && r.analysis.habitualService !== service && !r.services.includes(service)) return false;
    return true;
  });
  return { rows, rules, services };
}

/** Por que (não) dá para contatar agora. */
function contactability(row, rules, reason = 'recovery', now = Date.now()) {
  const c = row.client;
  if (!c.phone_e164) return { ok: false, why: 'Sem telefone válido' };
  if (c.do_not_contact) return { ok: false, why: 'Marcado como "não contatar"' };
  if (c.consent === 'denied') return { ok: false, why: 'Cliente recusou contatos' };
  if (MARKETING.has(reason) && rules.requireConsentForMarketing && c.consent !== 'granted') return { ok: false, why: 'Sem autorização de contato registrada' };
  if (MARKETING.has(reason) && row.lastContact && now - row.lastContact < rules.contactCooldownDays * DAY && !(row.followupAt && row.followupAt <= now)) {
    return { ok: false, why: `Contatado há ${daysBetween(row.lastContact, now)} dia(s)`, cooldown: true };
  }
  return { ok: true };
}

/* ───────────── Indicadores ───────────── */
export function overview(ctx, q) {
  requirePerm(ctx, 'crm.use');
  const now = Date.now();
  const P = Math.min(Math.max(Number(q.get('period')) || 30, 7), 365);
  const { rows, rules } = population(ctx, q);
  const since = now - P * DAY;
  const ids = new Set(rows.map((r) => r.client.id));
  const bookings = db.prepare('SELECT * FROM bookings WHERE establishment_id = ? AND customer_id IS NOT NULL AND start >= ?').all(ctx.est.id, now - 2 * P * DAY - 30 * DAY)
    .filter((b) => ids.has(b.customer_id));
  const count = (f) => rows.filter(f).length;
  const cls = Object.fromEntries(Object.keys(CLASSES).map((k) => [k, count((r) => r.analysis.cls === k)]));

  // Taxa de retorno: dos atendidos no período anterior (mesmo tamanho), quantos voltaram neste período
  const prevStart = now - 2 * P * DAY;
  const prevClients = new Set(bookings.filter((b) => b.status === 'completed' && b.start >= prevStart && b.start < since).map((b) => b.customer_id));
  const returned = new Set(bookings.filter((b) => ['completed', 'confirmed'].includes(b.status) && b.start >= since && prevClients.has(b.customer_id)).map((b) => b.customer_id));
  const done = bookings.filter((b) => b.status === 'completed' && b.start >= since && b.start <= now);

  const eligible = rows.filter((r) => ['overdue', 'inactive', 'due_soon'].includes(r.analysis.cls) && !r.nextBooking && contactability(r, rules).ok);
  // Agendamentos atribuídos a contatos do CRM (pelo link rastreável ou registrados pela equipe)
  const attributed = db.prepare(`SELECT b.* FROM bookings b WHERE b.establishment_id = ? AND b.attribution_interaction IS NOT NULL AND b.created_at >= ?
    AND b.attribution_kind IN ('link','staff','assisted')`).all(ctx.est.id, since).filter((b) => ids.has(b.customer_id));
  // Retornos assistidos: contato confirmado e novo agendamento do cliente em até N dias
  const contacts = db.prepare(`SELECT client_id, MIN(COALESCE(contacted_at, created_at)) AS at FROM crm_interactions WHERE establishment_id = ? AND created_at >= ?
    AND status NOT IN ('pending') GROUP BY client_id`).all(ctx.est.id, since - rules.attributionWindowDays * DAY);
  const assisted = [];
  for (const c of contacts) {
    if (!ids.has(c.client_id)) continue;
    const b = db.prepare(`SELECT * FROM bookings WHERE customer_id = ? AND created_at >= ? AND created_at <= ? AND status <> 'cancelled' ORDER BY created_at LIMIT 1`)
      .get(c.client_id, c.at, c.at + rules.attributionWindowDays * DAY);
    if (b && b.created_at >= since) assisted.push(b);
  }
  const realized = (list) => list.filter((b) => b.status === 'completed');
  const sum = (list) => list.reduce((s, b) => s + b.price, 0);

  return {
    period: P,
    metrics: {
      active: count((r) => r.analysis.lastVisit && now - r.analysis.lastVisit <= 90 * DAY),
      newInPeriod: count((r) => r.analysis.firstVisit && r.analysis.firstVisit >= since),
      recurring: cls.recurring,
      expectedSoon: count((r) => r.analysis.recurring && !r.nextBooking && r.analysis.nextExpected >= now && r.analysis.nextExpected <= now + 14 * DAY),
      overdue: cls.overdue,
      inactive: cls.inactive,
      recovered: count((r) => r.analysis.recoveredAt && r.analysis.recoveredAt >= since),
      returnRate: prevClients.size ? returned.size / prevClients.size : null,
      returnBase: prevClients.size,
      ticket: done.length ? sum(done) / done.length : 0,
      revenueRealized: sum(done),
      potential: eligible.reduce((s, r) => s + r.potential, 0),
      potentialClients: eligible.length,
      crmBookings: attributed.length,
      crmRealized: realized(attributed).length,
      crmRevenue: sum(realized(attributed)),
      assistedBookings: assisted.length,
      assistedRevenue: sum(realized(assisted)),
    },
    classes: Object.entries(CLASSES).map(([id, label]) => ({ id, label, count: cls[id] })),
    rules,
  };
}

/* ───────────── Oportunidades ───────────── */
export function opportunities(ctx, q) {
  requirePerm(ctx, 'crm.use');
  const now = Date.now();
  const { rows, rules } = population(ctx, q);
  const wanted = q.get('cls') ? q.get('cls').split(',') : ['overdue', 'due_soon', 'inactive'];
  const minLate = Number(q.get('minLate')) || 0;
  const maxLate = q.get('maxLate') ? Number(q.get('maxLate')) : Infinity;
  const tMin = Number(q.get('ticketMin')) || 0;
  const tMax = q.get('ticketMax') ? Number(q.get('ticketMax')) : Infinity;
  const lastContact = q.get('lastContact'); // never | 7 | 30 | older30
  const includeBlocked = q.get('includeBlocked') === '1';
  const reason = q.get('reason') || 'recovery';

  const list = rows.filter((r) => {
    const a = r.analysis;
    if (!a.recurring || !wanted.includes(a.cls)) return false;
    if (r.nextBooking) return false; // já tem horário marcado: não é oportunidade
    if (a.daysLate < minLate || a.daysLate > maxLate) return false;
    if (a.ticket < tMin || a.ticket > tMax) return false;
    if (lastContact === 'never' && r.lastContact) return false;
    if (lastContact === '7' && !(r.lastContact && now - r.lastContact <= 7 * DAY)) return false;
    if (lastContact === '30' && !(r.lastContact && now - r.lastContact <= 30 * DAY)) return false;
    if (lastContact === 'older30' && r.lastContact && now - r.lastContact <= 30 * DAY) return false;
    return true;
  }).map((r) => ({ ...summarize(r), contact: contactability(r, rules, reason, now) }))
    .filter((r) => includeBlocked || r.contact.ok || r.contact.cooldown);

  list.sort((a, b) => (b.contact.ok - a.contact.ok) || b.score - a.score);
  const limit = Math.min(Number(q.get('limit')) || 50, 200);
  return {
    total: list.length,
    potential: list.filter((r) => r.contact.ok).reduce((s, r) => s + r.potential, 0),
    items: list.slice(0, limit),
  };
}

/* ───────────── Contato pelo WhatsApp ───────────── */
function templatesOf(estId) {
  return db.prepare('SELECT * FROM message_templates WHERE establishment_id = ? ORDER BY sort, name').all(estId);
}

/** 1) Prepara: valida a elegibilidade, cria a interação "pendente" e o link rastreável, sugere o texto. */
export function prepareContact(ctx, body) {
  requirePerm(ctx, 'crm.use');
  const reason = REASONS[body.reason] ? body.reason : 'recovery';
  const { index, rules } = clientIndex(ctx.est.id);
  const row = index.get(body.clientId);
  if (!row) throw new HttpError(404, 'Cliente não encontrado');
  const scope = proScope(ctx);
  if (scope && !row.pros.includes(scope)) throw new HttpError(404, 'Cliente não encontrado');
  const check = contactability(row, rules, reason);
  if (!check.ok) {
    const canOverride = check.cooldown && body.override === true && ctx.perms.has('crm.templates');
    if (!canOverride) throw new HttpError(409, check.why, { code: check.cooldown ? 'cooldown' : 'not_contactable', canOverride: check.cooldown && ctx.perms.has('crm.templates') });
    audit(ctx, 'crm.cooldown_override', row.client.id, { why: check.why });
  }

  const tpl = (body.templateId && db.prepare('SELECT * FROM message_templates WHERE id = ? AND establishment_id = ?').get(body.templateId, ctx.est.id))
    || templatesOf(ctx.est.id).find((t) => t.reason === reason && t.active) || templatesOf(ctx.est.id)[0];
  const settings = getSettings(ctx.est.id);
  const a = row.analysis;

  // Contexto: atendimento a confirmar, horário liberado da lista de espera ou recuperação
  let booking = null, offer = null;
  if (body.bookingId) {
    booking = db.prepare("SELECT * FROM bookings WHERE id = ? AND establishment_id = ? AND customer_id = ? AND status = 'confirmed'").get(body.bookingId, ctx.est.id, row.client.id);
    if (!booking) throw new HttpError(404, 'Agendamento não encontrado');
  }
  if (body.offerId) {
    offer = db.prepare(`SELECT o.* FROM waitlist_offers o JOIN waitlist w ON w.id = o.waitlist_id WHERE o.id = ? AND o.establishment_id = ? AND w.client_id = ?`).get(body.offerId, ctx.est.id, row.client.id);
    if (!offer) throw new HttpError(404, 'Oportunidade não encontrada');
  }
  if (reason === 'confirmation' && !booking) {
    booking = db.prepare("SELECT * FROM bookings WHERE customer_id = ? AND establishment_id = ? AND status = 'confirmed' AND start > ? ORDER BY start LIMIT 1").get(row.client.id, ctx.est.id, Date.now());
    if (!booking) throw new HttpError(400, 'Este cliente não tem atendimento futuro para confirmar');
  }

  const id = uid('i_');
  const t = token(18);
  const now = Date.now();
  const proId = offer?.pro_id || booking?.pro_id || a.preferredPro;
  const pro = proId && getPro(ctx.est.id, proId);
  const lastSvc = a.habitualService && getService(ctx.est.id, a.habitualService);
  const at = offer?.start || booking?.start || null;
  const linkUrl = `${siteOrigin(ctx.est)}/?r=${t}`;
  db.prepare(`INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, template_id, status, waitlist_offer_id, created_at, updated_at)
    VALUES (?,?,?,?,?,?, 'pending', ?, ?, ?)`).run(id, ctx.est.id, row.client.id, ctx.user.id, reason, tpl?.id || null, offer?.id || null, now, now);
  db.prepare('INSERT INTO tracking_links (token_hash, establishment_id, interaction_id, client_id, pro_id, service_id, slot_start, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(sha256(t), ctx.est.id, id, row.client.id, offer?.pro_id || null, offer?.service_id || null, offer?.start || null, now, now + 30 * DAY);

  const vars = {
    primeiro_nome: firstName(row.client.name), nome: row.client.name, empresa: settings.studioName,
    profissional: pro?.name || '', ultimo_servico: lastSvc?.name?.toLowerCase() || '', link_agendamento: linkUrl,
    dias_desde_ultimo: a.daysSinceLast ?? '',
    data: at ? new Date(at).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' }) : '',
    hora: at ? new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '',
  };
  const message = renderTemplate(tpl?.body || '', vars);
  return {
    interactionId: id, message, missing: missingVariables(message), templateId: tpl?.id || null, templates: templatesOf(ctx.est.id).filter((x) => x.active).map(publicTemplate),
    vars, client: summarize(row), reason,
  };
}

/** 2) Abre: grava o texto final e devolve o link oficial. NÃO marca como enviado. */
export function openWhatsApp(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const i = db.prepare('SELECT * FROM crm_interactions WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!i) throw new HttpError(404, 'Interação não encontrada');
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(i.client_id);
  if (client.do_not_contact || client.consent === 'denied') throw new HttpError(409, 'Cliente não deseja ser contatado');
  const message = clean(body.message, 1500);
  if (message.length < 5) throw new HttpError(400, 'Escreva a mensagem');
  const templateId = body.templateId && db.prepare('SELECT id FROM message_templates WHERE id = ? AND establishment_id = ?').get(body.templateId, ctx.est.id)?.id;
  db.prepare("UPDATE crm_interactions SET message = ?, template_id = COALESCE(?, template_id), status = CASE WHEN status = 'pending' THEN 'whatsapp_opened' ELSE status END, updated_at = ? WHERE id = ?")
    .run(message, templateId || null, Date.now(), id);
  if (i.waitlist_offer_id) db.prepare("UPDATE waitlist_offers SET status = 'contacted' WHERE id = ? AND status = 'open'").run(i.waitlist_offer_id);
  return { url: waLink(client.phone_e164, message), status: 'whatsapp_opened' };
}

/** 3) Resultado informado pelo operador. */
export function updateInteraction(ctx, id, body) {
  requirePerm(ctx, 'crm.use');
  const i = db.prepare('SELECT * FROM crm_interactions WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!i) throw new HttpError(404, 'Interação não encontrada');
  const status = body.status ?? i.status;
  if (!STATUSES[status]) throw new HttpError(400, 'Status inválido');
  const now = Date.now();
  let next = body.nextContactAt === null ? null : body.nextContactAt !== undefined ? Number(body.nextContactAt) : i.next_contact_at;
  if (next && (!Number.isFinite(next) || next < now - DAY || next > now + 365 * DAY)) throw new HttpError(400, 'Data do próximo contato inválida');
  if (['booked', 'no_interest', 'do_not_contact'].includes(status)) next = null;
  const contactedAt = i.contacted_at || (['contacted', 'awaiting', 'interested', 'booked', 'no_interest'].includes(status) ? now : null);
  db.prepare('UPDATE crm_interactions SET status = ?, next_contact_at = ?, result_note = ?, contacted_at = ?, updated_at = ? WHERE id = ?')
    .run(status, next, body.resultNote !== undefined ? clean(body.resultNote, 1000) : i.result_note, contactedAt, now, id);
  if (status === 'do_not_contact') {
    db.prepare('UPDATE clients SET do_not_contact = 1, updated_at = ? WHERE id = ?').run(now, i.client_id);
    audit(ctx, 'client.do_not_contact', i.client_id, { via: 'crm' });
  }
  return { ok: true };
}

export function listInteractions(ctx, q) {
  requirePerm(ctx, 'crm.use');
  const scope = proScope(ctx);
  const where = ['i.establishment_id = ?'];
  const args = [ctx.est.id];
  if (q.get('due') === '1') { where.push("i.next_contact_at IS NOT NULL AND i.next_contact_at <= ? AND i.status IN ('whatsapp_opened','contacted','awaiting','interested')"); args.push(Date.now() + DAY); }
  if (q.get('status')) { where.push('i.status = ?'); args.push(q.get('status')); }
  if (q.get('open') === '1') { where.push("i.status IN ('pending','whatsapp_opened')"); }
  if (q.get('mine') === '1') { where.push('i.user_id = ?'); args.push(ctx.user.id); }
  const rows = db.prepare(`SELECT i.*, u.name AS user_name, t.name AS template_name, c.name AS client_name, c.phone_e164 FROM crm_interactions i
    JOIN clients c ON c.id = i.client_id LEFT JOIN users u ON u.id = i.user_id LEFT JOIN message_templates t ON t.id = i.template_id
    WHERE ${where.join(' AND ')} ORDER BY COALESCE(i.next_contact_at, i.updated_at) ${q.get('due') === '1' ? 'ASC' : 'DESC'} LIMIT 200`).all(...args);
  const allowed = scope ? new Set(db.prepare('SELECT DISTINCT customer_id FROM bookings WHERE pro_id = ?').all(scope).map((r) => r.customer_id)) : null;
  return {
    statuses: STATUSES, reasons: REASONS,
    items: rows.filter((r) => !allowed || allowed.has(r.client_id)).map((r) => ({ ...publicInteraction(r), clientName: r.client_name, hasPhone: Boolean(r.phone_e164) })),
  };
}

/* ───────────── Link rastreável (site público) ───────────── */
export function resolvePublicRef(estId, t) {
  if (!t || typeof t !== 'string' || t.length > 100) return null;
  const l = db.prepare('SELECT * FROM tracking_links WHERE token_hash = ? AND establishment_id = ? AND expires_at > ?').get(sha256(t), estId, Date.now());
  if (!l) return null;
  // Só o necessário para pré-selecionar o horário. Nada que identifique o cliente.
  return { valid: true, proId: l.pro_id, serviceId: l.service_id, start: l.slot_start && l.slot_start > Date.now() ? l.slot_start : null };
}

/* ───────────── Modelos e regras ───────────── */
const publicTemplate = (t) => ({ id: t.id, reason: t.reason, reasonLabel: REASONS[t.reason], name: t.name, body: t.body, active: Boolean(t.active), updatedAt: t.updated_at });

export function listTemplates(ctx) {
  requirePerm(ctx, 'crm.use');
  return { templates: templatesOf(ctx.est.id).map(publicTemplate), variables: VARIABLES, reasons: REASONS, statuses: STATUSES };
}

export function saveTemplate(ctx, id, body) {
  requirePerm(ctx, 'crm.templates');
  const name = clean(body.name, 80);
  const text = clean(body.body, 1500);
  if (name.length < 2 || text.length < 5) throw new HttpError(400, 'Preencha nome e texto do modelo');
  const reason = REASONS[body.reason] ? body.reason : 'other';
  const now = Date.now();
  if (id) {
    const r = db.prepare('UPDATE message_templates SET name = ?, body = ?, reason = ?, active = ?, updated_at = ? WHERE id = ? AND establishment_id = ?')
      .run(name, text, reason, body.active === false ? 0 : 1, now, id, ctx.est.id);
    if (!r.changes) throw new HttpError(404, 'Modelo não encontrado');
  } else {
    id = uid('t_');
    db.prepare('INSERT INTO message_templates (id, establishment_id, reason, name, body, sort, updated_at) VALUES (?,?,?,?,?,?,?)').run(id, ctx.est.id, reason, name, text, 99, now);
  }
  audit(ctx, 'crm.template_saved', id, { name });
  return publicTemplate(db.prepare('SELECT * FROM message_templates WHERE id = ?').get(id));
}

export function deleteTemplate(ctx, id) {
  requirePerm(ctx, 'crm.templates');
  const r = db.prepare('DELETE FROM message_templates WHERE id = ? AND establishment_id = ?').run(id, ctx.est.id);
  if (!r.changes) throw new HttpError(404, 'Modelo não encontrado');
  audit(ctx, 'crm.template_deleted', id);
  return { ok: true };
}

export function saveRules(ctx, body) {
  requirePerm(ctx, 'crm.templates');
  const s = getSettings(ctx.est.id);
  const limits = {
    minVisitsForHabit: [2, 10], defaultIntervalDays: [1, 365], tolerancePct: [0, 2], toleranceMinDays: [0, 60], dueSoonDays: [0, 60],
    inactiveMultiplier: [1, 20], inactiveMinDays: [7, 730], recoveredWindowDays: [1, 365], contactCooldownDays: [0, 180],
    attributionWindowDays: [1, 90], autoCompleteHours: [0, 72],
  };
  const crm = { ...s.crm };
  for (const [k, [lo, hi]] of Object.entries(limits)) {
    if (body[k] === undefined) continue;
    const n = Number(body[k]);
    if (!(n >= lo && n <= hi)) throw new HttpError(400, `Valor inválido para ${k} (${lo} a ${hi})`);
    crm[k] = n;
  }
  if (typeof body.requireConsentForMarketing === 'boolean') crm.requireConsentForMarketing = body.requireConsentForMarketing;
  saveSettings(ctx.est.id, { ...s, crm });
  audit(ctx, 'crm.rules_saved', null, crm);
  return { rules: crm, defaults: DEFAULT_CRM };
}

/** Recorrência esperada por serviço (para clientes sem histórico suficiente). */
export function serviceRecurrence(ctx, id, body) {
  requirePerm(ctx, 'crm.templates');
  const svc = getService(ctx.est.id, id);
  if (!svc) throw new HttpError(404, 'Serviço não encontrado');
  const recurrence = body.recurrence === 'sporadic' ? 'sporadic' : 'recurring';
  const days = recurrence === 'sporadic' ? null : Number(body.expectedDays) || null;
  if (days !== null && !(days >= 1 && days <= 730)) throw new HttpError(400, 'Frequência deve ser de 1 a 730 dias');
  db.prepare('UPDATE services SET recurrence = ?, expected_days = ? WHERE id = ?').run(recurrence, days, id);
  audit(ctx, 'service.recurrence', id, { recurrence, days });
  return { ok: true };
}

export function crmMeta(ctx) {
  requirePerm(ctx, 'crm.use');
  return {
    classes: CLASSES, statuses: STATUSES, reasons: REASONS,
    pros: getPros(ctx.est.id).map((p) => ({ id: p.id, name: p.name, category: p.category })),
    services: db.prepare('SELECT id, name, category, recurrence, expected_days, price FROM services WHERE establishment_id = ? ORDER BY sort').all(ctx.est.id),
    rules: getSettings(ctx.est.id).crm, defaults: DEFAULT_CRM,
  };
}
