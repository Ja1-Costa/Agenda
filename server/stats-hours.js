// Financeiro por horário: valor dos serviços em cada faixa de uma hora e ocupação por dia da semana. Só leitura.
// Usa as mesmas regras do Financeiro (stats.js): realizado, previsto e "sem baixa" nunca se misturam; cancelado não conta.
import { db, EST, getPros, getServices } from './db.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { between, range, split } from './stats.js';
import { addDays, dayKey, MIN, minutesOfDay, startOfDay, toMin } from './time.js';

const DAY_MIN = 1440;
const money = (c) => c / 100;

/** Reparte o valor pelos minutos em cada faixa. Trabalha em centavos acumulados: a soma das partes é sempre o valor inteiro. */
export function shareByHour(start, end, price) {
  const total = Math.round(price * 100), from = minutesOfDay(new Date(start)), length = Math.max(1, Math.round((end - start) / MIN)), out = [];
  for (let m = from, paid = 0; m < from + length;) {
    const next = Math.min((Math.floor(m / 60) + 1) * 60, from + length), upTo = Math.round((total * (next - from)) / length);
    out.push({ hour: Math.floor(m / 60) % 24, cents: upTo - paid });
    paid = upTo; m = next;
  }
  return out;
}

/** O expediente guardado é só o atual. Se o cadastro mudou depois de um dia já passado, a disponibilidade daquele dia é uma estimativa. */
function changedSince(proIds, from) {
  if (+from >= +startOfDay(new Date())) return [];
  const last = db.prepare("SELECT MAX(created_at) AS at FROM audit_log WHERE establishment_id = ? AND target = ? AND action IN ('professional.created', 'professional.updated')");
  return proIds.filter((id) => last.get(EST, id).at > +from);
}

export function financeByHour(ctx, q, gapOf = () => null) {
  requirePerm(ctx, 'finance.view');
  const { mode, from, to } = range(q), proId = q.get('pro') || null, serviceId = q.get('service') || null;
  const all = getPros(EST, true);
  if (proId && !all.some((p) => p.id === proId)) throw new HttpError(404, 'Colaborador não encontrado');
  if (serviceId && !getServices(EST, true).some((s) => s.id === serviceId)) throw new HttpError(404, 'Serviço não encontrado');
  const booked = between(from, to, proId), rows = serviceId ? booked.filter((b) => b.service_id === serviceId) : booked, s = split(rows);

  /* ── Valores ── */
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, realized: 0, forecast: 0, count: 0, cells: Array.from({ length: 7 }, () => ({ booked: 0, available: 0 })) }));
  const weekdays = Array.from({ length: 7 }, () => 0);
  for (const [key, list] of [['realized', s.done], ['forecast', s.ahead]]) for (const b of list) {
    for (const x of shareByHour(b.start, b.end, b.price)) hours[x.hour][key] += x.cents;
    const at = new Date(b.start);
    hours[at.getHours()].count++; weekdays[at.getDay()]++; // cada atendimento conta uma vez, na faixa em que começa
  }

  /* ── Ocupação: minuto a minuto, por colaborador e dia ──
     disponível = expediente − intervalos − ausências − bloqueios, mais o que foi atendido fora disso; ocupado = atendimentos não cancelados */
  const team = all.filter((p) => p.active && (!proId || p.id === proId) && (!serviceId || p.services.includes(serviceId) || rows.some((b) => b.pro_id === p.id)));
  const blocks = db.prepare('SELECT pro_id, start, end FROM blocks WHERE establishment_id = ? AND start < ? AND end > ?').all(EST, +to, +from);
  let outside = false;
  for (const p of team) {
    const off = db.prepare('SELECT date_from, date_to FROM time_off WHERE pro_id = ?').all(p.id), mine = booked.filter((b) => b.pro_id === p.id), closed = blocks.filter((b) => b.pro_id === p.id);
    for (let d = new Date(from); d < to; d = addDays(d, 1)) {
      const next = +addDays(d, 1), w = d.getDay(), k = dayKey(d), h = p.hours[w], open = new Uint8Array(DAY_MIN), busy = new Uint8Array(DAY_MIN);
      const paint = (map, a, b, v) => map.fill(v, Math.max(0, a), Math.min(DAY_MIN, b)), span = (x) => [(x.start - d) / MIN, (x.end - d) / MIN];
      if (h && !off.some((o) => o.date_from <= k && k <= o.date_to)) {
        paint(open, toMin(h[0]), toMin(h[1]), 1);
        for (const [a, b] of p.breaks) paint(open, toMin(a), toMin(b), 0);
        for (const b of closed) if (b.start < next && b.end > +d) paint(open, ...span(b), 0);
      }
      for (const b of mine) if (b.start < next && b.end > +d) paint(busy, ...span(b), serviceId && b.service_id !== serviceId ? 1 : 2);
      for (let m = 0; m < DAY_MIN; m++) {
        if (!open[m] && !busy[m]) continue;
        if (!open[m]) outside = true;
        const c = hours[Math.floor(m / 60)].cells[w];
        c.available++;
        if (busy[m] === 2) c.booked++;
      }
    }
  }
  const used = hours.filter((x) => x.realized || x.forecast || x.count || x.cells.some((c) => c.available)).map((x) => x.hour);
  const shown = used.length ? hours.slice(Math.min(...used), Math.max(...used) + 1) : [];
  const gone = [...new Set(rows.map((b) => b.pro_id))].filter((id) => !all.find((p) => p.id === id)?.active);
  const names = (ids) => ids.map((id) => all.find((p) => p.id === id)?.name).filter(Boolean);
  const changed = changedSince(team.map((p) => p.id), from), available = shown.some((x) => x.cells.some((c) => c.available));
  return {
    gap: gapOf(+from, +to), period: mode, from: dayKey(from), to: dayKey(addDays(to, -1)), pro: proId, service: serviceId,
    hours: shown.map((x) => ({ ...x, realized: money(x.realized), forecast: money(x.forecast) })), weekdays,
    realized: money(s.done.reduce((t, b) => t + Math.round(b.price * 100), 0)), forecast: money(s.ahead.reduce((t, b) => t + Math.round(b.price * 100), 0)),
    count: s.done.length + s.ahead.length, openCount: s.open.length, open: money(s.open.reduce((t, b) => t + Math.round(b.price * 100), 0)),
    // inactive: atendeu no período, mas não tem mais expediente para comparar. Entra nos valores e fica fora da ocupação
    occupancy: { status: !available ? 'unavailable' : changed.length || outside || gone.length ? 'estimated' : 'exact', changed: names(changed), outside, inactive: names(gone) },
  };
}
