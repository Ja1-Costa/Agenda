// Base comum: API, tempo real, datas no fuso do estabelecimento e formatação.
export class ApiError extends Error {
  constructor(status, data) {
    super(data?.error || (status ? `Erro ${status}` : 'Sem conexão. Verifique a internet e tente de novo.'));
    this.status = status; this.code = data?.code; this.fields = data?.fields || {}; this.data = data || {};
  }
}
export async function api(path, { method = 'GET', body, raw, keepalive = false } = {}) {
  let resp;
  try {
    resp = await fetch(path, { method, keepalive, credentials: 'same-origin', headers: raw ? { 'Content-Type': raw.type || 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}, body: raw || (body ? JSON.stringify(body) : undefined) });
  } catch { throw new ApiError(0); }
  const data = await resp.json().catch(() => null);
  if (!resp.ok) throw new ApiError(resp.status, data);
  return data;
}
/** Avisos do servidor ("algo mudou, atualize"); reconecta sozinho. */
export function subscribe(url, onEvent) {
  let es, timer, closed = false;
  const open = () => {
    es = new EventSource(url);
    es.onmessage = (e) => { let ev; try { ev = JSON.parse(e.data); } catch { return; } onEvent(ev); };
    es.onerror = () => { es.close(); if (!closed) timer = setTimeout(open, 5000); };
  };
  open();
  return () => { closed = true; clearTimeout(timer); es.close(); };
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const initials = (n) => String(n || '?').trim().split(/\s+/).filter((_, i, a) => i === 0 || i === a.length - 1).map((w) => w[0]).join('').toUpperCase();
export const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/* Dinheiro e números */
const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }), brl0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
export const money = (v) => (v === null || v === undefined ? '—' : Number.isInteger(v) ? brl0.format(v) : brl.format(v));
export const priceLabel = (v) => (v === 0 ? 'Grátis' : money(v));
export const percent = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
export const duration = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`);
export const fileSize = (b) => `${(b / 1048576).toFixed(1).replace('.', ',')} MB`;

/* Datas: a API fala em instantes (ms); as telas mostram a hora de parede do estabelecimento,
   mesmo que o aparelho esteja em outro fuso. */
let tz = 'America/Sao_Paulo';
const fmts = new Map();
export const setTimezone = (z) => { if (z) tz = z; };
const parts = (ms) => {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  return Object.fromEntries(fmts.get(tz).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
};
export const dayOf = (ms) => { const p = parts(ms); return `${p.year}-${p.month}-${p.day}`; };
export const timeOf = (ms) => { const p = parts(ms); return `${p.hour}:${p.minute}`; };
export const todayKey = () => dayOf(Date.now());
/** Hora de parede do estabelecimento → instante. */
export function instant(day, hhmm) {
  const guess = Date.parse(`${day}T${hhmm}:00Z`);
  let ms = guess;
  for (let i = 0; i < 2; i++) ms += guess - Date.parse(`${dayOf(ms)}T${timeOf(ms)}:00Z`);
  return ms;
}
const utc = (key) => new Date(`${key}T12:00:00Z`);
const fmt = (o) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', ...o });
const F = { wd: fmt({ weekday: 'short' }), wdl: fmt({ weekday: 'long' }), d: fmt({ day: 'numeric' }), mon: fmt({ month: 'short' }), long: fmt({ weekday: 'long', day: 'numeric', month: 'long' }), short: fmt({ day: '2-digit', month: '2-digit' }), full: fmt({ day: '2-digit', month: '2-digit', year: 'numeric' }), month: fmt({ month: 'long', year: 'numeric' }) };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const addDays = (key, n) => { const d = utc(key); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const addMonths = (key, n) => { const d = utc(`${key.slice(0, 7)}-01`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
export const weekday = (key) => utc(key).getUTCDay();
export const monday = (key) => addDays(key, -((weekday(key) + 6) % 7));
export const date = {
  wd: (k) => cap(F.wd.format(utc(k)).replace('.', '')), weekday: (k) => cap(F.wdl.format(utc(k))), num: (k) => F.d.format(utc(k)), mon: (k) => F.mon.format(utc(k)).replace('.', ''),
  long: (k) => cap(F.long.format(utc(k))), short: (k) => F.short.format(utc(k)), full: (k) => F.full.format(utc(k)), month: (k) => cap(F.month.format(utc(k))),
  /** "Hoje", "Amanhã" ou "Ter, 29 dez" */
  near: (k) => { const t = todayKey(); return k === t ? 'Hoje' : k === addDays(t, 1) ? 'Amanhã' : k === addDays(t, -1) ? 'Ontem' : `${date.wd(k)}, ${date.num(k)} ${date.mon(k)}`; },
};
export const WEEK = [1, 2, 3, 4, 5, 6, 0];
export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
export const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

export function maskPhone(v) {
  if (/^\s*\+(?!55)/.test(v)) return v;
  let d = v.replace(/\D/g, '');
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  d = d.slice(0, 11);
  if (d.length <= 2) return d;
  const cut = d.length > 10 ? 7 : 6;
  return `(${d.slice(0, 2)}) ${d.slice(2, cut)}${d.length > cut ? `-${d.slice(cut)}` : ''}`;
}
/** Conversa direta, sem registro no CRM (atalho da agenda). */
export const waUrl = (phone, text = '') => { let d = String(phone || '').replace(/\D/g, ''); if (d.length <= 11) d = `55${d}`; return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}`; };
