// Google: (1) identidade, para entrar; (2) agenda, OPCIONAL e pedida à parte.
// O login pede só openid/email/profile — escopos não sensíveis, sem tela de "app não verificado".
// O acesso à agenda (calendar.events) só é pedido quando a pessoa toca em "Conectar Google Agenda".
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { config } from './config.js';
import { db, INSTANCE_ID, tx } from './db.js';
import { log } from './log.js';
import { open, seal } from './vault.js';

export const LOGIN_SCOPES = ['openid', 'email', 'profile'];
export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TIMEOUT = 8000;

/** `permanent`: não adianta tentar de novo (ex.: acesso revogado). */
export class GoogleError extends Error {
  constructor(message, { code = 'google_error', status = 0, permanent = false } = {}) { super(message); this.code = code; this.status = status; this.permanent = permanent; }
}

export function authUrl({ state, nonce, verifier, redirectUri, calendar = false, loginHint = null }) {
  const p = new URLSearchParams({
    client_id: config.googleClientId, redirect_uri: redirectUri, response_type: 'code', state, nonce,
    scope: (calendar ? ['openid', 'email', CALENDAR_SCOPE] : LOGIN_SCOPES).join(' '),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    ...(calendar ? { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' } : { prompt: 'select_account' }),
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `${config.google.auth}?${p}`;
}

async function request(url, { timeout = TIMEOUT, ...init } = {}) {
  let resp;
  try { resp = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) }); } catch (err) {
    throw new GoogleError(`Sem resposta do Google (${err.name})`, { code: 'network' });
  }
  const data = resp.status === 204 ? null : await resp.json().catch(() => ({}));
  return { resp, data };
}

async function tokenRequest(params) {
  const { resp, data } = await request(config.google.token, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.googleClientId, client_secret: config.googleClientSecret, ...params }),
  });
  if (!resp.ok) {
    const code = data?.error || `http_${resp.status}`;
    throw new GoogleError(`${code}: ${data?.error_description || 'troca de token recusada'}`, { code, status: resp.status, permanent: resp.status < 500 && resp.status !== 429 });
  }
  if (!data?.access_token) throw new GoogleError('Resposta de token sem access_token', { code: 'invalid_response' });
  return data;
}

export const exchangeCode = (code, redirectUri, verifier) => tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier });

/* ───────────── Identidade ───────────── */
let jwks = { at: 0, keys: [] };
async function signingKey(kid) {
  if (!jwks.keys.some((k) => k.kid === kid) || Date.now() - jwks.at > 6 * 3600_000) {
    const { resp, data } = await request(config.google.certs);
    if (!resp.ok || !Array.isArray(data?.keys)) throw new GoogleError('Não foi possível obter as chaves do Google', { code: 'certs' });
    jwks = { at: Date.now(), keys: data.keys };
  }
  return jwks.keys.find((k) => k.kid === kid);
}

/** Confere assinatura, emissor, destinatário, validade, nonce e e-mail verificado. */
export async function verifyIdToken(idToken, { nonce }) {
  const bad = (why) => new GoogleError(`id_token inválido: ${why}`, { code: 'invalid_id_token', permanent: true });
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw bad('ausente ou malformado');
  let head, body;
  try { [head, body] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))); } catch { throw bad('conteúdo ilegível'); }
  if (head.alg !== 'RS256') throw bad('algoritmo');
  const jwk = await signingKey(head.kid);
  if (!jwk) throw bad('chave desconhecida');
  if (!verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw bad('assinatura');
  const now = Date.now() / 1000;
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(body.iss)) throw bad('emissor');
  if (body.aud !== config.googleClientId) throw bad('destinatário');
  if (!(body.exp > now - 60) || body.iat > now + 300) throw bad('validade (confira o relógio do servidor)');
  if (body.nonce !== nonce) throw bad('nonce');
  if (!body.sub || !body.email) throw bad('sem identificação');
  if (body.email_verified !== true && body.email_verified !== 'true') throw new GoogleError('E-mail do Google não verificado', { code: 'email_unverified', permanent: true });
  return { sub: String(body.sub), email: body.email.toLowerCase(), name: String(body.name || body.email.split('@')[0]).slice(0, 120), picture: typeof body.picture === 'string' && body.picture.startsWith('https://') ? body.picture.slice(0, 500) : null };
}

/* ───────────── Agenda ───────────── */
/** Já conectou a agenda, mesmo que o acesso tenha caído: o que mudar fica na fila até a pessoa reconectar. */
export const tracksCalendar = (user) => Boolean(config.googleEnabled && ['linked', 'error'].includes(user?.calendar_status));
export const isLinked = (user) => Boolean(config.googleEnabled && user?.calendar_status === 'linked' && user.refresh_token);

