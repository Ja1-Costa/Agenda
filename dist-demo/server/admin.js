// Configurações do estabelecimento: aparência, serviços, profissionais e comissões.
// Toda função recebe o contexto da equipe e só toca dados do estabelecimento da sessão.
import { audit } from './audit.js';
import { db, DEFAULT_SETTINGS, getPros, getServices, getSettings, saveSettings, tx, uid } from './db.js';
import { BARBER_HOURS, TATTOO_HOURS } from './defaults.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';

const HEX = /^#[0-9a-f]{6}$/i;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

export function catalogData(ctx) {
  return {
    settings: getSettings(ctx.est.id),
    professionals: getPros(ctx.est.id, true),
    services: getServices(ctx.est.id, true),
    rules: db.prepare(`SELECT r.pro_id AS proId, r.service_id AS serviceId, r.percent FROM commission_rules r JOIN professionals p ON p.id = r.pro_id
      WHERE p.establishment_id = ?`).all(ctx.est.id),
  };
}

export function updateSettings(ctx, body) {
  requirePerm(ctx, 'settings.manage');
  const cur = getSettings(ctx.est.id);
  const next = { ...cur };
  for (const k of ['studioName', 'monogram', 'heroTitle', 'heroHighlight', 'heroSubtitle']) {
    const v = str(body[k], k === 'monogram' ? 4 : k === 'heroSubtitle' ? 240 : 80);
    if (v !== undefined) next[k] = v || DEFAULT_SETTINGS[k];
  }
  if (['dark', 'light'].includes(body.theme)) next.theme = body.theme;
  if (['sharp', 'soft', 'round'].includes(body.radius)) next.radius = body.radius;
  if (['classic', 'modern', 'bold'].includes(body.font)) next.font = body.font;
  if (HEX.test(body.accentBarber || '')) next.accentBarber = body.accentBarber;
  if (HEX.test(body.accentTattoo || '')) next.accentTattoo = body.accentTattoo;
  if (body.categories && typeof body.categories === 'object') {
    next.categories = { barber: body.categories.barber !== false, tattoo: body.categories.tattoo !== false };
    if (!next.categories.barber && !next.categories.tattoo) throw new HttpError(400, 'Mantenha ao menos uma categoria ativa');
  }
  if (typeof body.tattooDepositNote === 'boolean') next.tattooDepositNote = body.tattooDepositNote;
  if (body.cancelNoticeHours !== undefined) {
    const n = Number(body.cancelNoticeHours);
    if (!(n >= 0 && n <= 168)) throw new HttpError(400, 'Antecedência para cancelar: 0 a 168 horas');
    next.cancelNoticeHours = n;
  }
  if (typeof body.requireMfaPrivileged === 'boolean') {
    requirePerm(ctx, 'staff.manage'); // só o proprietário muda a política de segurança
    if (body.requireMfaPrivileged && !ctx.user.totp_enabled) throw new HttpError(400, 'Ative a verificação em duas etapas na sua conta antes de exigi-la da equipe');
    next.requireMfaPrivileged = body.requireMfaPrivileged;
  }
  if (body.defaultCommission !== undefined) {
    requirePerm(ctx, 'commissions.manage');
    const n = Number(body.defaultCommission);
    if (!(n >= 0 && n <= 100)) throw new HttpError(400, 'Comissão padrão deve estar entre 0 e 100%');
    next.defaultCommission = n;
  }
  saveSettings(ctx.est.id, next);
  if (next.studioName !== cur.studioName) db.prepare('UPDATE establishments SET name = ? WHERE id = ?').run(next.studioName, ctx.est.id);
  const changed = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(cur[k]));
  audit(ctx, 'settings.updated', null, { changed });
  broadcast({ type: 'settings' }, ctx.est.id);
  broadcast({ type: 'bookings' }, ctx.est.id);
  return next;
}

function validateService(body, partial) {
  const out = {};
  if (body.name !== undefined || !partial) { out.name = str(body.name, 80); if (!out.name) throw new HttpError(400, 'Nome obrigatório'); }
  if (body.description !== undefined) out.description = str(body.description, 240) || '';
  if (body.badge !== undefined) out.badge = str(body.badge, 20) || null;
  if (body.price !== undefined || !partial) {
    out.price = Math.round(Number(body.price) * 100) / 100;
    if (!(out.price >= 0 && out.price <= 100000)) throw new HttpError(400, 'Preço inválido');
  }
  if (body.duration !== undefined || !partial) {
    out.duration = Number(body.duration);
    if (!(out.duration >= 15 && out.duration <= 600 && out.duration % 15 === 0)) throw new HttpError(400, 'Duração deve ser múltipla de 15 min (15 a 600)');
  }
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  if (body.recurrence !== undefined) out.recurrence = body.recurrence === 'sporadic' ? 'sporadic' : 'recurring';
  if (body.expectedDays !== undefined) {
    out.expected_days = body.expectedDays === null || body.expectedDays === '' ? null : Number(body.expectedDays);
    if (out.expected_days !== null && !(out.expected_days >= 1 && out.expected_days <= 730)) throw new HttpError(400, 'Frequência esperada: 1 a 730 dias');
  }
  if (!partial) {
    if (!['barber', 'tattoo'].includes(body.category)) throw new HttpError(400, 'Categoria inválida');
    out.category = body.category;
  }
  return out;
}

