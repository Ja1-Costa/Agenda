// Motor de recorrência: funções puras, sem servidor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, CLASSES, daysBetween, intervals, median } from '../server/recurrence.js';

process.env.TZ = 'America/Sao_Paulo';
const D = (s) => new Date(`${s}T10:00:00`).getTime();
const services = new Map([['padrao', { expected_days: 21, price: 60 }], ['manutencao', { expected_days: 14, price: 45 }], ['avulso', { expected_days: null, price: 900 }]]);
const rules = { minVisitsForHabit: 3, toleranceDays: 3, dueSoonDays: 7, inactiveDays: 90 }; // os padrões do servidor
const visits = (dates, serviceId = 'padrao', proId = 'rafael') => dates.map((d) => ({ start: D(d), serviceId, proId, price: services.get(serviceId).price }));
const EVERY20 = visits(['2026-10-01', '2026-10-21', '2026-11-10', '2026-11-30']);

test('visitas a cada 20 dias → frequência de 20 dias e próxima data prevista', () => {
  assert.deepEqual(intervals(EVERY20.map((x) => x.start)), [20, 20, 20]);
  const a = analyze(EVERY20, services, rules, D('2026-12-05'));
  assert.deepEqual([a.interval, a.intervalSource, a.cls, a.visits, a.ticket, a.revenue], [20, 'historico', 'recurring', 4, 60, 240]);
  assert.equal(a.nextExpected, D('2026-12-20'));
});

test('João: a cada 30 dias, última há 38 → atraso de 8', () => {
  const a = analyze(visits(['2026-07-01', '2026-07-31', '2026-08-30', '2026-09-29']), services, rules, D('2026-11-06'));
  assert.deepEqual([a.interval, a.daysSince, a.daysLate, a.cls], [30, 38, 8, 'overdue']);
});

test('a mediana resiste a um intervalo fora da curva', () => {
  assert.equal(median([20, 21, 19, 60]), 20.5);
  assert.equal(median([]), null);
  assert.equal(analyze(visits(['2026-07-01', '2026-07-21', '2026-08-10', '2026-10-09', '2026-10-29']), services, rules, D('2026-11-05')).interval, 20);
});

test('a situação muda com o tempo, conforme as tolerâncias', () => {
  const at = (d, r = rules) => analyze(EVERY20, services, r, D(d)).cls; // última: 30/11
  assert.equal(at('2026-12-12'), 'recurring');
  assert.equal(at('2026-12-13'), 'due_soon', '7 dias antes');
  assert.equal(at('2026-12-23'), 'due_soon', 'dentro da folga de 3 dias');
  assert.equal(at('2026-12-24'), 'overdue');
  assert.equal(at('2027-02-28'), 'overdue', '90 dias');
  assert.equal(at('2027-03-01'), 'inactive', '91 dias');
  assert.equal(at('2027-03-01', { ...rules, inactiveDays: 120 }), 'overdue', 'a regra do estabelecimento muda o resultado');
  assert.equal(at('2026-12-24', { ...rules, toleranceDays: 10 }), 'due_soon');
});

test('sem histórico suficiente usa a frequência esperada do serviço', () => {
  const a = analyze(visits(['2026-11-20'], 'manutencao'), services, rules, D('2026-11-25'));
  assert.deepEqual([a.cls, a.interval, a.intervalSource], ['new', 14, 'servico']);
  assert.equal(analyze(visits(['2026-11-01'], 'manutencao'), services, rules, D('2026-11-25')).cls, 'overdue');
  assert.equal(analyze(visits(['2026-11-01', '2026-11-06']), services, rules, D('2026-11-08')).intervalSource, 'servico', 'duas visitas ainda não são hábito');
});

test('serviço sem retorno periódico não gera atraso nem distorce a frequência', () => {
  const a = analyze(visits(['2025-03-01', '2026-01-10'], 'avulso'), services, rules, D('2026-12-01'));
  assert.deepEqual([a.cls, a.interval, a.nextExpected, a.daysLate], ['recurring', null, null, 0]);
  const mix = [...visits(['2026-10-01', '2026-10-21', '2026-11-10']), ...visits(['2026-10-15'], 'avulso')];
  assert.equal(analyze(mix, services, rules, D('2026-11-12')).interval, 20);
});

test('futuro não conta; duas visitas no mesmo dia são uma só para a frequência; vazio é "sem atendimentos"', () => {
  const now = D('2026-12-05');
  assert.deepEqual(analyze([...EVERY20, ...visits(['2027-01-10'])], services, rules, now), analyze(EVERY20, services, rules, now));
  assert.deepEqual(intervals([D('2026-10-01'), D('2026-10-01') + 3600_000, D('2026-10-21')]), [20]);
  assert.deepEqual([analyze([], services, rules).cls, analyze([], services, rules).ticket], ['none', 0]);
});

test('conta dias do calendário, não blocos de 24 horas', () => {
  assert.equal(daysBetween(new Date('2026-12-01T23:50:00').getTime(), new Date('2026-12-02T00:10:00').getTime()), 1);
  assert.equal(daysBetween(new Date('2026-12-01T00:10:00').getTime(), new Date('2026-12-01T23:50:00').getTime()), 0);
});

test('determinístico e sem depender da ordem de entrada', () => {
  assert.deepEqual(analyze(EVERY20, services, rules, D('2026-12-01')), analyze([...EVERY20].reverse(), services, rules, D('2026-12-01')));
  assert.ok(Object.keys(CLASSES).includes('overdue'));
});

