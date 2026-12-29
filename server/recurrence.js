// Motor de recorrência DETERMINÍSTICO (sem IA). Funções puras: mesma entrada → mesma saída.
// Entrada: SOMENTE atendimentos realizados. Cancelados, faltas e agendamentos futuros não contam.
const DAY = 86400_000;

export const CLASSES = {
  overdue: 'Retorno atrasado',
  due_soon: 'Retorno próximo',
  recurring: 'Recorrente',
  new: 'Novo',
  inactive: 'Inativo',
  none: 'Sem atendimentos',
};

const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return +d; };
export const daysBetween = (a, b) => Math.round((dayStart(b) - dayStart(a)) / DAY);

export function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** O valor mais frequente; empate fica com o mais recente. */
function mostCommon(items) {
  const count = new Map();
  let best = null;
  for (const it of items) {
    count.set(it, (count.get(it) || 0) + 1);
    if (best === null || count.get(it) >= count.get(best)) best = it;
  }
  return best;
}

/** Intervalos (em dias) entre visitas consecutivas, juntando visitas do mesmo dia. */
export function intervals(starts) {
  const days = [...new Set(starts.map(dayStart))].sort((a, b) => a - b);
  return days.slice(1).map((d, i) => Math.round((d - days[i]) / DAY));
}

/**
 * @param visits    [{ start, serviceId, proId, price }] — atendimentos realizados
 * @param services  Map serviceId → { expected_days }  (null = serviço sem retorno periódico, ex.: tatuagem)
 * @param rules     { minVisitsForHabit, toleranceDays, dueSoonDays, inactiveDays }
 */
export function analyze(visits, services, rules, now = Date.now()) {
  const list = visits.filter((x) => x.start <= now).sort((a, b) => a.start - b.start);
  const revenue = list.reduce((s, x) => s + (x.price || 0), 0);
  const base = {
    visits: list.length, firstVisit: list[0]?.start ?? null, lastVisit: list.at(-1)?.start ?? null, revenue, ticket: list.length ? revenue / list.length : 0,
    habitualService: mostCommon(list.map((x) => x.serviceId)), habitualPro: mostCommon(list.map((x) => x.proId)), lastService: list.at(-1)?.serviceId ?? null,
    interval: null, intervalSource: null, nextExpected: null, daysSince: null, daysLate: 0,
  };
  if (!list.length) return { ...base, cls: 'none' };
  base.daysSince = daysBetween(base.lastVisit, now);

  // Só serviços com retorno periódico formam a frequência do cliente
  const periodic = list.filter((x) => services.get(x.serviceId)?.expected_days);
  if (!periodic.length) return { ...base, cls: list.length === 1 ? 'new' : 'recurring' };
  const gaps = intervals(periodic.map((x) => x.start));
  const enough = gaps.length + 1 >= rules.minVisitsForHabit;
  // Mediana: uma viagem ou férias não distorce a frequência habitual
  const interval = Math.max(1, Math.round(enough ? median(gaps) : services.get(mostCommon(periodic.map((x) => x.serviceId))).expected_days));
  const last = periodic.at(-1).start;
  const since = daysBetween(last, now);
  const soon = Math.min(rules.dueSoonDays, Math.ceil(interval / 3));

  let cls = 'recurring';
  if (since > Math.max(rules.inactiveDays, interval * 2)) cls = 'inactive';
  else if (since > interval + rules.toleranceDays) cls = 'overdue';
  else if (since >= interval - soon) cls = 'due_soon';
  else if (list.length === 1) cls = 'new';
  const next = new Date(last); next.setDate(next.getDate() + interval);
  return { ...base, cls, interval, intervalSource: enough ? 'historico' : 'servico', nextExpected: +next, daysLate: Math.max(0, since - interval) };
}
