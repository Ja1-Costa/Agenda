// Sessões separadas: site (consumidor) e equipe. O token só existe no cookie; o banco guarda o hash SHA-256.
import { config } from './config.js';
import { db, sessionsChanged, sha256, token } from './db.js';
import { clientIp } from './ratelimit.js';

export const COOKIES = {
  site: { name: 'ag_site', path: '/', sameSite: 'Lax' },
  staff: { name: 'ag_staff', path: '/api/staff', sameSite: 'Strict' }, // só vai para a API da equipe
};

/** Nunca lança: cookies malformados são simplesmente ignorados. */
export function parseCookies(req) {
  const out = Object.create(null);
  for (const part of String(req.headers.cookie || '').slice(0, 8192).split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* valor inválido */ }
  }
  return out;
}

/** Cookie só do host (sem Domain), HttpOnly, Secure em HTTPS. */
export function cookie(name, value, maxAgeSec, { path = '/', sameSite = 'Lax' } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}${config.https ? '; Secure' : ''}`;
}

export function appendCookie(res, value) {
  const cur = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(cur) ? cur : cur ? [cur] : []), value]);
}

export function createSession(req, res, { kind, userId, establishmentId, mfaOk = true }) {
  destroySession(req, res, kind); // troca de conta: a sessão anterior deste navegador deixa de valer
  const t = token(32);
  const now = Date.now();
  const { absoluteMs, idleMs } = config.sessions[kind];
  db.prepare(`INSERT INTO sessions (token_hash, user_id, kind, establishment_id, created_at, last_seen, expires_at, idle_ms, mfa_ok, ip, user_agent)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(sha256(t), userId, kind, establishmentId, now, now, now + absoluteMs, idleMs, mfaOk ? 1 : 0, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 200));
  db.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen + idle_ms < ?').run(now, now);
  sessionsChanged();
  const c = COOKIES[kind];
  appendCookie(res, cookie(c.name, t, absoluteMs / 1000, c));
}

/** Lê e valida a sessão (expiração absoluta e por inatividade). */
export function readSession(req, kind) {
  const t = parseCookies(req)[COOKIES[kind].name];
  if (!t || t.length > 100) return null;
  const hash = sha256(t);
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND kind = ?').get(hash, kind);
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at < now || row.last_seen + row.idle_ms < now) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hash);
    return null;
  }
  if (now - row.last_seen > 60_000) db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, hash);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  return user ? { session: row, user } : null;
}

export function destroySession(req, res, kind) {
  const t = parseCookies(req)[COOKIES[kind].name];
  if (t && db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(t)).changes) sessionsChanged();
  appendCookie(res, cookie(COOKIES[kind].name, '', 0, COOKIES[kind]));
}

export function revokeSessions({ userId, kind, exceptHash }) {
  const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND kind = ? AND token_hash <> ?').run(userId, kind, exceptHash || '').changes;
  if (n) sessionsChanged();
  return n;
}

export const sessionId = (hash) => hash.slice(0, 12); // identificador exibível (não permite reconstruir o token)
