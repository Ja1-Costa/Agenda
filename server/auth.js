// Sessões, login com Google (que já vincula a agenda) e login de demonstração.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { db, uid } from './db.js';
import { authUrl, decodeIdToken, exchangeCode } from './google.js';
import { HttpError } from './http-error.js';

const SESSION_DAYS = 30;
const secure = config.baseUrl.startsWith('https://');

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, maxAgeSec) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export function currentUser(req) {
  const sid = parseCookies(req).sid;
  if (!sid) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?`).get(sid, Date.now());
  return row || null;
}

function startSession(res, userId) {
  const sid = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?,?,?)').run(sid, userId, Date.now() + SESSION_DAYS * 86400_000);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  res.setHeader('Set-Cookie', cookie('sid', sid, SESSION_DAYS * 86400));
}

export function logout(req, res) {
  const sid = parseCookies(req).sid;
  if (sid) db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  res.setHeader('Set-Cookie', cookie('sid', '', 0));
  return { ok: true };
}

/** Papel do usuário: e-mail de admin → admin; e-mail cadastrado num profissional → profissional; senão cliente. */
function resolveRole(email, current) {
  const pro = db.prepare('SELECT id FROM professionals WHERE email = ? COLLATE NOCASE AND active = 1').get(email);
  // admin por variável de ambiente ou promovido pelo painel
  if (config.adminEmails.includes(email.toLowerCase()) || current?.role === 'admin') return { role: 'admin', pro_id: pro?.id || null };
  if (pro) return { role: 'professional', pro_id: pro.id };
  return { role: 'client', pro_id: null };
}

/** Chamado quando o admin altera o e-mail de um profissional. */
export function refreshRoles() {
  for (const u of db.prepare('SELECT * FROM users').all()) {
    const { role, pro_id } = resolveRole(u.email, u);
    if (role !== u.role || pro_id !== u.pro_id) db.prepare('UPDATE users SET role = ?, pro_id = ? WHERE id = ?').run(role, pro_id, u.id);
  }
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, email: u.email, picture: u.picture, phone: u.phone,
    role: u.role, proId: u.pro_id, calendarLinked: Boolean(u.refresh_token) && config.googleEnabled,
    demo: Boolean(u.demo), prefs: JSON.parse(u.prefs || '{}'),
  };
}

const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-./#?=&%]*$/.test(n) ? n : '/');

/* ───────────── Google ───────────── */
export function googleStart(req, res, query) {
  if (!config.googleEnabled) throw new HttpError(404, 'Login com Google não configurado');
  const state = randomBytes(24).toString('base64url');
  const next = safeNext(query.get('next'));
  res.setHeader('Set-Cookie', cookie('oauth', `${state}|${next}`, 600));
  res.writeHead(302, { Location: authUrl(state) }).end();
}

export async function googleCallback(req, res, query) {
  const [state, next] = (parseCookies(req).oauth || '').split('|');
  const got = query.get('state') || '';
  const ok = state && got.length === state.length && timingSafeEqual(Buffer.from(got), Buffer.from(state));
  if (!ok) throw new HttpError(400, 'Sessão de login inválida. Tente de novo.');
  if (query.get('error')) { res.writeHead(302, { Location: `/?login=cancelled` }).end(); return; }

  const tokens = await exchangeCode(query.get('code'));
  const profile = decodeIdToken(tokens.id_token);
  if (!profile.email_verified) throw new HttpError(403, 'E-mail do Google não verificado.');
  const granted = (tokens.scope || '').includes('calendar.events');

  const existing = db.prepare('SELECT * FROM users WHERE google_sub = ? OR email = ? COLLATE NOCASE').get(profile.sub, profile.email);
  const { role, pro_id } = resolveRole(profile.email, existing);
  const now = Date.now();
  let userId;
  if (existing) {
    userId = existing.id;
    db.prepare(`UPDATE users SET google_sub = ?, name = ?, picture = ?, role = ?, pro_id = ?, access_token = ?, token_expiry = ?,
      refresh_token = COALESCE(?, refresh_token), calendar_linked = ?, demo = 0 WHERE id = ?`)
      .run(profile.sub, profile.name || existing.name, profile.picture || null, role, pro_id, tokens.access_token,
        now + tokens.expires_in * 1000, granted ? tokens.refresh_token || null : null, granted ? 1 : 0, userId);
  } else {
    userId = uid('u_');
    db.prepare(`INSERT INTO users (id, email, name, picture, role, pro_id, google_sub, refresh_token, access_token, token_expiry, calendar_linked, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(userId, profile.email, profile.name || profile.email, profile.picture || null, role, pro_id, profile.sub,
        granted ? tokens.refresh_token || null : null, tokens.access_token, now + tokens.expires_in * 1000, granted ? 1 : 0, now);
  }
  startSession(res, userId);
  res.setHeader('Set-Cookie', [res.getHeader('Set-Cookie'), cookie('oauth', '', 0)].flat());
  const sep = next.includes('?') ? '&' : '?';
  res.writeHead(302, { Location: granted ? next : `${next}${sep}calendar=denied` }).end();
}

/* ───────────── Demo ───────────── */
export function demoUsers() {
  if (!config.demoLogin) return [];
  return db.prepare("SELECT id, name, email, role, pro_id AS proId FROM users WHERE demo = 1 ORDER BY CASE role WHEN 'client' THEN 0 WHEN 'professional' THEN 1 ELSE 2 END, name").all();
}

export function demoLogin(res, body) {
  if (!config.demoLogin) throw new HttpError(404, 'Login de demonstração desativado');
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND demo = 1').get(body?.userId);
  if (!user) throw new HttpError(404, 'Usuário de demonstração não encontrado');
  startSession(res, user.id);
  return { user: publicUser(user) };
}
