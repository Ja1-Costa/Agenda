// Administração da PLATAFORMA (SaaS): cria estabelecimentos e convida o proprietário.
// Não lê dados de clientes nem agendas dos estabelecimentos — só metadados agregados.
import { audit } from './audit.js';
import { eq } from './auth.js';
import { config } from './config.js';
import { db, token, uid } from './db.js';
import { DEFAULT_TEMPLATES } from './defaults.js';
import { authUrl, exchangeCode, upsertGoogleUser } from './google.js';
import { HttpError } from './http-error.js';
import { limit } from './ratelimit.js';
import { appendCookie, cookie, createSession, destroySession, parseCookies, readSession } from './sessions.js';
import { createInvite } from './staff-auth.js';
import { platformOrigin, siteOrigin } from './tenancy.js';

const states = new Map();
const OAUTH_COOKIE = { name: 'nt_platform_oauth', path: '/api/plataforma/auth', sameSite: 'Lax' };
const ip = (req) => (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
const isPlatformAdmin = (user) => Boolean(db.prepare('SELECT 1 FROM platform_admins WHERE user_id = ?').get(user.id))
  || config.platformAdminEmails.includes(user.email.toLowerCase());

export function platformContext(req) {
  const s = readSession(req, 'platform');
  if (!s || !isPlatformAdmin(s.user)) throw new HttpError(401, 'Entre como administrador da plataforma', { code: 'login_required' });
  return { user: s.user, session: s.session, kind: 'platform', ip: ip(req) };
}

const callbackUrl = () => `${platformOrigin()}/api/plataforma/auth/google/callback`;
export function googleStart(req, res) {
  if (!config.googleEnabled) throw new HttpError(404, 'Login com Google não configurado');
  limit(`plat-oauth:${ip(req)}`, 10, 60_000);
  const state = token(24), nonce = token(18);
  states.set(state, { nonce, exp: Date.now() + 600_000 });
  appendCookie(res, cookie(OAUTH_COOKIE.name, nonce, 600, OAUTH_COOKIE));
  res.writeHead(302, { Location: authUrl(state, callbackUrl()) }).end();
}
export async function googleCallback(req, res, query) {
  const st = states.get(query.get('state') || '');
  states.delete(query.get('state') || '');
  const home = config.rootDomain ? `${platformOrigin()}/` : `${config.baseUrl}/plataforma/`;
  if (!st || st.exp < Date.now() || !eq(parseCookies(req)[OAUTH_COOKIE.name], st.nonce)) throw new HttpError(400, 'Sessão de login inválida');
  const tokens = await exchangeCode(query.get('code'), callbackUrl());
  const { user, error } = upsertGoogleUser(tokens);
  if (error) throw new HttpError(403, error);
  if (!isPlatformAdmin(user)) { audit({ user, kind: 'platform', ip: ip(req) }, 'platform.login.denied', user.email); res.writeHead(302, { Location: `${home}?erro=sem_acesso` }).end(); return; }
  createSession(req, res, { kind: 'platform', userId: user.id });
  audit({ user, kind: 'platform', ip: ip(req) }, 'platform.login', user.email);
  res.writeHead(302, { Location: home }).end();
}

export function demoLogin(req, res) {
  if (!config.demoMode) throw new HttpError(404, 'Indisponível');
  const user = db.prepare('SELECT u.* FROM users u JOIN platform_admins p ON p.user_id = u.id WHERE u.demo = 1 LIMIT 1').get();
  if (!user) throw new HttpError(404, 'Sem conta de demonstração');
  createSession(req, res, { kind: 'platform', userId: user.id });
  return { ok: true };
}
export const logout = (req, res) => { destroySession(req, res, 'platform'); return { ok: true }; };

export function listEstablishments() {
  return db.prepare(`SELECT e.*,
      (SELECT COUNT(*) FROM memberships m WHERE m.establishment_id = e.id AND m.status = 'active') AS staff,
      (SELECT COUNT(*) FROM professionals p WHERE p.establishment_id = e.id AND p.active = 1) AS pros,
      (SELECT COUNT(*) FROM bookings b WHERE b.establishment_id = e.id AND b.created_at > ?) AS bookings30
    FROM establishments e ORDER BY e.created_at DESC`).all(Date.now() - 30 * 86400_000)
    .map((e) => ({ ...e, url: siteOrigin(e) }));
}

const RESERVED = new Set(['painel', 'plataforma', 'entrar', 'www', 'api', 'admin', 'app', 'static']);
export function createEstablishment(ctx, body) {
  const slug = String(body.slug || '').trim().toLowerCase();
  const name = String(body.name || '').trim().slice(0, 80);
  const email = String(body.ownerEmail || '').trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug) || RESERVED.has(slug)) throw new HttpError(400, 'Endereço inválido: use 3 a 40 letras minúsculas, números ou hífen');
  if (name.length < 2) throw new HttpError(400, 'Informe o nome');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail do proprietário inválido');
  if (db.prepare('SELECT 1 FROM establishments WHERE slug = ?').get(slug)) throw new HttpError(400, 'Este endereço já está em uso');
  const id = uid('est_');
  const now = Date.now();
  db.prepare('INSERT INTO establishments (id, slug, name, created_at) VALUES (?,?,?,?)').run(id, slug, name, now);
  db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'app', ?)").run(id, JSON.stringify({ studioName: name, monogram: name.replace(/[^A-Za-zÀ-ú ]/g, '').split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase() || 'AG' }));
  DEFAULT_TEMPLATES.forEach((t, i) => db.prepare('INSERT INTO message_templates (id, establishment_id, reason, name, body, sort, updated_at) VALUES (?,?,?,?,?,?,?)').run(uid('t_'), id, t.reason, t.name, t.body, i, now));
  const inv = createInvite(ctx, { establishmentId: id, email, role: 'owner' });
  audit({ ...ctx, establishmentId: id }, 'platform.establishment.created', slug, { ownerEmail: email });
  return { id, slug, url: siteOrigin({ slug }), inviteUrl: inv.url };
}

export function setStatus(ctx, id, status) {
  if (!['active', 'suspended'].includes(status)) throw new HttpError(400, 'Status inválido');
  const r = db.prepare('UPDATE establishments SET status = ? WHERE id = ?').run(status, id);
  if (!r.changes) throw new HttpError(404, 'Estabelecimento não encontrado');
  if (status === 'suspended') db.prepare("DELETE FROM sessions WHERE establishment_id = ? AND kind IN ('staff','site')").run(id);
  audit({ ...ctx, establishmentId: id }, `platform.establishment.${status}`, id);
  return { ok: true };
}

export function inviteOwner(ctx, id, email) {
  if (!db.prepare('SELECT 1 FROM establishments WHERE id = ?').get(id)) throw new HttpError(404, 'Estabelecimento não encontrado');
  if (!/^\S+@\S+\.\S+$/.test(String(email || ''))) throw new HttpError(400, 'E-mail inválido');
  const inv = createInvite(ctx, { establishmentId: id, email: String(email).toLowerCase(), role: 'owner' });
  audit({ ...ctx, establishmentId: id }, 'platform.owner_invited', email);
  return { inviteUrl: inv.url };
}
