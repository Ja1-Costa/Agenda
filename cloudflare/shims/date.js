// O relógio do Cloudflare é sempre UTC, e o servidor faz contas no fuso do estabelecimento (no Node, por process.env.TZ).
// Esta Date é a comum, com a parte "local" calculada no fuso configurado.
import { env } from './state.js';

const Native = globalThis.Date, HOUR = 3600_000, cache = new Map();
let zone = null, format = null;
const tz = () => env.TIMEZONE || 'America/Sao_Paulo';

/** Quanto somar ao horário UTC, em ms, naquela hora. */
function offset(t) {
  if (zone !== tz()) { zone = tz(); cache.clear(); format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); }
  const slot = Math.floor(t / HOUR);
  let off = cache.get(slot);
  if (off === undefined) {
    const at = slot * HOUR, p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
    off = Native.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at;
    if (cache.size > 20_000) cache.clear();
    cache.set(slot, off);
  }
  return off;
}
/** Horário de parede (como se fosse UTC) → instante. */
const instant = (wall) => { if (Number.isNaN(wall)) return NaN; const guess = wall - offset(wall); return wall - offset(guess); };
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const read = (s) => (typeof s === 'string' && LOCAL.test(s) ? instant(Native.parse(`${s}Z`)) : typeof s === 'string' ? Native.parse(s) : s);

class ZonedDate extends Native {
  constructor(...a) { if (!a.length) super(); else if (a.length === 1) super(read(a[0] instanceof Native ? a[0].getTime() : a[0])); else super(instant(Native.UTC(...a))); }
  static parse(s) { return read(s); }
}
const wall = (d) => new Native(d.getTime() + offset(d.getTime()));
for (const f of ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
  ZonedDate.prototype[`get${f}`] = function get() { const t = this.getTime(); return Number.isNaN(t) ? NaN : wall(this)[`getUTC${f}`](); };
  if (f !== 'Day') ZonedDate.prototype[`set${f}`] = function set(...v) { const w = wall(this); w[`setUTC${f}`](...v); return this.setTime(instant(w.getTime())); };
}
for (const f of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
  ZonedDate.prototype[f] = function text(locale, options = {}) { return Native.prototype[f].call(this, locale, { timeZone: tz(), ...options }); };
}
export { ZonedDate as Date };
