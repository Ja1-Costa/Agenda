// Painel: métricas da semana, comparação com a semana anterior, projeção e comissões.
import { db, getPros, getServices, getSettings } from './db.js';
import { busyIntervals } from './google.js';
import { HttpError } from './http-error.js';
import { toPublicBooking } from './booking.js';
import { addDays, dayKey, parseDay, startOfWeek, toMin } from './time.js';

export function commissionResolver() {
  const settings = getSettings();
  const rules = new Map(db.prepare('SELECT * FROM commission_rules').all().map((r) => [`${r.pro_id}:${r.service_id}`, r.percent]));
  return (proId, serviceId) => rules.get(`${proId}:${serviceId}`) ?? rules.get(`${proId}:*`) ?? settings.defaultCommission;
}

function openMinutes(pro, day) {
  const h = pro.hours[day.getDay()];
  if (!h) return 0;
  return toMin(h[1]) - toMin(h[0]) - pro.breaks.reduce((s, [a, b]) => s + toMin(b) - toMin(a), 0);
}

export async function dashboard(user, query) {
  if (user.role === 'client') throw new HttpError(403, 'Área restrita à equipe');
  const allPros = getPros();
  let scope;
  if (user.role === 'professional') scope = allPros.filter((p) => p.id === user.pro_id);
  else {
    const want = query.get('pro') || 'all';
    scope = want === 'all' ? allPros : allPros.filter((p) => p.id === want);
  }
  if (!scope.length) throw new HttpError(404, 'Profissional não encontrado');
  const ids = scope.map((p) => p.id);

  const now = Date.now();
  const ws = startOfWeek(parseDay(query.get('week')) || new Date());
  const we = addDays(ws, 7);
  const ps = addDays(ws, -7);
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM bookings WHERE status = 'confirmed' AND pro_id IN (${marks}) AND start >= ? AND start < ? ORDER BY start`)
    .all(...ids, +ps, +we);
  const pct = commissionResolver();

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(ws, i), next = addDays(d, 1), prevD = addDays(d, -7), prevNext = addDays(prevD, 1);
    const cur = rows.filter((b) => b.start >= +d && b.start < +next);
    const prev = rows.filter((b) => b.start >= +prevD && b.start < +prevNext);
    const sum = (list) => list.reduce((s, b) => s + b.price, 0);
    const mins = (list) => list.reduce((s, b) => s + (b.end - b.start) / 60000, 0);
    const revenue = sum(cur), prevRevenue = sum(prev);
    const past = +next <= now;
    days.push({
      date: dayKey(d), past, today: +d <= now && now < +next,
      revenue, count: cur.length, bookedMin: mins(cur),
      prevRevenue, prevCount: prev.length, prevBookedMin: mins(prev),
      openMin: scope.reduce((s, p) => s + openMinutes(p, d), 0),
      // Projeção: dia encerrado = realizado; dia por vir = o maior entre o já agendado e o mesmo dia da semana anterior.
      projected: past ? revenue : Math.max(revenue, prevRevenue),
      projectedCount: past ? cur.length : Math.max(cur.length, prev.length),
    });
  }

  const total = (k) => days.reduce((s, d) => s + d[k], 0);
  const revenue = total('revenue'), prevRevenue = total('prevRevenue'), projected = total('projected');
  const openMin = total('openMin');
  const weekRows = rows.filter((b) => b.start >= +ws);

  const commissions = scope.map((p) => {
    const mine = weekRows.filter((b) => b.pro_id === p.id);
    const rev = mine.reduce((s, b) => s + b.price, 0);
    const com = mine.reduce((s, b) => s + (b.price * pct(p.id, b.service_id)) / 100, 0);
    return {
      proId: p.id, name: p.name, category: p.category, count: mine.length, revenue: rev,
      commission: Math.round(com * 100) / 100, house: Math.round((rev - com) * 100) / 100,
      effectivePct: rev ? Math.round((com / rev) * 1000) / 10 : pct(p.id, '*'),
    };
  });

  let external = [];
  if (scope.length === 1) {
    const owner = db.prepare('SELECT * FROM users WHERE pro_id = ? AND refresh_token IS NOT NULL LIMIT 1').get(scope[0].id);
    try { external = await busyIntervals(owner, +ws, +we); } catch (err) { console.warn('[google] busy:', err.message); }
  }

  const upcoming = db.prepare(`SELECT * FROM bookings WHERE status = 'confirmed' AND pro_id IN (${marks}) AND end > ? ORDER BY start LIMIT 8`)
    .all(...ids, now).map((b) => toPublicBooking(b, true));

  const todayKey = dayKey(new Date());
  const today = days.find((d) => d.date === todayKey);

  return {
    scope: scope.length === 1 ? scope[0].id : 'all',
    weekStart: dayKey(ws),
    days,
    totals: {
      revenue, prevRevenue, projected,
      projectedDelta: prevRevenue ? (projected - prevRevenue) / prevRevenue : null,
      revenueDelta: prevRevenue ? (revenue - prevRevenue) / prevRevenue : null,
      count: total('count'), prevCount: total('prevCount'), projectedCount: total('projectedCount'),
      occupancy: openMin ? total('bookedMin') / openMin : 0,
      prevOccupancy: openMin ? total('prevBookedMin') / openMin : 0,
      ticket: weekRows.length ? revenue / weekRows.length : 0,
      todayCount: today ? today.count : null,
      commission: commissions.reduce((s, c) => s + c.commission, 0),
    },
    commissions,
    appointments: weekRows.map((b) => toPublicBooking(b, true)),
    external: external.map((e) => ({ start: e.start, end: e.end, title: e.title })),
    upcoming,
    services: getServices(true).map((s) => ({ id: s.id, name: s.name })),
  };
}
