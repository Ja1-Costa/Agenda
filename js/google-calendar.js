// Adaptador da Google Calendar API v3 usando:
//  • Google Identity Services (GIS) → OAuth 2.0 (token client, fluxo implícito no navegador)
//  • gapi.client → chamadas REST tipadas a partir do discovery doc
// Docs: https://developers.google.com/calendar/api/quickstart/js
import { CONFIG } from './config.js';

const DISCOVERY = 'https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest';
const TOKEN_KEY = 'nt.google.token';

const loadScript = (src) => new Promise((resolve, reject) => {
  if (document.querySelector(`script[src="${src}"]`)) return resolve();
  const s = document.createElement('script');
  s.src = src; s.async = true; s.defer = true;
  s.onload = resolve; s.onerror = () => reject(new Error(`Falha ao carregar ${src}`));
  document.head.appendChild(s);
});

let tokenClient = null;
let ready = null;
const listeners = new Set();

export const GoogleCalendar = {
  connected: false,

  get configured() {
    return Boolean(CONFIG.GOOGLE_CLIENT_ID && CONFIG.GOOGLE_API_KEY);
  },

  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  _emit() { listeners.forEach((fn) => fn(this.connected)); },

  /** Carrega as bibliotecas do Google e restaura um token salvo na sessão. */
  init() {
    if (!this.configured) return Promise.resolve(false);
    if (ready) return ready;
    ready = (async () => {
      await Promise.all([
        loadScript('https://apis.google.com/js/api.js'),
        loadScript('https://accounts.google.com/gsi/client'),
      ]);
      await new Promise((res) => window.gapi.load('client', res));
      await window.gapi.client.init({ apiKey: CONFIG.GOOGLE_API_KEY, discoveryDocs: [DISCOVERY] });
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: CONFIG.GOOGLE_CLIENT_ID,
        scope: CONFIG.SCOPES,
        callback: () => {},
      });

      const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
      if (saved && saved.expiresAt > Date.now() + 60_000) {
        window.gapi.client.setToken({ access_token: saved.access_token });
        this.connected = true;
        this._emit();
      }
      return true;
    })();
    return ready;
  },

  /** Abre o popup de consentimento do Google e obtém um access token. */
  async signIn() {
    await this.init();
    return new Promise((resolve, reject) => {
      tokenClient.callback = (resp) => {
        if (resp.error) return reject(resp);
        sessionStorage.setItem(TOKEN_KEY, JSON.stringify({
          access_token: resp.access_token,
          expiresAt: Date.now() + Number(resp.expires_in) * 1000,
        }));
        this.connected = true;
        this._emit();
        resolve();
      };
      tokenClient.error_callback = (err) => reject(err);
      tokenClient.requestAccessToken({ prompt: this.connected ? '' : 'consent' });
    });
  },

  signOut() {
    const token = window.gapi?.client?.getToken();
    if (token) window.google.accounts.oauth2.revoke(token.access_token, () => {});
    window.gapi?.client?.setToken(null);
    sessionStorage.removeItem(TOKEN_KEY);
    this.connected = false;
    this._emit();
  },

  /** Executa uma chamada e trata token expirado (401) pedindo um novo. */
  async _call(fn) {
    try {
      return await fn();
    } catch (err) {
      if (err?.status === 401) {
        this.connected = false;
        await this.signIn();
        return fn();
      }
      throw err;
    }
  },

  async listEvents(calendarId, timeMin, timeMax) {
    const items = [];
    let pageToken;
    do {
      const resp = await this._call(() => window.gapi.client.calendar.events.list({
        calendarId,
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        singleEvents: true,
        orderBy: 'startTime',
        showDeleted: false,
        maxResults: 250,
        pageToken,
      }));
      items.push(...(resp.result.items || []));
      pageToken = resp.result.nextPageToken;
    } while (pageToken);
    return items;
  },

  async insertEvent(calendarId, resource) {
    const resp = await this._call(() => window.gapi.client.calendar.events.insert({
      calendarId,
      resource,
      sendUpdates: CONFIG.SEND_INVITES ? 'all' : 'none',
    }));
    return resp.result;
  },

  async deleteEvent(calendarId, eventId) {
    await this._call(() => window.gapi.client.calendar.events.delete({
      calendarId,
      eventId,
      sendUpdates: CONFIG.SEND_INVITES ? 'all' : 'none',
    }));
  },
};
