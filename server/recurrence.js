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

const nextOn = (last, interval) => { const d = new Date(last); d.setDate(d.getDate() + interval); return +d; };

/** Situação de UM serviço para um cliente. A frequência sai só das visitas a este serviço. */
function analyzeService(serviceId, visits, expected, rules, now, booked) {
  const gaps = intervals(visits.map((x) => x.start)), enough = gaps.length + 1 >= rules.minVisitsForHabit;
  // Mediana: uma viagem ou férias não distorce a frequência habitual
  const interval = Math.max(1, Math.round(enough ? median(gaps) : expected));
  const last = visits.at(-1).start, since = daysBetween(last, now), soon = Math.min(rules.dueSoonDays, Math.ceil(interval / 3));
  let cls = 'recurring';
  if (since > Math.max(rules.inactiveDays, interval * 2)) cls = 'inactive';
  else if (since > interval + rules.toleranceDays) cls = 'overdue';
  else if (since >= interval - soon) cls = 'due_soon';
  // Já marcou este serviço: não há retorno a pedir
  if (booked) cls = 'recurring';
  return {
    serviceId, cls, booked, visits: visits.length, lastVisit: last, daysSince: since, interval, intervalSource: enough ? 'historico' : 'servico',
    nextExpected: nextOn(last, interval), daysLate: booked ? 0 : Math.max(0, since - interval), proId: mostCommon(visits.map((x) => x.proId)),
  };
}

/**
 * Cada serviço com retorno periódico tem a própria frequência; o resumo do cliente mostra o serviço que mais pede atenção.
 * @param visits    [{ start, serviceId, proId, price }] — atendimentos realizados
 * @param services  Map serviceId → { expected_days, active }  (null = sem retorno periódico; desativado não gera convite)
 * @param rules     { minVisitsForHabit, toleranceDays, dueSoonDays, inactiveDays }
 * @param booked    Set com os serviços que o cliente já tem marcados daqui para a frente
 */
export function analyze(visits, services, rules, now = Date.now(), booked = new Set()) {
  const list = visits.filter((x) => x.start <= now).sort((a, b) => a.start - b.start);
  const revenue = list.reduce((s, x) => s + (x.price || 0), 0);
  const base = {
    visits: list.length, firstVisit: list[0]?.start ?? null, lastVisit: list.at(-1)?.start ?? null, revenue, ticket: list.length ? revenue / list.length : 0,
    habitualService: mostCommon(list.map((x) => x.serviceId)), habitualPro: mostCommon(list.map((x) => x.proId)), lastService: list.at(-1)?.serviceId ?? null,
    daysSince: list.length ? daysBetween(list.at(-1).start, now) : null, services: [], service: null, interval: null, intervalSource: null, nextExpected: null, daysLate: 0,
  };
  if (!list.length) return { ...base, cls: 'none' };
  const calm = list.length === 1 ? 'new' : 'recurring';

  const byService = new Map();
  for (const x of list) if (services.get(x.serviceId)?.expected_days && services.get(x.serviceId).active !== false) byService.set(x.serviceId, [...(byService.get(x.serviceId) || []), x]);
  if (!byService.size) return { ...base, cls: calm };
  const all = [...byService].map(([id, own]) => analyzeService(id, own, services.get(id).expected_days, rules, now, booked.has(id)))
    .sort((a, b) => b.visits - a.visits || b.lastVisit - a.lastVisit || (a.serviceId < b.serviceId ? -1 : 1));

  // Atrasado > próximo > em dia. Inativo só quando nenhum serviço está em dia nem marcado.
  const focus = all.find((x) => x.cls === 'overdue') || all.find((x) => x.cls === 'due_soon') || all.find((x) => x.cls === 'recurring') || all[0];
  return { ...base, services: all, service: focus.serviceId, cls: focus.cls === 'recurring' ? calm : focus.cls, interval: focus.interval, intervalSource: focus.intervalSource, nextExpected: focus.nextExpected, daysLate: focus.daysLate };
}
