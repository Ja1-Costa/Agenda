// Idas e voltas ao Google. Um único endereço de retorno por domínio: <origem>/auth/google/callback.
// O estado fica no banco (sobrevive a reinícios), vale uma vez, expira em 10 min e é preso ao navegador
// por um cookie; o código é protegido por PKCE e o id_token por nonce.
import { audit } from './audit.js';
import { finishSiteLogin } from './auth.js';
import { config } from './config.js';
import { db, sha256, token, uid } from './db.js';
import { authUrl, CALENDAR_SCOPE, exchangeCode, GoogleError, saveCalendarGrant, verifyIdToken } from './google.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { clientIp, limit } from './ratelimit.js';
import { appendCookie, cookie, parseCookies } from './sessions.js';
import { finishStaffLogin } from './staff-auth.js';
import { requeueFor } from './sync.js';

// Um cookie por tentativa: abrir o login em duas abas não invalida a primeira
const COOKIE = { path: '/auth', sameSite: 'Lax' };
const cookieName = (state) => `ag_oauth_${sha256(state || '').slice(0, 10)}`;
const TTL = 10 * 60_000;
const BASE = { site: '/', staff: '/admin/' };

export const safeNext = (n) => (typeof n === 'string' && /^#\/[\w\-/]{0,120}$/.test(n) ? n : '');
const originFor = (area) => (area === 'staff' ? config.adminOrigin : config.publicOrigin);
export const callbackUrl = (area) => `${originFor(area)}/auth/google/callback`;

/** purpose: 'login' | 'calendar' · area: 'site' | 'staff' */
export function begin(req, res, { purpose, area, next = '', user = null }) {
  if (!config.googleEnabled) throw new HttpError(404, 'O login com Google não está configurado neste endereço.', { code: 'google_off' });
  limit(`oauth:${clientIp(req)}`, 30, 60_000);
  const state = token(24), browser = token(24), verifier = token(48);
  db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(Date.now());
  db.prepare('INSERT INTO oauth_states (state_hash, nonce_hash, purpose, verifier, user_id, next, expires_at) VALUES (?,?,?,?,?,?,?)')
    .run(sha256(state), sha256(browser), `${purpose}:${area}`, verifier, user?.id || null, safeNext(next), Date.now() + TTL);
  appendCookie(res, cookie(cookieName(state), browser, TTL / 1000, COOKIE));
  return authUrl({ state, nonce: sha256(browser), verifier, redirectUri: callbackUrl(area), calendar: purpose === 'calendar', loginHint: user?.google_sub ? user.email : undefined });
}

const back = (res, area, result, next = '', base = BASE[area]) => {
  res.writeHead(302, { Location: `${originFor(area)}${base}${result ? `?google=${result}` : ''}${next}`, 'Cache-Control': 'no-store' }).end();
};

export async function callback(req, res, query, hostArea) {
  limit(`oauth-cb:${clientIp(req)}`, 30, 60_000);
  const st = db.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').get(sha256(query.get('state') || ''));
  if (st) db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(st.state_hash); // uso único
  const [purpose, area] = (st?.purpose || `login:${hostArea}`).split(':');
  const name = cookieName(query.get('state'));
  const browser = parseCookies(req)[name] || '';
  appendCookie(res, cookie(name, '', 0, COOKIE));
  const fail = (code, detail) => { log.warn('google.login_failed', { purpose, area, code, detail }); back(res, area, code, st?.next); };

  if (!st || st.expires_at < Date.now() || sha256(browser) !== st.nonce_hash) return fail('expirado', !st ? 'estado desconhecido' : !browser ? 'cookie ausente' : 'estado expirado ou de outro navegador');
  if (query.get('error')) return fail(query.get('error') === 'access_denied' ? 'cancelado' : 'recusado', query.get('error'));

  try {
    const tokens = await exchangeCode(query.get('code') || '', callbackUrl(area), st.verifier);
    const profile = await verifyIdToken(tokens.id_token, { nonce: st.nonce_hash });

    if (purpose === 'calendar') {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(st.user_id);
      if (!user) return fail('expirado', 'conta inexistente');
      // Quem entra com senha liga a agenda que quiser. Isto não vira login nem confirma o e-mail da conta
      if (user.google_sub && user.google_sub !== profile.sub) return fail('outra_conta', 'conta diferente da que está conectada');
      if (!String(tokens.scope || '').split(' ').includes(CALENDAR_SCOPE)) return fail('agenda_negada', 'escopo não concedido');
      if (!tokens.refresh_token && !user.refresh_token) return fail('agenda_erro', 'sem refresh_token');
      saveCalendarGrant(user.id, tokens);
      requeueFor(user.id);
      log.info('google.calendar_linked', { user: user.id });
      return back(res, area, 'agenda_ok', st.next, area === 'staff' ? '/admin/' : '/');
    }

    const user = upsertUser(profile);
    if (area === 'site') { finishSiteLogin(req, res, user); return back(res, 'site', 'ok', st.next); }
    const r = finishStaffLogin(req, res, user);
    if (!r.ok) return fail(r.reason, user.id);
    return back(res, 'staff', 'ok', st.next, '/admin/');
  } catch (err) {
    if (!(err instanceof GoogleError) && !(err instanceof HttpError)) throw err;
    const code = { invalid_client: 'config', redirect_uri_mismatch: 'config', unauthorized_client: 'config', network: 'sem_resposta', email_unverified: 'email_nao_verificado', account_conflict: 'conflito' }[err.code] || 'falhou';
    return fail(code, err.message);
  }
}

/** Identidade: o `sub` do Google manda; o e-mail só liga contas que ainda não têm `sub`. Não concede papel nenhum. */
function upsertUser(p) {
  const now = Date.now();
  let u = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(p.sub);
  const sameEmail = db.prepare('SELECT * FROM users WHERE email = ?').get(p.email);
  if (!u && sameEmail) {
    if (sameEmail.google_sub) throw new HttpError(409, 'Este e-mail já pertence a outra conta Google', { code: 'account_conflict' });
    u = sameEmail;
  }
  if (!u) {
    const id = uid('u_');
    db.prepare("INSERT INTO users (id, email, name, picture, role, google_sub, last_login_at, created_at) VALUES (?,?,?,?, 'client', ?,?,?)").run(id, p.email, p.name, p.picture, p.sub, now, now);
    audit({ user: { id }, kind: 'site', ip: null }, 'user.created', id);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }
  // O Google provou de quem é o e-mail: uma senha criada antes por quem só o digitou deixa de valer
  if (!u.google_sub) db.prepare("DELETE FROM credentials WHERE user_id = ? AND area = 'site'").run(u.id);
  const email = sameEmail && sameEmail.id !== u.id ? u.email : p.email;
  db.prepare('UPDATE users SET google_sub = ?, email = ?, name = ?, picture = ?, last_login_at = ? WHERE id = ?').run(p.sub, email, p.name, p.picture, now, u.id);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
}