/* ═════ Por serviço (1.1) ═════ */
test('serviços com periodicidades diferentes não se misturam: A a cada 15 dias, B a cada 90', () => {
  const s = new Map([['a', { expected_days: 20, price: 50 }], ['b', { expected_days: 60, price: 300 }]]), v = (id, dates) => dates.map((d) => ({ start: D(d), serviceId: id, proId: 'p', price: 10 }));
  const list = [...v('a', ['2026-09-01', '2026-09-16', '2026-10-01', '2026-10-16', '2026-10-31']), ...v('b', ['2026-03-05', '2026-06-03', '2026-09-01'])];
  const a = analyze(list, s, rules, D('2026-11-10')), by = Object.fromEntries(a.services.map((x) => [x.serviceId, x]));
  assert.deepEqual([by.a.interval, by.b.interval], [15, 90], 'cada serviço tem a própria frequência');
  assert.deepEqual([by.a.cls, by.b.cls], ['due_soon', 'recurring']);
  assert.equal(by.b.nextExpected, D('2026-11-30'));
  assert.deepEqual([a.service, a.interval, a.cls], ['a', 15, 'due_soon'], 'o resumo mostra o serviço que pede atenção');
  const late = analyze(list, s, rules, D('2026-12-10'));
  assert.deepEqual(late.services.filter((x) => x.cls === 'overdue').map((x) => [x.serviceId, x.daysLate]).sort(), [['a', 25], ['b', 10]]);
});

test('horário já marcado para o serviço tira só aquele serviço da lista de retorno', () => {
  const s = new Map([['a', { expected_days: 15 }], ['b', { expected_days: 30 }]]), v = (id, d) => ({ start: D(d), serviceId: id, proId: 'p', price: 10 });
  const list = [v('a', '2026-10-01'), v('b', '2026-09-20')], now = D('2026-11-05');
  assert.equal(analyze(list, s, rules, now).services.filter((x) => x.cls === 'overdue').length, 2);
  const a = analyze(list, s, rules, now, new Set(['a']));
  assert.deepEqual([a.service, a.cls, a.services.find((x) => x.serviceId === 'a').booked], ['b', 'overdue', true], 'marcou A: B continua atrasado');
  assert.equal(analyze(list, s, rules, now, new Set(['a', 'b'])).cls, 'recurring', 'tudo marcado: ninguém para chamar');
});

test('pouco histórico é estimativa por serviço, mesmo com muitas visitas em outro', () => {
  const s = new Map([['a', { expected_days: 20 }], ['b', { expected_days: 45 }]]), v = (id, d) => ({ start: D(d), serviceId: id, proId: 'p', price: 10 });
  const a = analyze([v('a', '2026-09-01'), v('a', '2026-09-19'), v('a', '2026-10-07'), v('b', '2026-10-07')], s, rules, D('2026-10-10'));
  assert.deepEqual(a.services.map((x) => [x.serviceId, x.interval, x.intervalSource, x.visits]), [['a', 18, 'historico', 3], ['b', 45, 'servico', 1]]);
});

test('serviço desativado não gera convite para voltar', () => {
  const v = (id, d) => ({ start: D(d), serviceId: id, proId: 'p', price: 10 }), a = analyze([v('velho', '2026-09-01'), v('novo', '2026-10-28')], new Map([['velho', { expected_days: 30, active: false }], ['novo', { expected_days: 30, active: true }]]), rules, D('2026-11-01'));
  assert.deepEqual([a.cls, a.service, a.services.length], ['recurring', 'novo', 1]);
});

/* ═════ V1.0: barba a cada 7 dias, corte a cada 30 ═════ */
const BC = new Map([['barba', { expected_days: 10 }], ['corte', { expected_days: 40 }], ['tatuagem', { expected_days: null }]]);
const every = (id, first, step, n) => Array.from({ length: n }, (_, i) => ({ start: D(first) + i * step * 86400_000, serviceId: id, proId: 'p', price: 50 }));

test('barba a cada 7 dias e corte a cada 30, inclusive no mesmo dia: cada um com a sua frequência, sem média', () => {
  const list = [...every('barba', '2026-08-01', 7, 13), ...every('corte', '2026-08-01', 30, 4)]; // 1º de agosto: os dois no mesmo dia
  const a = analyze(list, BC, rules, D('2026-11-05')), by = Object.fromEntries(a.services.map((s) => [s.serviceId, s]));
  assert.deepEqual([by.barba.interval, by.corte.interval], [7, 30]);
  assert.deepEqual([by.barba.cls, by.corte.cls], ['overdue', 'recurring'], 'um atrasado e outro em dia, ao mesmo tempo');
  assert.equal(a.service, 'barba');
});

test('serviço esporádico não vira oportunidade nem atrapalha os outros; atípico, falta de histórico e recuperação', () => {
  const now = D('2026-11-05'), a = analyze([...every('barba', '2026-10-01', 7, 5), ...every('tatuagem', '2026-01-10', 90, 3)], BC, rules, now);
  assert.deepEqual(a.services.map((s) => s.serviceId), ['barba']);
  const odd = analyze([...every('barba', '2026-08-01', 7, 5), ...every('barba', '2026-10-05', 7, 4)], BC, rules, D('2026-10-27')); // férias de 37 dias no meio
  assert.equal(odd.services[0].interval, 7);
  const one = analyze(every('corte', '2026-10-20', 30, 1), BC, rules, now).services[0];
  assert.deepEqual([one.interval, one.intervalSource], [40, 'servico']);
  const back = analyze([...every('corte', '2026-05-01', 30, 3), { start: D('2026-11-01'), serviceId: 'corte', proId: 'p', price: 50 }], BC, rules, now);
  assert.deepEqual([back.cls, back.daysLate], ['recurring', 0], 'voltou: sai da lista de recuperação');
});
