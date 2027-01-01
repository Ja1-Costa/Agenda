// Dashboard e financeiro. Três valores que nunca se misturam:
//   realizado — atendimentos marcados como "realizado" (preço e comissão congelados);
//   previsto  — confirmados que ainda vão acontecer;
//   em aberto — confirmados cujo horário passou e ninguém deu baixa (não entram em nenhum dos dois).
import { pendingClose, toPublicBooking } from './booking.js';
import { returnStats } from './crm.js';
import { commissionOf, commissionResolver, db, EST, getPros } from './db.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { alerts } from './alerts.js';
import { addDays, dayKey, parseDay, startOfDay, startOfWeek, toMin } from './time.js';

const cents = (n) => Math.round(n * 100) / 100;
const sum = (list, f) => cents(list.reduce((s, b) => s + f(b), 0));
export const between = (from, to, proId = null) => db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND start >= ? AND start < ? AND status <> 'cancelled' ${proId ? 'AND pro_id = ?' : ''} ORDER BY start`).all(...[EST, +from, +to, ...(proId ? [proId] : [])]);

const cancelled = (from, to) => db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE establishment_id = ? AND start >= ? AND start < ? AND status = 'cancelled'").get(EST, +from, +to).n;

/** Separa uma lista de agendamentos nos três valores. */
export function split(rows, now = Date.now()) {
  const done = rows.filter((b) => b.status === 'completed');
  const ahead = rows.filter((b) => b.status === 'confirmed' && b.end > now);
  const open = rows.filter((b) => b.status === 'confirmed' && b.end <= now);
  return { done, ahead, open, noShow: rows.filter((b) => b.status === 'no_show') };
}

/** Minutos de trabalho oferecidos: expediente − intervalos − ausências − bloqueios. */
function capacity(from, to) {
  let min = 0;
  const blocks = db.prepare('SELECT pro_id, start, end FROM blocks WHERE establishment_id = ? AND start < ? AND end > ?').all(EST, +to, +from);
  for (const p of getPros(EST)) {
    const off = db.prepare('SELECT date_from, date_to FROM time_off WHERE pro_id = ?').all(p.id);
    for (let d = new Date(from); d < to; d = addDays(d, 1)) {
      const h = p.hours[d.getDay()], k = dayKey(d);
      if (!h || off.some((o) => o.date_from <= k && k <= o.date_to)) continue;
      // Minuto a minuto do expediente em passos de 5: intervalo e bloqueio podem se sobrepor
      const mine = blocks.filter((b) => b.pro_id === p.id && b.start < +addDays(d, 1) && b.end > +d).map((b) => [(b.start - d) / 60000, (b.end - d) / 60000]);
      const closed = [...p.breaks.map(([a, b]) => [toMin(a), toMin(b)]), ...mine];
      for (let m = toMin(h[0]); m < toMin(h[1]); m += 5) if (!closed.some(([a, b]) => m >= a && m < b)) min += 5;
    }
  }
  return min;
}
const occupancy = (from, to) => { const cap = capacity(from, to); return cap ? Math.min(1, sum(between(from, to), (b) => (b.end - b.start) / 60000) / cap) : null; };

export function dashboard(ctx) {
  requirePerm(ctx, 'dashboard.view');
  const now = Date.now(), today = startOfDay(new Date()), tomorrow = addDays(today, 1);
  const day = between(today, tomorrow);
  const s = split(day, now);
  const back = returnStats(now);
  const out = {
    today: { total: day.length, done: s.done.length, ahead: s.ahead.length, open: s.open.length, noShow: s.noShow.length, cancelled: cancelled(today, tomorrow), occupancy: occupancy(today, tomorrow) },
    next: db.prepare("SELECT * FROM bookings WHERE establishment_id = ? AND status = 'confirmed' AND end > ? ORDER BY start LIMIT 6").all(EST, now).map((b) => toPublicBooking(b, true)),
    pending: pendingClose().length, overdueClients: back.overdue, returnRate: back.rate, returnBase: back.base, syncProblems: alerts(now).length, finance: null,
  };
  if (ctx.perms.has('finance.view')) {
    const from = new Date(today.getFullYear(), today.getMonth(), 1), to = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    const m = split(between(from, to), now);
    const prevFrom = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const sameDay = new Date(Math.min(+new Date(prevFrom.getFullYear(), prevFrom.getMonth(), today.getDate(), 23, 59, 59), +from - 1));
    const pct = commissionResolver(EST);
    out.finance = {
      month: dayKey(from), realized: sum(m.done, (b) => b.price), realizedCount: m.done.length, previous: sum(split(between(prevFrom, sameDay), now).done, (b) => b.price),
      forecast: sum(m.ahead, (b) => b.price), forecastCount: m.ahead.length, ticket: m.done.length ? cents(sum(m.done, (b) => b.price) / m.done.length) : null,
      commissions: sum(m.done, (b) => b.commission_value ?? 0), commissionsForecast: sum(m.ahead, (b) => commissionOf(b.price, pct(b.pro_id, b.service_id))), occupancy: occupancy(from, to),
    };
  }
  return out;
}

export function range(q) {
  const mode = q.get('period') === 'week' ? 'week' : 'month';
  const base = parseDay(q.get('date')) || new Date();
  const from = mode === 'week' ? startOfWeek(base) : new Date(base.getFullYear(), base.getMonth(), 1);
  const to = mode === 'week' ? addDays(from, 7) : new Date(from.getFullYear(), from.getMonth() + 1, 1);
  const prev = mode === 'week' ? addDays(from, -7) : new Date(from.getFullYear(), from.getMonth() - 1, 1);
  return { mode, from, to, prev };
}

export function finance(ctx, q, gapOf = () => null) {
  requirePerm(ctx, 'finance.view');
  const { mode, from, to, prev } = range(q);
  const now = Date.now(), rows = between(from, to), before = between(prev, from), pct = commissionResolver(EST);
  const s = split(rows, now), p = split(before, now);
  const money = (list) => sum(list, (b) => b.price);
  const days = [];
  for (let d = new Date(from), i = 0; d < to; d = addDays(d, 1), i++) {
    const on = (list, day) => list.filter((b) => b.start >= +day && b.start < +addDays(day, 1));
    const prevDay = addDays(prev, i);
    days.push({ date: dayKey(d), realized: money(on(s.done, d)), forecast: money(on(s.ahead, d)), previous: prevDay < from ? money(on(p.done, prevDay)) : 0 });
  }
  // Ritmo da semana anterior: dia que passou vale o realizado; dia por vir, o maior entre o marcado e o mesmo dia da semana anterior
  const today = dayKey(new Date());
  const projection = mode === 'week' ? cents(days.reduce((t, d) => t + (d.date < today ? d.realized : Math.max(d.realized + d.forecast, d.previous)), 0)) : null;
  const pros = getPros(EST, true).map((pro) => {
    const mine = split(rows.filter((b) => b.pro_id === pro.id), now);
    return {
      id: pro.id, name: pro.name, photo: pro.photo, active: pro.active, count: mine.done.length, realized: money(mine.done), commission: sum(mine.done, (b) => b.commission_value ?? 0),
      forecast: money(mine.ahead), forecastCommission: sum(mine.ahead, (b) => commissionOf(b.price, pct(b.pro_id, b.service_id))), rate: pct(pro.id, '*'),
    };
  }).filter((x) => x.active || x.count || x.forecast);
  const services = new Map();
  for (const b of s.done) { const x = services.get(b.service_id) || { name: b.service_name, count: 0, realized: 0 }; x.count++; x.realized = cents(x.realized + b.price); services.set(b.service_id, x); }
  const realized = money(s.done), commissions = sum(s.done, (b) => b.commission_value ?? 0);
  return {
    gap: gapOf(+from, +to),
    period: mode, from: dayKey(from), to: dayKey(addDays(to, -1)), days, projection,
    realized, realizedCount: s.done.length, previous: money(p.done), previousToDate: now < +to ? money(p.done.filter((b) => b.start < +prev + (now - +from))) : null, ticket: s.done.length ? cents(realized / s.done.length) : null, commissions, house: cents(realized - commissions),
    forecast: money(s.ahead), forecastCount: s.ahead.length, open: money(s.open), openCount: s.open.length, noShow: s.noShow.length, cancelled: cancelled(from, to), occupancy: occupancy(from, to),
    pros, services: [...services.values()].sort((a, b) => b.realized - a.realized).slice(0, 8),
  };
}

/* ───────────── Colaborador: só o que é dele ───────────── */
function ownPro(ctx) { if (!ctx.staff.pro_id) throw new HttpError(404, 'Sua conta não está ligada a uma agenda. Fale com o administrador.', { code: 'no_agenda' }); return ctx.staff.pro_id; }

export function myDay(ctx) {
  const proId = ownPro(ctx), now = Date.now(), today = startOfDay(new Date());
  const s = split(between(today, addDays(today, 1), proId), now);
  return {
    today: { total: s.done.length + s.ahead.length + s.open.length + s.noShow.length, done: s.done.length, ahead: s.ahead.length },
    next: db.prepare("SELECT * FROM bookings WHERE establishment_id = ? AND pro_id = ? AND status = 'confirmed' AND end > ? ORDER BY start LIMIT 8").all(EST, proId, now).map((b) => toPublicBooking(b, true)),
    pending: pendingClose(proId).slice(0, 20).map((b) => toPublicBooking(b, true)),
  };
}

export function myHistory(ctx, q) {
  const proId = ownPro(ctx), offset = Math.min(Math.max(Math.trunc(Number(q.get('offset'))) || 0, 0), 1e6); // o SQLite recusa OFFSET fracionado
  const where = "establishment_id = ? AND pro_id = ? AND status IN ('completed','no_show','cancelled') AND start < ?";
  const args = [EST, proId, Date.now()];
  return { total: db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE ${where}`).get(...args).n, items: db.prepare(`SELECT * FROM bookings WHERE ${where} ORDER BY start DESC LIMIT 30 OFFSET ?`).all(...args, offset).map((b) => toPublicBooking(b, true)) };
}

export function myCommissions(ctx, q) {
  const proId = ownPro(ctx), { mode, from, to } = range(q), now = Date.now(), pct = commissionResolver(EST);
  const s = split(between(from, to, proId), now);
  return {
    period: mode, from: dayKey(from), to: dayKey(addDays(to, -1)), realized: sum(s.done, (b) => b.commission_value ?? 0), services: sum(s.done, (b) => b.price), count: s.done.length,
    forecast: sum(s.ahead, (b) => commissionOf(b.price, pct(b.pro_id, b.service_id))), forecastCount: s.ahead.length, open: s.open.length,
    items: s.done.reverse().map((b) => ({ id: b.id, start: b.start, serviceName: b.service_name, clientName: b.client_name, price: b.price, pct: b.commission_pct, value: b.commission_value })),
  };
}
