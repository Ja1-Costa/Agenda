// Motor de recorrência DETERMINÍSTICO (sem IA). Funções puras: mesma entrada → mesma saída.
//
// Entrada: atendimentos realizados do cliente, catálogo de serviços (frequência esperada e se o
// serviço é recorrente ou esporádico), regras do estabelecimento e a data de referência.
const DAY = 86400_000;

export const CLASSES = {
  new: 'Novo',
  recurring: 'Recorrente',
  due_soon: 'Próximo do retorno',
  overdue: 'Retorno atrasado',
  inactive: 'Inativo',
  recovered: 'Recuperado',
  sporadic: 'Esporádico',
  no_visits: 'Sem atendimento',
};

const startOfDayMs = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return +d; };
export const daysBetween = (a, b) => Math.round((startOfDayMs(b) - startOfDayMs(a)) / DAY);

export function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const mode = (items) => {
  const count = new Map();
  let best = null, bestN = 0;
  for (const it of items) {
    const n = (count.get(it) || 0) + 1;
    count.set(it, n);
    if (n > bestN || (n === bestN && it === items[items.length - 1])) { best = it; bestN = n; } // empate: o mais recente
  }
  return best;
};

/** Intervalos (em dias) entre visitas consecutivas, juntando visitas do mesmo dia. */
export function intervals(visitStarts) {
  const days = [...new Set(visitStarts.map(startOfDayMs))].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < days.length; i++) out.push(Math.round((days[i] - days[i - 1]) / DAY));
  return out;
}

export const tolerance = (interval, rules) => Math.max(rules.toleranceMinDays, Math.round(interval * rules.tolerancePct));

/**
 * @param visits    [{ start, serviceId, proId, price }] — SOMENTE atendimentos realizados
 * @param services  Map serviceId → { recurrence: 'recurring'|'sporadic', expected_days, price, name }
 * @param rules     regras do CRM do estabelecimento
 * @param now       data de referência (ms)
 */
export function analyze(visits, services, rules, now = Date.now()) {
  const sorted = [...visits].sort((a, b) => a.start - b.start);
  const recurringVisits = sorted.filter((v) => services.get(v.serviceId)?.recurrence !== 'sporadic');
  const base = {
    visits: sorted.length,
    firstVisit: sorted[0]?.start ?? null,
    lastVisit: sorted.at(-1)?.start ?? null,
    revenue: sorted.reduce((s, v) => s + (v.price || 0), 0),
  };
  base.ticket = sorted.length ? base.revenue / sorted.length : 0;
  base.preferredPro = mode(sorted.slice(-6).map((v) => v.proId));
  base.habitualService = mode((recurringVisits.length ? recurringVisits : sorted).slice(-5).map((v) => v.serviceId));

  if (!sorted.length) return { ...base, cls: 'no_visits', interval: null, intervalSource: null, nextExpected: null, daysSinceLast: null, daysLate: 0, recurring: false };
  const daysSinceLast = daysBetween(base.lastVisit, now);
  // Quem só fez serviços esporádicos (ex.: tatuagem) não entra nas regras de retorno.
  if (!recurringVisits.length) return { ...base, cls: 'sporadic', interval: null, intervalSource: null, nextExpected: null, daysSinceLast, daysLate: 0, recurring: false };

  const gaps = intervals(recurringVisits.map((v) => v.start));
  const uniqueVisits = gaps.length + 1;
  let interval, intervalSource;
  if (uniqueVisits >= rules.minVisitsForHabit) {
    interval = Math.round(median(gaps));
    intervalSource = 'historico';
  } else {
    interval = services.get(base.habitualService)?.expected_days || rules.defaultIntervalDays;
    intervalSource = services.get(base.habitualService)?.expected_days ? 'servico' : 'padrao';
  }
  interval = Math.max(1, interval);
  const lastRecurring = recurringVisits.at(-1).start;
  const sinceRecurring = daysBetween(lastRecurring, now);
  const tol = tolerance(interval, rules);
  const nextExpected = lastRecurring + interval * DAY;
  const daysLate = Math.max(0, sinceRecurring - interval);
  const inactiveAfter = Math.max(rules.inactiveMinDays, interval * rules.inactiveMultiplier);

  // Recuperado: o último retorno veio depois de um intervalo que já seria "atrasado" pelo hábito anterior.
  let recoveredAt = null;
  if (gaps.length >= 1) {
    const lastGap = gaps.at(-1);
    const prior = gaps.slice(0, -1);
    const priorInterval = prior.length + 1 >= rules.minVisitsForHabit ? Math.round(median(prior))
      : services.get(base.habitualService)?.expected_days || rules.defaultIntervalDays;
    if (lastGap > priorInterval + tolerance(priorInterval, rules) && sinceRecurring <= rules.recoveredWindowDays) recoveredAt = lastRecurring;
  }

  let cls;
  if (sinceRecurring > inactiveAfter) cls = 'inactive';
  else if (sinceRecurring > interval + tol) cls = 'overdue';
  else if (sinceRecurring >= interval - rules.dueSoonDays) cls = 'due_soon';
  else if (recoveredAt) cls = 'recovered';
  else if (uniqueVisits === 1) cls = 'new';
  else cls = 'recurring';

  return { ...base, cls, interval, intervalSource, tolerance: tol, nextExpected, daysSinceLast, daysLate, inactiveAfter, recoveredAt, recurring: true, gaps };
}

/** Receita potencial: preço atual do serviço habitual; sem ele, o ticket médio. Não é faturamento. */
export function potentialValue(a, services) {
  const svc = services.get(a.habitualService);
  return svc && svc.price > 0 ? svc.price : Math.round(a.ticket);
}

/**
 * Prioridade de contato = urgência × valor potencial.
 * Urgência: próximo do retorno 0,5 · atrasado 1 a 2 (cresce com o atraso relativo) ·
 * inativo 0,8 caindo até 0,2 (quanto mais tempo parado, menor a chance de voltar).
 */
export function priority(a, potential) {
  if (!a.recurring || !a.interval) return 0;
  let urgency = 0;
  if (a.cls === 'due_soon') urgency = 0.5;
  else if (a.cls === 'overdue') urgency = 1 + Math.min(1, a.daysLate / a.interval);
  else if (a.cls === 'inactive') urgency = Math.max(0.2, 0.8 - ((a.daysSinceLast / a.inactiveAfter) - 1) * 0.3);
  return Math.round((potential || 1) * urgency * 100) / 100;
}
