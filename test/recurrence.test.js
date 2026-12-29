// Motor de recorrência: funções puras, sem servidor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CRM } from '../server/db.js';
import { analyze, intervals, median, priority } from '../server/recurrence.js';

process.env.TZ = 'America/Sao_Paulo';
const D = (s) => new Date(`${s}T10:00:00`).getTime();
const services = new Map([
  ['corte', { recurrence: 'recurring', expected_days: 21, price: 60 }],
  ['barba', { recurrence: 'recurring', expected_days: 14, price: 45 }],
  ['tattoo', { recurrence: 'sporadic', expected_days: null, price: 900 }],
]);
const rules = { ...DEFAULT_CRM };
const visits = (dates, serviceId = 'corte', proId = 'rafael') => dates.map((d) => ({ start: D(d), serviceId, proId, price: services.get(serviceId).price }));

test('exemplo do enunciado: 01/10, 21/10, 10/11, 30/11 → intervalo de 20 dias', () => {
  const v = visits(['2026-10-01', '2026-10-21', '2026-11-10', '2026-11-30']);
  assert.deepEqual(intervals(v.map((x) => x.start)), [20, 20, 20]);
  const a = analyze(v, services, rules, D('2026-12-05'));
  assert.equal(a.interval, 20);
  assert.equal(a.intervalSource, 'historico');
  assert.equal(new Date(a.nextExpected).toISOString().slice(0, 10), '2026-12-20');
  assert.equal(a.cls, 'recurring');
});

test('mediana resiste a um intervalo fora da curva', () => {
  assert.equal(median([20, 21, 19, 60]), 20.5);
  const a = analyze(visits(['2026-07-01', '2026-07-21', '2026-08-10', '2026-10-09', '2026-10-29']), services, rules, D('2026-11-05'));
  assert.equal(a.interval, 20);
});

test('classificação muda com o passar do tempo, conforme as tolerâncias', () => {
  const v = visits(['2026-10-01', '2026-10-21', '2026-11-10', '2026-11-30']); // intervalo 20, tolerância max(3, 5) = 5
  const at = (d) => analyze(v, services, rules, D(d)).cls;
  assert.equal(at('2026-12-10'), 'recurring');
  assert.equal(at('2026-12-16'), 'due_soon');       // a partir de 20 − 5 dias
  assert.equal(at('2026-12-25'), 'due_soon');       // até 20 + 5
  assert.equal(at('2026-12-26'), 'overdue');        // passou da tolerância
  const late = analyze(v, services, rules, D('2026-12-30'));
  assert.equal(late.daysLate, 10);
  assert.equal(at('2027-01-28'), 'overdue');        // 59 dias: ainda atrasado
  assert.equal(at('2027-01-30'), 'inactive');       // 61 dias > max(60, 3 × 20)
});

test('inativo depois de N × intervalo (mínimo configurável)', () => {
  const v = visits(['2026-10-01', '2026-10-21', '2026-11-10', '2026-11-30']);
  assert.equal(analyze(v, services, rules, D('2027-02-05')).cls, 'inactive');
  assert.equal(analyze(v, services, { ...rules, inactiveMinDays: 120 }, D('2027-02-05')).cls, 'overdue', 'regra do estabelecimento muda o resultado');
});

test('sem histórico suficiente usa a frequência esperada do serviço', () => {
  const a = analyze(visits(['2026-11-20'], 'barba'), services, rules, D('2026-11-25'));
  assert.equal(a.cls, 'new');
  assert.equal(a.interval, 14);
  assert.equal(a.intervalSource, 'servico');
  assert.equal(analyze(visits(['2026-11-01'], 'barba'), services, rules, D('2026-11-25')).cls, 'overdue');
});

test('serviço esporádico (tatuagem) não entra nas regras de retorno', () => {
  const a = analyze(visits(['2025-03-01', '2026-01-10'], 'tattoo'), services, rules, D('2026-12-01'));
  assert.equal(a.cls, 'sporadic');
  assert.equal(a.recurring, false);
  assert.equal(priority(a, 900), 0);
  // Cliente que faz corte e tatuagem: só os cortes contam para o intervalo
  const mix = [...visits(['2026-10-01', '2026-10-21', '2026-11-10']), ...visits(['2026-10-15'], 'tattoo')];
  assert.equal(analyze(mix, services, rules, D('2026-11-12')).interval, 20);
});

test('recuperado: voltou depois de um atraso e conta por um período', () => {
  const v = visits(['2026-06-01', '2026-06-21', '2026-07-11', '2026-10-20']); // hábito de 20 dias; voltou depois de 101
  const a = analyze(v, services, rules, D('2026-10-25'));
  assert.equal(a.cls, 'recovered');
  assert.ok(a.recoveredAt);
});

test('determinístico: mesma entrada, mesma saída', () => {
  const v = visits(['2026-09-01', '2026-09-22', '2026-10-12']);
  assert.deepEqual(analyze(v, services, rules, D('2026-11-01')), analyze([...v].reverse(), services, rules, D('2026-11-01')));
});

test('prioridade: atrasado acima de próximo do retorno; inativo antigo perde peso', () => {
  const now = D('2026-12-30');
  const overdue = analyze(visits(['2026-10-21', '2026-11-10', '2026-11-30']), services, rules, D('2026-12-28'));
  const soon = analyze(visits(['2026-11-20', '2026-12-10']), services, rules, now);
  const old = analyze(visits(['2026-01-10', '2026-01-30', '2026-02-19']), services, rules, now);
  assert.equal(overdue.cls, 'overdue'); assert.equal(soon.cls, 'due_soon'); assert.equal(old.cls, 'inactive');
  assert.ok(priority(overdue, 60) > priority(soon, 60));
  assert.ok(priority(overdue, 60) > priority(old, 60));
});
