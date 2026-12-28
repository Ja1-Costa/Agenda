// Integração com Google (OAuth 2.0 "authorization code" + Calendar API v3), feita no servidor.
// O refresh token fica no banco: a agenda do profissional continua sincronizada
// mesmo quando ele não está com o site aberto.
import { config } from './config.js';
import { db } from './db.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CAL = 'https://www.googleapis.com/calendar/v3';
export const SCOPES = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/calendar.events'];

export const redirectUri = () => `${config.baseUrl}/auth/google/callback`;

export function authUrl(state) {
  const p = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',        // devolve refresh token
    include_granted_scopes: 'true',
    prompt: 'consent select_account',
    state,
  });
  return `${AUTH_URL}?${p}`;
}

async function tokenRequest(params) {
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.googleClientId, client_secret: config.googleClientSecret, ...params }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(`Google token: ${data.error || resp.status} ${data.error_description || ''}`);
  return data;
}

export const exchangeCode = (code) => tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });

/** O id_token veio direto do endpoint de token do Google via TLS, então só decodificamos o payload. */
export function decodeIdToken(idToken) {
  const payload = idToken.split('.')[1];
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

async function accessToken(user) {
  if (user.access_token && user.token_expiry > Date.now() + 60_000) return user.access_token;
  if (!user.refresh_token) throw new Error('Usuário sem agenda vinculada');
  const t = await tokenRequest({ refresh_token: user.refresh_token, grant_type: 'refresh_token' });
  const expiry = Date.now() + t.expires_in * 1000;
  db.prepare('UPDATE users SET access_token = ?, token_expiry = ? WHERE id = ?').run(t.access_token, expiry, user.id);
  user.access_token = t.access_token;
  user.token_expiry = expiry;
  return t.access_token;
}

async function calendar(user, method, path, { query, body } = {}) {
  const token = await accessToken(user);
  const url = `${CAL}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  const resp = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (resp.status === 204) return null;
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) db.prepare('UPDATE users SET access_token = NULL WHERE id = ?').run(user.id);
    if (resp.status === 410 || resp.status === 404) return null; // evento já removido
    throw new Error(`Calendar ${method} ${path}: ${resp.status} ${data.error?.message || ''}`);
  }
  return data;
}

export const isLinked = (user) => Boolean(config.googleEnabled && user?.refresh_token);

export const insertEvent = (user, event, sendUpdates = 'none') =>
  calendar(user, 'POST', '/calendars/primary/events', { query: { sendUpdates }, body: event });

export const deleteEvent = (user, eventId) =>
  calendar(user, 'DELETE', `/calendars/primary/events/${encodeURIComponent(eventId)}`, { query: { sendUpdates: 'none' } });

/* Compromissos pessoais do profissional bloqueiam horários. Cache curto para não estourar a cota. */
const busyCache = new Map();
export async function busyIntervals(user, from, to, { fresh = false } = {}) {
  if (!isLinked(user)) return [];
  const key = `${user.id}:${from}:${to}`;
  const hit = busyCache.get(key);
  if (!fresh && hit && hit.at > Date.now() - 60_000) return hit.list;
  const items = [];
  let pageToken;
  do {
    const data = await calendar(user, 'GET', '/calendars/primary/events', {
      query: {
        timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
        singleEvents: 'true', maxResults: '250', ...(pageToken ? { pageToken } : {}),
      },
    });
    items.push(...(data?.items || []));
    pageToken = data?.nextPageToken;
  } while (pageToken);
  const list = items
    .filter((ev) => ev.status !== 'cancelled' && ev.transparency !== 'transparent')
    .filter((ev) => ev.extendedProperties?.private?.app !== 'navalha-tinta') // os do próprio app já estão no banco
    .map((ev) => ({
      start: ev.start?.dateTime ? Date.parse(ev.start.dateTime) : Date.parse(`${ev.start.date}T00:00:00`),
      end: ev.end?.dateTime ? Date.parse(ev.end.dateTime) : Date.parse(`${ev.end.date}T00:00:00`),
      title: ev.summary || 'Ocupado',
    }));
  busyCache.set(key, { at: Date.now(), list });
  if (busyCache.size > 500) busyCache.clear();
  return list;
}
