// Login do SITE PÚBLICO (consumidores). Não concede nenhum acesso ao painel.
//
// Vários subdomínios × um callback: o Google não aceita curinga em URIs de redirecionamento.
// O subdomínio inicia o login e grava um "nonce" num cookie próprio. O callback central troca o
// código e cria um ticket de uso único (60 s). O subdomínio só aceita o ticket se o nonce do cookie
// bater (impede login forçado/CSRF) e então grava a sessão no próprio host.
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { db, getEstablishment, sha256, token, uid } from './db.js';
import { authUrl, exchangeCode, upsertGoogleUser } from './google.js';
import { HttpError } from './http-error.js';
import { limit } from './ratelimit.js';
import { appendCookie, cookie, createSession, destroySession, parseCookies, readSession } from './sessions.js';
import { publicAuthOrigin, siteOrigin } from './tenancy.js';
import { formatPhone } from './phone.js';

const states = new Map(); // state → { estId, next, nonce, exp }  (vida curta, em memória)
const sweep = () => { const now = Date.now(); for (const [k, v] of states) if (v.exp < now) states.delete(k); };
const OAUTH_COOKIE = { name: 'nt_oauth', path: '/auth', sameSite: 'Lax' };

export const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[\w\-./#?=&%]*$/.test(n) && !n.startsWith('/painel') ? n : '/');
export const eq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function siteUser(req, est) {
  const s = readSession(req, 'site');
  if (!s) return null;
  if (s.session.establishment_id && s.session.establishment_id !== est.id) return null; // sessão é do host de outro estabelecimento
  return s.user;
}

/** Cliente do CRM vinculado a esta conta (criado/ligado no primeiro login ou agendamento). */
export function linkClientToUser(estId, user) {
  let c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(estId, user.id);
  if (c) return c;
  // Liga a um cadastro feito pela equipe com o mesmo e-mail (verificado pelo Google) e ainda sem conta
  c = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND email = ? COLLATE NOCASE AND user_id IS NULL').get(estId, user.email);
  if (c) {
    db.prepare('UPDATE clients SET user_id = ?, updated_at = ? WHERE id = ?').run(user.id, Date.now(), c.id);
    return { ...c, user_id: user.id };
  }
  return null;
}

export function publicMe(user, est) {
  if (!user) return null;
  const c = db.prepare('SELECT consent, phone_e164 FROM clients WHERE establishment_id = ? AND user_id = ?').get(est.id, user.id);
  return {
    id: user.id, name: user.name, email: user.email, picture: user.picture,
    phone: c?.phone_e164 ? formatPhone(c.phone_e164) : user.phone || '',
    calendarLinked: Boolean(user.refresh_token) && config.googleEnabled,
    consent: c?.consent || 'unknown', demo: Boolean(user.demo),
  };
}

/* ── Google ── */
export function googleStart(req, res, est, query) {
  if (!config.googleEnabled) throw new HttpError(404, 'Login com Google não configurado');
  limit(`oauth:${req.socket.remoteAddress}`, 20, 60_000);
  sweep();
  const state = token(24), nonce = token(18);
  states.set(state, { estId: est.id, next: safeNext(query.get('next')), nonce, exp: Date.now() + 10 * 60_000 });
  appendCookie(res, cookie(OAUTH_COOKIE.name, nonce, 600, OAUTH_COOKIE));
  res.writeHead(302, { Location: authUrl(state, `${publicAuthOrigin()}/auth/google/callback`) }).end();
}

export async function googleCallback(req, res, query) {
  const st = states.get(query.get('state') || '');
  states.delete(query.get('state') || '');
  if (!st || st.exp < Date.now()) throw new HttpError(400, 'Sessão de login inválida ou expirada. Tente de novo.');
  const est = getEstablishment(st.estId);
  if (!est || est.status !== 'active') throw new HttpError(404, 'Estabelecimento indisponível');
  const origin = siteOrigin(est);
  if (query.get('error')) { res.writeHead(302, { Location: `${origin}/?login=cancelled` }).end(); return; }

  const tokens = await exchangeCode(query.get('code'), `${publicAuthOrigin()}/auth/google/callback`);
  const { user, error, granted } = upsertGoogleUser(tokens);
  if (error) throw new HttpError(403, error);
  const t = token(32);
  db.prepare('INSERT INTO login_tickets (token_hash, user_id, establishment_id, next, expires_at) VALUES (?,?,?,?,?)')
    .run(sha256(`${t}|${st.nonce}`), user.id, est.id, granted ? st.next : `${st.next}${st.next.includes('?') ? '&' : '?'}calendar=denied`, Date.now() + 60_000);
  res.writeHead(302, { Location: `${origin}/auth/ticket?t=${encodeURIComponent(t)}` }).end();
}

/** Consome o ticket no host do estabelecimento e cria a sessão pública ali. */
export function consumeTicket(req, res, est, query) {
  limit(`ticket:${req.socket.remoteAddress}`, 30, 60_000);
  const nonce = parseCookies(req)[OAUTH_COOKIE.name] || '';
  const hash = sha256(`${query.get('t') || ''}|${nonce}`);
  const row = db.prepare('SELECT * FROM login_tickets WHERE token_hash = ?').get(hash);
  const now = Date.now();
  if (!row || row.used_at || row.expires_at < now || row.establishment_id !== est.id) {
    throw new HttpError(400, 'Link de login inválido ou expirado. Entre de novo.');
  }
  db.prepare('UPDATE login_tickets SET used_at = ? WHERE token_hash = ?').run(now, hash);
  db.prepare('DELETE FROM login_tickets WHERE expires_at < ?').run(now - 3600_000);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  linkClientToUser(est.id, user);
  createSession(req, res, { kind: 'site', userId: user.id, establishmentId: est.id });
  appendCookie(res, cookie(OAUTH_COOKIE.name, '', 0, OAUTH_COOKIE));
  res.writeHead(302, { Location: row.next }).end();
}

export function logout(req, res) {
  destroySession(req, res, 'site');
  return { ok: true };
}

/* ── Demonstração: só consumidores (contas sem vínculo de equipe) ── */
export function demoUsers(est) {
  if (!config.demoMode) return [];
  return db.prepare(`SELECT u.id, u.name, u.email FROM users u JOIN clients c ON c.user_id = u.id AND c.establishment_id = ?
    WHERE u.demo = 1 AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id) AND NOT EXISTS (SELECT 1 FROM platform_admins p WHERE p.user_id = u.id)
    ORDER BY u.name`).all(est.id);
}

export function demoLogin(req, res, est, body) {
  if (!config.demoMode) throw new HttpError(404, 'Login de demonstração desativado');
  const user = demoUsers(est).find((u) => u.id === body?.userId);
  if (!user) throw new HttpError(404, 'Usuário de demonstração não encontrado');
  createSession(req, res, { kind: 'site', userId: user.id, establishmentId: est.id });
  const full = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  return { me: publicMe(full, est) };
}

/** Visitante cria conta de demonstração (sem Google) para testar o agendamento. */
export function demoSignup(req, res, est, body) {
  if (!config.demoMode) throw new HttpError(404, 'Cadastro de demonstração desativado');
  const name = String(body?.name || '').trim().slice(0, 80);
  if (name.length < 2) throw new HttpError(400, 'Informe seu nome');
  const id = uid('u_');
  db.prepare("INSERT INTO users (id, email, name, role, demo, created_at) VALUES (?,?,?, 'client', 1, ?)").run(id, `${id}@visitante.demo`, name, Date.now());
  createSession(req, res, { kind: 'site', userId: id, establishmentId: est.id });
  return { me: publicMe(db.prepare('SELECT * FROM users WHERE id = ?').get(id), est) };
}
