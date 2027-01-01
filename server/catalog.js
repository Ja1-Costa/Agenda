// Cadastros: categorias, serviços, produtos, colaboradores, acessos da equipe e dados do estabelecimento.
// Nada é excluído: registros saem do ar com "inativo", e o histórico de atendimentos continua íntegro.
import { audit } from './audit.js';
import { db, EST, getCategories, getPros, getServices, getSettings, markSetup, saveSettings, tx, uid } from './db.js';
import { DEFAULT_HOURS } from './defaults.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';
import { imageExists } from './media.js';
import { requirePerm, ROLES } from './permissions.js';
import { normalizePhone } from './phone.js';
import { revokeSessions } from './sessions.js';
import { dayKey, toMin } from './time.js';
import { parse, v } from './validate.js';

const changed = () => { broadcast({ type: 'catalog' }); };
const fieldError = (field, message, status = 400) => new HttpError(status, message, { code: 'validation', fields: { [field]: message } });
const price = v.number(0, 100_000, { message: 'Informe um preço válido (0 ou mais)' });
const image = () => (x) => (x === null || x === '' ? { value: null } : typeof x === 'string' && imageExists(x) ? { value: x } : { error: 'Imagem não encontrada. Envie de novo.' });
const shift = (x) => (Array.isArray(x) && x.length === 2 && x.every((t) => !v.time()(t).error) && toMin(x[0]) < toMin(x[1]) && x.every((t) => toMin(t) % 15 === 0) ? { value: [x[0], x[1]] } : { error: 'O horário final precisa ser depois do inicial, de 15 em 15 minutos' });
const week = (x) => {
  if (x === null || typeof x !== 'object' || Array.isArray(x)) return { error: 'Horário de trabalho inválido' };
  const out = {};
  for (let d = 0; d < 7; d++) {
    if (x[d] === null || x[d] === undefined) { out[d] = null; continue; }
    const r = shift(x[d]);
    if (r.error) return r;
    out[d] = r.value;
  }
  return { value: out };
};
const setRow = (table, id, patch) => {
  const keys = Object.keys(patch);
  if (keys.length) db.prepare(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND establishment_id = ?`).run(...keys.map((k) => patch[k]), id, EST);
};
const nextSort = (table) => db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM ${table} WHERE establishment_id = ?`).get(EST).n;
const mustExist = (table, id, message) => { const r = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND establishment_id = ?`).get(id, EST); if (!r) throw new HttpError(404, message); return r; };

/* ───────────── O que o cliente vê ───────────── */
/** Regra única do catálogo público: categoria ativa, serviço ativo e alguém ativo que o realiza. */
export function publicOffer() {
  const cats = getCategories(EST, 'service').filter((c) => c.active), ids = new Set(cats.map((c) => c.id)), pros = getPros(EST);
  const services = getServices(EST).filter((x) => ids.has(x.category_id) && pros.some((p) => p.services.includes(x.id)));
  return { categories: cats.filter((c) => services.some((x) => x.category_id === c.id)), services, pros: pros.filter((p) => p.services.some((x) => services.some((s) => s.id === x))) };
}

/* ───────────── Leitura para a equipe ───────────── */
export function staffCatalog(ctx) {
  const s = getSettings(EST);
  const full = ctx.perms.has('catalog.manage');
  return {
    settings: { name: s.name, logo: s.logo, brandColor: s.brandColor, ...(ctx.perms.has('settings.manage') ? s : {}) },
    categories: getCategories(EST, 'service'),
    services: getServices(EST, true).map(({ establishment_id, ...x }) => x),
    pros: getPros(EST, true).map(({ establishment_id, ...p }) => (full ? p : { id: p.id, name: p.name, title: p.title, photo: p.photo, active: p.active, services: p.services, hours: p.hours, breaks: p.breaks })),
  };
}

/* ───────────── Categorias ───────────── */
export function listCategories(ctx, kind) { requirePerm(ctx, 'catalog.manage'); return getCategories(EST, kind === 'product' ? 'product' : 'service'); }
export function saveCategory(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const f = parse(body, { kind: v.oneOf(['service', 'product']), name: v.text(40, { min: 2, label: 'Nome' }), active: v.bool() }, { required: id ? [] : ['kind', 'name'] });
  const kind = id ? mustExist('categories', id, 'Categoria não encontrada').kind : f.kind;
  if (f.name && getCategories(EST, kind).some((c) => c.id !== id && c.name.toLowerCase() === f.name.toLowerCase())) throw fieldError('name', 'Já existe uma categoria com este nome');
  if (!id) {
    id = uid('cat_');
    db.prepare('INSERT INTO categories (id, establishment_id, kind, name, sort) VALUES (?,?,?,?,?)').run(id, EST, kind, f.name, nextSort('categories'));
  }
  const patch = {};
  if (f.name) patch.name = f.name;
  if ('active' in f) patch.active = f.active ? 1 : 0;
  setRow('categories', id, patch);
  audit(ctx, 'category.saved', id, patch);
  changed();
  return getCategories(EST, kind).find((c) => c.id === id);
}

/* ───────────── Serviços ───────────── */
export function saveService(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const f = parse(body, {
    name: v.text(80, { min: 2, label: 'Nome' }), description: v.text(300), categoryId: v.id(), price,
    duration: (x) => (Number.isInteger(x) && x >= 15 && x <= 600 && x % 15 === 0 ? { value: x } : { error: 'Escolha uma duração de 15 em 15 minutos' }),
    expectedDays: v.nullable(v.int(1, 730, 'Use de 1 a 730 dias, ou deixe em branco')), active: v.bool(), pros: v.list(v.id(), 200),
  }, { required: id ? [] : ['name', 'categoryId', 'price', 'duration'] });
  const before = id && mustExist('services', id, 'Serviço não encontrado');
  if (f.categoryId && !getCategories(EST, 'service').some((c) => c.id === f.categoryId)) throw fieldError('categoryId', 'Escolha uma categoria');
  const known = new Set(getPros(EST, true).map((p) => p.id));
  if (f.pros?.some((p) => !known.has(p))) throw fieldError('pros', 'Colaborador não encontrado');
  tx(() => {
    if (!id) {
      id = uid('s_');
      db.prepare('INSERT INTO services (id, establishment_id, category_id, name, duration, price, sort) VALUES (?,?,?,?,?,?,?)').run(id, EST, f.categoryId, f.name, f.duration, f.price, nextSort('services'));
    }
    const map = { name: 'name', description: 'description', categoryId: 'category_id', price: 'price', duration: 'duration', expectedDays: 'expected_days' };
    const patch = Object.fromEntries(Object.entries(map).filter(([k]) => k in f).map(([k, col]) => [col, f[k]]));
    if ('active' in f) patch.active = f.active ? 1 : 0;
    setRow('services', id, patch);
    if (f.pros) {
      db.prepare('DELETE FROM professional_services WHERE service_id = ?').run(id);
      for (const p of new Set(f.pros)) db.prepare('INSERT INTO professional_services (pro_id, service_id) VALUES (?,?)').run(p, id);
    }
  });
  audit(ctx, before ? 'service.updated' : 'service.created', id, { fields: Object.keys(f), ...(before && 'price' in f && f.price !== before.price ? { priceFrom: before.price, priceTo: f.price } : {}) });
  changed();
  return { id };
}

/* ───────────── Produtos (vitrine; sem estoque) ───────────── */
const product = (r) => ({ id: r.id, name: r.name, description: r.description, categoryId: r.category_id, photo: r.photo, price: r.price, active: !!r.active, withBooking: !!r.with_booking });
export const publicProducts = () => {
  const off = new Set(getCategories(EST, 'product').filter((c) => !c.active).map((c) => c.id));
  return db.prepare('SELECT * FROM products WHERE establishment_id = ? AND active = 1 ORDER BY sort, name').all(EST).map(product).filter((p) => !off.has(p.categoryId));
};
export function listProducts(ctx) {
  requirePerm(ctx, 'catalog.manage');
  return { categories: getCategories(EST, 'product'), products: db.prepare('SELECT * FROM products WHERE establishment_id = ? ORDER BY sort, name').all(EST).map(product) };
}
export function saveProduct(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const f = parse(body, { name: v.text(80, { min: 2, label: 'Nome' }), description: v.text(400), categoryId: v.nullable(v.id()), photo: image(), price, active: v.bool(), withBooking: v.bool() }, { required: id ? [] : ['name', 'price'] });
  if (id) mustExist('products', id, 'Produto não encontrado');
  if (f.categoryId && !getCategories(EST, 'product').some((c) => c.id === f.categoryId)) throw fieldError('categoryId', 'Escolha uma categoria');
  const created = !id;
  if (created) {
    id = uid('pr_');
    db.prepare('INSERT INTO products (id, establishment_id, name, price, sort, created_at) VALUES (?,?,?,?,?,?)').run(id, EST, f.name, f.price, nextSort('products'), Date.now());
  }
  const map = { name: 'name', description: 'description', categoryId: 'category_id', photo: 'photo', price: 'price' };
  const patch = Object.fromEntries(Object.entries(map).filter(([k]) => k in f).map(([k, col]) => [col, f[k]]));
  if ('active' in f) patch.active = f.active ? 1 : 0;
  if ('withBooking' in f) patch.with_booking = f.withBooking ? 1 : 0;
  setRow('products', id, patch);
  audit(ctx, created ? 'product.created' : 'product.updated', id, { fields: Object.keys(f) });
  changed();
  return { id };
}

/* ───────────── Colaboradores ───────────── */
export function listPros(ctx) {
  requirePerm(ctx, 'catalog.manage');
  const today = dayKey(new Date());
  const accounts = new Map(db.prepare('SELECT s.pro_id, s.email, s.active, s.role, u.last_login_at, u.calendar_status FROM staff s LEFT JOIN users u ON u.id = s.user_id WHERE s.establishment_id = ? AND s.pro_id IS NOT NULL').all(EST).map((r) => [r.pro_id, r]));
  const rules = db.prepare('SELECT * FROM commission_rules').all();
  const seePct = ctx.perms.has('commissions.manage');
  return getPros(EST, true).map(({ establishment_id, ...p }) => {
    const a = accounts.get(p.id);
    return {
      ...p, email: a?.email || '', role: a?.role || null, lastLoginAt: a?.last_login_at || null, calendar: a?.calendar_status || 'none', canLogin: Boolean(a?.active),
      timeOff: db.prepare('SELECT id, date_from AS "from", date_to AS "to", reason FROM time_off WHERE pro_id = ? AND date_to >= ? ORDER BY date_from').all(p.id, today),
      ...(seePct ? { commission: rules.find((r) => r.pro_id === p.id && r.service_id === '*')?.percent ?? null, commissions: Object.fromEntries(rules.filter((r) => r.pro_id === p.id && r.service_id !== '*').map((r) => [r.service_id, r.percent])) } : {}),
    };
  });
}

export function savePro(ctx, id, body) {
  requirePerm(ctx, 'catalog.manage');
  const percent = v.nullable(v.number(0, 100, { message: 'Comissão de 0 a 100%' }));
  const f = parse(body, {
    name: v.text(80, { min: 2, label: 'Nome' }), title: v.text(60, { label: 'Especialidade' }), bio: v.text(400, { label: 'Descrição' }), photo: image(), email: v.nullable(v.email()),
    services: v.list(v.id(), 500), hours: week, breaks: v.list(shift, 6), slotStep: v.oneOf([15, 30, 45, 60]), active: v.bool(),
    timeOff: v.list((x) => {
      try { const t = parse(x, { from: v.date(), to: v.date(), reason: v.text(80) }, { required: ['from', 'to'] }); return t.to < t.from ? { error: 'O fim da ausência é antes do início' } : { value: t }; } catch (e) { return { error: e.message }; }
    }, 60),
    commission: percent, commissions: (x) => {
      if (x === null || typeof x !== 'object' || Array.isArray(x)) return { error: 'Comissões inválidas' };
      const out = {};
      for (const [k, val] of Object.entries(x)) { const r = percent(val); if (r.error) return r; out[k] = r.value; }
      return { value: out };
    },
  }, { required: id ? [] : ['name'] });
  if ('commission' in f || 'commissions' in f) requirePerm(ctx, 'commissions.manage');
  const before = id && mustExist('professionals', id, 'Colaborador não encontrado');
  const known = new Set(getServices(EST, true).map((s) => s.id));
  if (f.services?.some((s) => !known.has(s)) || Object.keys(f.commissions || {}).some((s) => !known.has(s))) throw fieldError('services', 'Serviço não encontrado');
  let revoke = null;
  tx(() => {
    if (!id) {
      id = uid('p_');
      db.prepare('INSERT INTO professionals (id, establishment_id, name, hours, sort) VALUES (?,?,?,?,?)').run(id, EST, f.name, JSON.stringify(f.hours || getSettings(EST).hours || DEFAULT_HOURS), nextSort('professionals'));
    }
    const patch = {};
    for (const k of ['name', 'title', 'bio', 'photo']) if (k in f) patch[k] = f[k];
    for (const k of ['hours', 'breaks']) if (k in f) patch[k] = JSON.stringify(f[k]);
    if ('slotStep' in f) patch.slot_step = f.slotStep;
    if ('active' in f) patch.active = f.active ? 1 : 0;
    setRow('professionals', id, patch);
    if (f.services) {
      db.prepare('DELETE FROM professional_services WHERE pro_id = ?').run(id);
      for (const s of new Set(f.services)) db.prepare('INSERT INTO professional_services (pro_id, service_id) VALUES (?,?)').run(id, s);
    }
    if (f.timeOff) {
      db.prepare('DELETE FROM time_off WHERE pro_id = ? AND date_to >= ?').run(id, dayKey(new Date()));
      for (const t of f.timeOff) db.prepare('INSERT INTO time_off (id, establishment_id, pro_id, date_from, date_to, reason, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(uid('off_'), EST, id, t.from, t.to, t.reason || '', ctx.user.id, Date.now());
    }
    const setRule = (service, pct) => {
      if (pct === null) db.prepare('DELETE FROM commission_rules WHERE pro_id = ? AND service_id = ?').run(id, service);
      else db.prepare('INSERT INTO commission_rules (pro_id, service_id, percent) VALUES (?,?,?) ON CONFLICT(pro_id, service_id) DO UPDATE SET percent = excluded.percent').run(id, service, pct);
    };
    if ('commission' in f) setRule('*', f.commission);
    for (const [s, pct] of Object.entries(f.commissions || {})) setRule(s, pct);
    if ('email' in f) revoke = linkEmail(ctx, id, f.email);
    // Inativo não entra mais; o administrador que também atende mantém o próprio acesso
    if ('active' in f) {
      db.prepare("UPDATE staff SET active = ? WHERE pro_id = ? AND role = 'professional'").run(f.active ? 1 : 0, id);
      if (!f.active) revoke ||= db.prepare("SELECT user_id FROM staff WHERE pro_id = ? AND role = 'professional'").get(id)?.user_id;
    }
  });
  if (revoke) revokeSessions({ userId: revoke, kind: 'staff' });
  audit(ctx, before ? 'professional.updated' : 'professional.created', id, { fields: Object.keys(f) });
  changed();
  broadcast({ type: 'bookings', proId: id });
  // Atendimentos futuros que ficaram fora do novo expediente continuam marcados: a equipe precisa saber
  const future = 'active' in f || f.hours || f.timeOff || f.breaks ? conflicts(id) : 0;
  return { id, conflicts: future };
}

/** Liga o e-mail Google ao colaborador. Quem já é administrador passa a ter também uma agenda própria. */
function linkEmail(ctx, proId, email) {
  const current = db.prepare('SELECT * FROM staff WHERE pro_id = ?').get(proId);
  if ((current?.email || null) === (email?.toLowerCase() || null)) return null;
  const target = email && db.prepare('SELECT * FROM staff WHERE establishment_id = ? AND email = ?').get(EST, email);
  if (target?.pro_id && target.pro_id !== proId) throw fieldError('email', 'Este e-mail já é de outro colaborador', 409);
  let revoked = null;
  if (current) {
    if (current.role === 'professional') { db.prepare('DELETE FROM staff WHERE id = ?').run(current.id); revoked = current.user_id; }
    else db.prepare('UPDATE staff SET pro_id = NULL WHERE id = ?').run(current.id);
  }
  // Acesso administrativo desligado antes: volta só como colaborador
  if (target && !target.active && target.role !== 'owner') db.prepare("UPDATE staff SET pro_id = ?, role = 'professional', active = 1 WHERE id = ?").run(proId, target.id);
  else if (target) db.prepare('UPDATE staff SET pro_id = ? WHERE id = ?').run(proId, target.id);
  else if (email) db.prepare("INSERT INTO staff (id, establishment_id, email, role, pro_id, created_at, created_by) VALUES (?,?,?, 'professional', ?,?,?)").run(uid('st_'), EST, email, proId, Date.now(), ctx.user.id);
  audit(ctx, 'staff.email_changed', proId, { email });
  return revoked;
}

function conflicts(proId) {
  const p = getPros(EST, true).find((x) => x.id === proId);
  const off = db.prepare('SELECT date_from, date_to FROM time_off WHERE pro_id = ?').all(proId);
  return db.prepare("SELECT start, end FROM bookings WHERE pro_id = ? AND status = 'confirmed' AND start > ?").all(proId, Date.now()).filter((b) => {
    const s = new Date(b.start), h = p.hours[s.getDay()], k = dayKey(s), t = s.getHours() * 60 + s.getMinutes();
    return !p.active || !h || t < toMin(h[0]) || t + (b.end - b.start) / 60000 > toMin(h[1]) || off.some((o) => o.date_from <= k && k <= o.date_to);
  }).length;
}

/* ───────────── Acessos administrativos (gerente, recepção) ───────────── */
export function listAccess(ctx) {
  requirePerm(ctx, 'staff.manage');
  return db.prepare(`SELECT s.id, s.email, s.role, s.active, u.name, u.last_login_at AS lastLoginAt, s.pro_id AS proId, s.user_id = ? AS self FROM staff s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.establishment_id = ? AND s.role <> 'professional' ORDER BY s.active DESC, s.created_at`).all(ctx.user.id, EST).map((r) => ({ ...r, roleLabel: ROLES[r.role].label, active: !!r.active, self: !!r.self }));
}
/** Só o proprietário libera acessos; ninguém altera o próprio nem cria outro proprietário por aqui. */
export function saveAccess(ctx, id, body) {
  requirePerm(ctx, 'staff.manage');
  const f = parse(body, { email: v.email(), role: v.oneOf(['manager', 'receptionist', ...(id ? ['professional'] : [])], 'Escolha Gerente ou Recepção'), active: v.bool() }, { required: id ? [] : ['email', 'role'] });
  if (!id) {
    const same = db.prepare('SELECT * FROM staff WHERE establishment_id = ? AND email = ?').get(EST, f.email);
    if (same?.role === 'owner') throw fieldError('email', 'Este e-mail já é do proprietário', 409);
    if (same?.active && same.role !== 'professional') throw fieldError('email', 'Este e-mail já tem acesso', 409);
    if (same) db.prepare('UPDATE staff SET role = ?, active = 1 WHERE id = ?').run(f.role, same.id); // colaborador promovido mantém a agenda
    else db.prepare('INSERT INTO staff (id, establishment_id, email, role, created_at, created_by) VALUES (?,?,?,?,?,?)').run(uid('st_'), EST, f.email, f.role, Date.now(), ctx.user.id);
    audit(ctx, 'staff.granted', f.email, { role: f.role });
    return { ok: true };
  }
  const row = mustExist('staff', id, 'Acesso não encontrado');
  if (row.user_id === ctx.user.id) throw new HttpError(403, 'Você não pode alterar o seu próprio acesso');
  if (row.role === 'owner') throw new HttpError(403, 'O acesso do proprietário não pode ser alterado aqui');
  if (f.role === 'professional' && !row.pro_id) throw fieldError('role', 'Este e-mail não está ligado a um colaborador');
  if (f.role) db.prepare('UPDATE staff SET role = ? WHERE id = ?').run(f.role, id);
  if ('active' in f) db.prepare('UPDATE staff SET active = ? WHERE id = ?').run(f.active ? 1 : 0, id);
  if (row.user_id) revokeSessions({ userId: row.user_id, kind: 'staff' });
  audit(ctx, 'staff.changed', row.email, f);
  return { ok: true };
}

/* ───────────── Dados do estabelecimento ───────────── */
const handle = (hosts) => (x) => {
  const s = typeof x === 'string' ? x.trim() : '';
  if (!s) return { value: '' };
  if (/^@?[\w.]{2,40}$/.test(s)) return { value: `https://www.${hosts[0]}/${hosts[0] === 'tiktok.com' ? '@' : ''}${s.replace(/^@/, '')}` };
  const r = v.url()(s);
  return !r.error && hosts.some((h) => new URL(r.value).hostname.replace(/^www\./, '') === h) ? r : { error: `Informe o usuário ou o link do ${hosts[0]}` };
};
const optionalUrl = (x) => (x === '' ? { value: '' } : v.url()(x));

export function updateSettings(ctx, body) {
  requirePerm(ctx, 'settings.manage');
  const f = parse(body, {
    name: v.text(60, { min: 2, label: 'Nome' }), logo: image(), cover: image(), brandColor: v.color(), headline: v.text(80), about: v.text(400),
    phone: v.text(30), whatsapp: (x) => (x === '' ? { value: '' } : normalizePhone(x) ? { value: normalizePhone(x) } : { error: 'WhatsApp inválido. Use DDD + número.' }),
    email: (x) => (x === '' ? { value: '' } : v.email()(x)), address: v.text(160), city: v.text(80), mapUrl: optionalUrl,
    instagram: handle(['instagram.com']), facebook: handle(['facebook.com', 'fb.com']), tiktok: handle(['tiktok.com']), website: optionalUrl,
    hours: week, defaultCommission: v.number(0, 100, { message: 'Comissão de 0 a 100%' }), cancelNoticeHours: v.int(0, 168, 'Use de 0 a 168 horas'), maxUpcoming: v.int(0, 50, 'Use de 0 a 50'), requirePhone: v.bool(),
  });
  if ('defaultCommission' in f) requirePerm(ctx, 'commissions.manage');
  const cur = getSettings(EST);
  saveSettings(EST, { ...cur, ...f });
  for (const part of ['hours', 'brandColor']) if (part in f) markSetup(EST, part); // passou por esta parte da configuração inicial
  if (f.name) db.prepare('UPDATE establishments SET name = ? WHERE id = ?').run(f.name, EST);
  audit(ctx, 'settings.updated', null, { fields: Object.keys(f) });
  changed();
  return getSettings(EST);
}