export function saveCalendarGrant(userId, tokens) {
  db.prepare("UPDATE users SET refresh_token = COALESCE(?, refresh_token), access_token = ?, token_expiry = ?, calendar_linked = 1, calendar_status = 'linked', calendar_error = NULL WHERE id = ?")
    .run(seal(tokens.refresh_token), seal(tokens.access_token), Date.now() + (Number(tokens.expires_in) || 3600) * 1000, userId);
}

function markBroken(user, message) {
  db.prepare("UPDATE users SET calendar_status = 'error', calendar_error = ?, access_token = NULL, token_expiry = NULL WHERE id = ?").run(message, user.id);
  log.warn('google.calendar_broken', { user: user.id, message });
}

/** Desconecta: revoga no Google (melhor esforço) e apaga os tokens daqui. */
export async function disconnectCalendar(user) {
  const t = open(user.refresh_token);
  db.prepare("UPDATE users SET refresh_token = NULL, access_token = NULL, token_expiry = NULL, calendar_linked = 0, calendar_status = 'none', calendar_error = NULL WHERE id = ?").run(user.id);
  db.prepare('DELETE FROM sync_jobs WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM external_busy WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM agenda_conflicts WHERE pro_id IN (SELECT pro_id FROM staff WHERE user_id = ?)').run(user.id);
  if (!t) return;
  try { await request(config.google.revoke, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }) }); } catch (err) { log.warn('google.revoke', { message: err.message }); }
}

async function accessToken(user) {
  const row = db.prepare('SELECT id, refresh_token, access_token, token_expiry FROM users WHERE id = ?').get(user.id);
  const current = row?.token_expiry > Date.now() + 60_000 ? open(row.access_token) : null;
  if (current) return current;
  const refresh = open(row?.refresh_token);
  if (!refresh) {
    markBroken(user, 'Reconecte o Google Agenda.');
    throw new GoogleError('Sem autorização de agenda', { code: 'invalid_grant', permanent: true });
  }
  try {
    const t = await tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' });
    db.prepare('UPDATE users SET access_token = ?, token_expiry = ? WHERE id = ?').run(seal(t.access_token), Date.now() + (Number(t.expires_in) || 3600) * 1000, user.id);
    return t.access_token;
  } catch (err) {
    if (err.code === 'invalid_grant') markBroken(user, 'O acesso foi revogado ou expirou no Google. Reconecte a agenda.');
    throw err;
  }
}

async function calendar(user, method, path, { query, body, timeout } = {}) {
  const url = `${config.google.calendar}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  for (let attempt = 0; ; attempt++) {
    const { resp, data } = await request(url, {
      method, headers: { Authorization: `Bearer ${await accessToken(user)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, timeout,
    });
    if (resp.ok) return data;
    if (resp.status === 401 && attempt === 0) { db.prepare('UPDATE users SET access_token = NULL WHERE id = ?').run(user.id); continue; }
    const reason = data?.error?.errors?.[0]?.reason || '';
    if (resp.status === 403 && /insufficient|accessNotConfigured/i.test(reason + (data?.error?.status || ''))) {
      markBroken(user, /accessNotConfigured/i.test(reason) ? 'A Google Calendar API não está ativada no projeto.' : 'A permissão da agenda não foi concedida. Reconecte e marque a opção da agenda.');
      throw new GoogleError(`Calendar ${resp.status} ${reason}`, { status: 403, permanent: true });
    }
    throw new GoogleError(`Calendar ${method} ${resp.status} ${reason}`, { status: resp.status, permanent: resp.status >= 400 && resp.status < 500 && ![403, 408, 429].includes(resp.status) });
  }
}

const EVENTS = '/calendars/primary/events';
/** Cria ou atualiza com identificador próprio: repetir a chamada nunca duplica o evento. */
export async function upsertEvent(user, id, event) {
  try { return await calendar(user, 'POST', EVENTS, { query: { sendUpdates: 'none' }, body: { ...event, id } }); } catch (err) {
    if (err.status !== 409) throw err;
    return calendar(user, 'PUT', `${EVENTS}/${encodeURIComponent(id)}`, { query: { sendUpdates: 'none' }, body: { ...event, status: 'confirmed' } });
  }
}
export async function deleteEvent(user, id) {
  try { await calendar(user, 'DELETE', `${EVENTS}/${encodeURIComponent(id)}`, { query: { sendUpdates: 'none' } }); } catch (err) {
    if (![404, 410].includes(err.status)) throw err; // já removido
  }
}

const when = (ev) => ({ start: Date.parse(ev.start.dateTime || `${ev.start.date}T00:00:00`), end: Date.parse(ev.end.dateTime || `${ev.end.date}T00:00:00`) });
/**
 * O evento é o espelho exato de um atendimento daqui? Só então o banco já cuida do horário. Se está em outro horário, em outra
 * agenda ou é de um atendimento cancelado, ele ocupa como qualquer compromisso. Com uma operação na fila, a diferença é passageira.
 */