export function updateService(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const before = db.prepare('SELECT * FROM services WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!before) throw new HttpError(404, 'Serviço não encontrado');
  const fields = validateService(body, true);
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE services SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND establishment_id = ?`).run(...keys.map((k) => fields[k]), id, ctx.est.id);
  audit(ctx, 'service.updated', id, { fields: keys, ...(fields.price !== undefined ? { priceFrom: before.price, priceTo: fields.price } : {}) });
  broadcast({ type: 'catalog' }, ctx.est.id);
  broadcast({ type: 'bookings' }, ctx.est.id);
  return getServices(ctx.est.id, true).find((s) => s.id === id);
}

export function createService(ctx, body) {
  requirePerm(ctx, 'catalog.manage');
  const f = validateService(body, false);
  const id = uid('s_');
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM services WHERE establishment_id = ?').get(ctx.est.id).n;
  db.prepare('INSERT INTO services (id, establishment_id, category, name, duration, price, description, badge, sort, recurrence, expected_days) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, ctx.est.id, f.category, f.name, f.duration, f.price, f.description || '', f.badge || null, sort,
      f.recurrence || (f.category === 'tattoo' ? 'sporadic' : 'recurring'), f.expected_days ?? (f.category === 'tattoo' ? null : 21));
  audit(ctx, 'service.created', id, { name: f.name });
  broadcast({ type: 'catalog' }, ctx.est.id);
  return getServices(ctx.est.id, true).find((s) => s.id === id);
}

export function createPro(ctx, body) {
  requirePerm(ctx, 'catalog.manage');
  const name = str(body.name, 80);
  if (!name || name.length < 2) throw new HttpError(400, 'Nome obrigatório');
  if (!['barber', 'tattoo'].includes(body.category)) throw new HttpError(400, 'Categoria inválida');
  const id = uid('p_');
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM professionals WHERE establishment_id = ?').get(ctx.est.id).n;
  db.prepare('INSERT INTO professionals (id, establishment_id, name, category, title, hours, slot_step, hue, sort) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, ctx.est.id, name, body.category, str(body.title, 60) || '', JSON.stringify(body.category === 'tattoo' ? TATTOO_HOURS : BARBER_HOURS),
      body.category === 'tattoo' ? 60 : 30, Math.floor(Math.random() * 360), sort);
  audit(ctx, 'professional.created', id, { name });
  broadcast({ type: 'catalog' }, ctx.est.id);
  return getPros(ctx.est.id, true).find((p) => p.id === id);
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export function updatePro(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const pro = db.prepare('SELECT * FROM professionals WHERE id = ? AND establishment_id = ?').get(id, ctx.est.id);
  if (!pro) throw new HttpError(404, 'Profissional não encontrado');
  const fields = {};
  if (body.name !== undefined) { fields.name = str(body.name, 80); if (!fields.name) throw new HttpError(400, 'Nome obrigatório'); }
  if (body.title !== undefined) fields.title = str(body.title, 60) || '';
  if (body.active !== undefined) fields.active = body.active ? 1 : 0;
  if (body.specialties !== undefined) fields.specialties = JSON.stringify((Array.isArray(body.specialties) ? body.specialties : []).map((s) => str(s, 30)).filter(Boolean).slice(0, 6));
  if (body.hours !== undefined) {
    const h = {};
    for (let d = 0; d < 7; d++) {
      const v = body.hours[d];
      if (!v) { h[d] = null; continue; }
      if (!TIME.test(v[0]) || !TIME.test(v[1]) || v[0] >= v[1]) throw new HttpError(400, 'Horário de funcionamento inválido');
      h[d] = [v[0], v[1]];
    }
    fields.hours = JSON.stringify(h);
  }
  if (body.slotStep !== undefined) {
    if (![15, 30, 45, 60].includes(Number(body.slotStep))) throw new HttpError(400, 'Intervalo da grade: 15, 30, 45 ou 60 min');
    fields.slot_step = Number(body.slotStep);
  }
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE professionals SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND establishment_id = ?`).run(...keys.map((k) => fields[k]), id, ctx.est.id);
  audit(ctx, 'professional.updated', id, { fields: keys });
  broadcast({ type: 'catalog' }, ctx.est.id);
  return getPros(ctx.est.id, true).find((p) => p.id === id);
}

/** rules: [{ proId, serviceId ('*' = padrão), percent (null = remove a regra) }] */
export function saveCommissions(ctx, body) {
  requirePerm(ctx, 'commissions.manage');
  const rules = Array.isArray(body.rules) ? body.rules : [];
  const pros = new Set(getPros(ctx.est.id, true).map((p) => p.id));
  const svcs = new Set(getServices(ctx.est.id, true).map((s) => s.id));
  tx(() => {
    for (const r of rules) {
      if (!pros.has(r.proId) || !(r.serviceId === '*' || svcs.has(r.serviceId))) throw new HttpError(400, 'Regra de comissão inválida');
      if (r.percent === null || r.percent === '') {
        db.prepare('DELETE FROM commission_rules WHERE pro_id = ? AND service_id = ?').run(r.proId, r.serviceId);
        continue;
      }
      const n = Number(r.percent);
      if (!(n >= 0 && n <= 100)) throw new HttpError(400, 'Comissão deve estar entre 0 e 100%');
      db.prepare('INSERT INTO commission_rules (pro_id, service_id, percent) VALUES (?,?,?) ON CONFLICT(pro_id, service_id) DO UPDATE SET percent = excluded.percent')
        .run(r.proId, r.serviceId, n);
    }
  });
  audit(ctx, 'commissions.updated', null, { count: rules.length });
  broadcast({ type: 'bookings' }, ctx.est.id);
  return catalogData(ctx).rules;
}
