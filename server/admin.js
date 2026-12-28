// Rotas do administrador: aparência, serviços, equipe e tabela de comissões.
import { refreshRoles } from './auth.js';
import { config } from './config.js';
import { db, DEFAULT_SETTINGS, getPros, getServices, getSettings, saveSettings, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';

export function requireAdmin(user) {
  if (user?.role !== 'admin') throw new HttpError(403, 'Apenas administradores');
}

export function adminData() {
  return {
    settings: getSettings(),
    professionals: getPros(true),
    services: getServices(true),
    rules: db.prepare('SELECT pro_id AS proId, service_id AS serviceId, percent FROM commission_rules').all(),
    users: db.prepare(`SELECT id, name, email, role, pro_id AS proId, (refresh_token IS NOT NULL) AS linked, demo
      FROM users ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'professional' THEN 1 ELSE 2 END, name`).all()
      .map((u) => ({ ...u, linked: Boolean(u.linked) && config.googleEnabled, demo: Boolean(u.demo) })),
    adminEmails: config.adminEmails,
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

export function updateSettings(body) {
  const cur = getSettings();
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
  if (body.defaultCommission !== undefined) {
    const n = Number(body.defaultCommission);
    if (!(n >= 0 && n <= 100)) throw new HttpError(400, 'Comissão padrão deve estar entre 0 e 100%');
    next.defaultCommission = n;
  }
  if (typeof body.tattooDepositNote === 'boolean') next.tattooDepositNote = body.tattooDepositNote;
  saveSettings(next);
  broadcast({ type: 'settings' });
  broadcast({ type: 'bookings' });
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
  if (!partial) {
    if (!['barber', 'tattoo'].includes(body.category)) throw new HttpError(400, 'Categoria inválida');
    out.category = body.category;
  }
  return out;
}

export function updateService(id, body) {
  if (!db.prepare('SELECT 1 FROM services WHERE id = ?').get(id)) throw new HttpError(404, 'Serviço não encontrado');
  const fields = validateService(body, true);
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE services SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  broadcast({ type: 'catalog' });
  broadcast({ type: 'bookings' });
  return getServices(true).find((s) => s.id === id);
}

export function createService(body) {
  const f = validateService(body, false);
  const id = uid('s_');
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM services').get().n;
  db.prepare('INSERT INTO services (id, category, name, duration, price, description, badge, sort) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, f.category, f.name, f.duration, f.price, f.description || '', f.badge || null, sort);
  broadcast({ type: 'catalog' });
  return getServices(true).find((s) => s.id === id);
}

export function updatePro(id, body) {
  const pro = db.prepare('SELECT * FROM professionals WHERE id = ?').get(id);
  if (!pro) throw new HttpError(404, 'Profissional não encontrado');
  const fields = {};
  if (body.name !== undefined) { fields.name = str(body.name, 80); if (!fields.name) throw new HttpError(400, 'Nome obrigatório'); }
  if (body.title !== undefined) fields.title = str(body.title, 60) || '';
  if (body.email !== undefined) {
    const email = str(body.email, 120)?.toLowerCase() || null;
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail inválido');
    if (email && db.prepare('SELECT 1 FROM professionals WHERE email = ? COLLATE NOCASE AND id <> ?').get(email, id)) throw new HttpError(400, 'E-mail já usado por outro profissional');
    fields.email = email;
  }
  if (body.active !== undefined) fields.active = body.active ? 1 : 0;
  const keys = Object.keys(fields);
  if (keys.length) db.prepare(`UPDATE professionals SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  refreshRoles();
  broadcast({ type: 'catalog' });
  return getPros(true).find((p) => p.id === id);
}

/** rules: [{ proId, serviceId ('*' = padrão), percent (null = remove a regra) }] */
export function saveCommissions(body) {
  const rules = Array.isArray(body.rules) ? body.rules : [];
  const pros = new Set(getPros(true).map((p) => p.id));
  const svcs = new Set(getServices(true).map((s) => s.id));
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
  broadcast({ type: 'bookings' });
  return adminData().rules;
}

export function setUserRole(actor, id, body) {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw new HttpError(404, 'Usuário não encontrado');
  if (!['admin', 'client'].includes(body.role)) throw new HttpError(400, 'Use admin ou client (profissionais são definidos pelo e-mail na equipe)');
  if (u.id === actor.id && body.role !== 'admin') throw new HttpError(400, 'Você não pode remover seu próprio acesso de administrador');
  const pro = db.prepare('SELECT id FROM professionals WHERE email = ? COLLATE NOCASE AND active = 1').get(u.email);
  const role = body.role === 'admin' ? 'admin' : pro ? 'professional' : 'client';
  db.prepare('UPDATE users SET role = ?, pro_id = ? WHERE id = ?').run(role, pro?.id || null, id);
  return { ok: true };
}
