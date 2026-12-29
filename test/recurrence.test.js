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
