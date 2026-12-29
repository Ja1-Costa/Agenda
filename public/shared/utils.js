export const pad = (n) => String(n).padStart(2, '0');
export const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const fromMin = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
export const timeOf = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const minutesOfDay = (d) => d.getHours() * 60 + d.getMinutes();

export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMinutes = (d, n) => new Date(d.getTime() + n * 60000);
export const atMinutes = (day, min) => { const x = startOfDay(day); x.setMinutes(min); return x; };
export const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const startOfWeek = (d) => { const x = startOfDay(d); const dow = (x.getDay() + 6) % 7; return addDays(x, -dow); }; // segunda-feira
export const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && aEnd > bStart;
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const fmt = (opts) => new Intl.DateTimeFormat('pt-BR', opts);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const weekdayShort = (d) => cap(fmt({ weekday: 'short' }).format(d).replace('.', ''));
export const weekdayLong = (d) => cap(fmt({ weekday: 'long' }).format(d));
export const monthShort = (d) => fmt({ month: 'short' }).format(d).replace('.', '');
export const longDate = (d) => cap(fmt({ weekday: 'long', day: 'numeric', month: 'long' }).format(d));
export const shortDate = (d) => fmt({ day: '2-digit', month: 'short' }).format(d).replace('.', '');
export const monthYear = (d) => cap(fmt({ month: 'long', year: 'numeric' }).format(d));

export const money = (v) => (v === 0 ? 'Grátis' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(v));
export const duration = (min) => {
  const h = Math.floor(min / 60), m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h}h${pad(m)}` : `${h}h`;
};

export const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const maskPhone = (v) => {
  const d = v.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
};

// PRNG determinístico (mulberry32) para gerar dados de demonstração estáveis.
export const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/* ───────────── Fuso do estúdio ─────────────
 * Datas vindas da API são instantes (ms). Para exibir e agrupar pelo relógio do estúdio,
 * independentemente do fuso do navegador, usamos um Date "deslocado": seus métodos locais
 * (getHours, getDate…) devolvem a hora de parede do estúdio. Nunca envie esses objetos de volta à API.
 */
let studioTz = 'America/Sao_Paulo';
export const setTimezone = (tz) => { if (tz) studioTz = tz; };
const tzFmt = new Map();
function tzOffsetMin(ms) {
  if (!tzFmt.has(studioTz)) {
    tzFmt.set(studioTz, new Intl.DateTimeFormat('en-US', { timeZone: studioTz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }
  const p = Object.fromEntries(tzFmt.get(studioTz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}
/** Instante (ms) → Date cujos campos locais mostram a hora do estúdio. */
export const zdate = (ms) => {
  const d = new Date(ms);
  return new Date(ms + (tzOffsetMin(ms) + d.getTimezoneOffset()) * 60000);
};
export const znow = () => zdate(Date.now());