const mirrors = (ev, userId) => {
  const id = ev.extendedProperties?.private?.bookingId, b = id && db.prepare("SELECT b.start, b.end, b.status, s.user_id AS owner FROM bookings b LEFT JOIN staff s ON s.pro_id = b.pro_id AND s.active = 1 WHERE b.id = ?").get(id);
  if (!b) return false;
  if (db.prepare('SELECT 1 FROM sync_jobs WHERE booking_id = ? AND user_id = ?').get(id, userId)) return true;
  const t = when(ev);
  return b.status !== 'cancelled' && b.owner === userId && b.start === t.start && b.end === t.end;
};
const parseApp = (ev) => { const p = ev.extendedProperties?.private; return { id: ev.id, bookingId: p?.bookingId || null, instance: p?.instance || null, summary: p?.instance === INSTANCE_ID ? String(ev.summary || '').slice(0, 200) : null, ...when(ev) }; };
/** Um evento pelo identificador: { gone: true } se foi apagado lá, null se nunca existiu. */
export async function appEvent(user, id) {
  try { const ev = await calendar(user, 'GET', `${EVENTS}/${encodeURIComponent(id)}`); return ev?.status === 'cancelled' ? { gone: true } : parseApp(ev); } catch (err) { if (err.status === 404) return null; if (err.status === 410) return { gone: true }; throw err; }
}

/** Eventos criados por este sistema na agenda da pessoa, de `from` em diante. Só leitura. */
export async function appEvents(user, from) {
  const out = [];
  let pageToken;
  do {
    const data = await calendar(user, 'GET', EVENTS, { query: { privateExtendedProperty: 'app=agenda', timeMin: new Date(from).toISOString(), maxResults: '250', ...(pageToken ? { pageToken } : {}) } });
    for (const ev of data?.items || []) {
      const p = ev.extendedProperties?.private;
      if (ev.status === 'cancelled' || p?.app !== 'agenda' || !p.bookingId || !ev.start || !ev.end) continue;
      out.push(parseApp(ev));
    }
    pageToken = data?.nextPageToken;
  } while (pageToken);
  return out;
}

/* Compromissos pessoais do colaborador bloqueiam horários. Cache curto para não estourar a cota.
   Leitura fresca ou com falha descarta o que estava guardado da pessoa: lista velha não passa por atual. */
const busyCache = new Map();
/** O que já se conhecia da agenda externa. Com o Google fora do ar, serve só para BLOQUEAR, nunca para liberar. Sobrevive a reinícios. */
export const knownBusy = (user, from, to) => (user ? db.prepare('SELECT start, end, booking_id AS booking FROM external_busy WHERE user_id = ? AND start < ? AND end > ?').all(user.id, to, from) : []);
function remember(userId, from, to, list) {
  tx(() => {
    db.prepare('DELETE FROM external_busy WHERE user_id = ? AND ((start < ? AND end > ?) OR end < ?)').run(userId, to, from, Date.now() - 86400_000);
    const add = db.prepare('INSERT INTO external_busy (user_id, start, end, seen_at, booking_id) VALUES (?,?,?,?,?)');
    for (const e of list) add.run(userId, e.start, e.end, Date.now(), e.booking || null);
  });
}
const forget = (userId) => { for (const k of busyCache.keys()) if (k.startsWith(`${userId}:`)) busyCache.delete(k); };
const BUSY_TIMEOUT = 5000;
export async function busyIntervals(user, from, to, { fresh = false } = {}) {
  if (!isLinked(user)) return [];
  const key = `${user.id}:${from}:${to}`;
  const hit = busyCache.get(key);
  if (!fresh && hit && hit.at > Date.now() - 60_000) return hit.list;
  if (fresh) forget(user.id);
  const items = [];
  let pageToken;
  try {
  do {
    const data = await calendar(user, 'GET', EVENTS, {
      timeout: BUSY_TIMEOUT,
      query: { timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', maxResults: '250', ...(pageToken ? { pageToken } : {}) },
    });
    items.push(...(data?.items || []));
    pageToken = data?.nextPageToken;
  } while (pageToken);
  } catch (err) { forget(user.id); throw err; }
  const list = items
    .filter((ev) => ev.status !== 'cancelled' && ev.transparency !== 'transparent' && ev.start && ev.end)
    .filter((ev) => !ev.attendees?.some((a) => a.self && a.responseStatus === 'declined')) // convite recusado não ocupa ninguém
    .filter((ev) => !mirrors(ev, user.id))
    .map((ev) => ({ ...when(ev), booking: ev.extendedProperties?.private?.bookingId || null }));
  if (busyCache.size > 500) busyCache.clear();
  remember(user.id, from, to, list);
  busyCache.set(key, { at: Date.now(), list });
  return list;
}
