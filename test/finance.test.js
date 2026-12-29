// Dinheiro: realizado, previsto e em aberto nunca se misturam, e a comissão de um atendimento feito não muda mais.
// Os totais são somados por período (mês ou semana) para não depender do dia em que o teste roda.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { at, bookOnSite, DAY, day, dayKey, demoServer, enter, laterSlots, MIN, phone, RAFAEL, realServer, staffLogin } from './helpers.js';

let google, r, server, owner, rafa, seq = 0;
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); rafa = await enter(server, google, 'rafa@exemplo.com', 'staff'); });
after(async () => { await server.stop(); await google.stop(); });

const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const make = async (proId, serviceId, start, status = null) => {
  const b = ok(await owner.post('/api/staff/bookings', { proId, serviceId, start, name: `Cliente ${++seq}`, phone: phone(), channel: 'presencial' }));
  return status ? ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status })) : b;
};
/** Soma um relatório por todos os períodos que contêm os dias do teste. */
async function totals(b, path, period, keys) {
  const seen = new Map();
  for (let n = -7; n <= 31; n++) { const d = (ok(await b.get(`/api/staff/${path}?period=${period}&date=${dayKey(day(n))}`))); seen.set(d.from, d); }
  return Object.fromEntries(keys.map((k) => [k, Math.round([...seen.values()].reduce((s, d) => s + d[k], 0) * 100) / 100]));
}
const KEYS = ['realized', 'realizedCount', 'commissions', 'house', 'forecast', 'forecastCount', 'open', 'openCount', 'noShow'];

test('realizado, previsto, em aberto, falta e cancelado ficam cada um no seu lugar', async () => {
  assert.deepEqual(await totals(owner, 'finance', 'month', KEYS), Object.fromEntries(KEYS.map((k) => [k, 0])), 'começa zerado');
  const done = await make(r.rafa, r.curto, at(-1, '10:00'), 'completed');
  assert.deepEqual([done.commissionPct, done.commissionValue], [50, 30]);
  await make(r.leo, r.longo, at(-2, '10:00'), 'completed');
  await make(r.rafa, r.curto, at(-1, '12:00'), 'no_show');
  await make(r.rafa, r.curto, at(-1, '14:00')); // passou e ninguém deu baixa
  const c = await make(r.rafa, r.curto, at(-1, '16:00'));
  ok(await owner.post(`/api/staff/bookings/${c.id}/cancel`));
  await make(r.rafa, r.longo, at(2, '10:00'));
  const want = { realized: 100, realizedCount: 2, commissions: 50, house: 50, forecast: 40, forecastCount: 1, open: 60, openCount: 1, noShow: 1 };
  for (const period of ['month', 'week']) assert.deepEqual(await totals(owner, 'finance', period, KEYS), want, period);
  for (const n of [-1, 2]) for (const period of ['month', 'week']) {
    const f = ok(await owner.get(`/api/staff/finance?period=${period}&date=${dayKey(day(n))}`)), add = (k) => f.days.reduce((s, d) => s + d[k], 0);
    assert.deepEqual([add('realized'), add('forecast')], [f.realized, f.forecast], 'a soma dos dias fecha com o total');
    assert.equal(f.pros.reduce((s, p) => s + p.realized, 0), f.realized);
    assert.equal(f.pros.reduce((s, p) => s + p.commission, 0), f.commissions);
  }
  const pending = ok(await owner.get('/api/staff/bookings/pending')).items;
  assert.equal(pending.length, 1);
  const own = await totals(rafa, 'my/commissions', 'month', ['realized', 'services', 'count', 'forecast', 'open']);
  assert.deepEqual(own, { realized: 30, services: 60, count: 1, forecast: 20, open: 1 }, 'o colaborador vê só o que é dele');
});

test('dar baixa move de "em aberto" para "realizado"', async () => {
  const [b] = ok(await owner.get('/api/staff/bookings/pending')).items;
  ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' }));
  const t = await totals(owner, 'finance', 'month', KEYS);
  assert.deepEqual([t.realized, t.open, t.openCount], [160, 0, 0]);
  ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'confirmed' }));
  assert.equal(ok(await owner.post('/api/staff/bookings/close-all')).count, 1);
  assert.equal((await totals(owner, 'finance', 'month', KEYS)).realized, 160);
});

test('comissão congelada: mudar a regra ou o preço não reescreve o passado, só a previsão', async () => {
  const b = await make(r.rafa, r.curto, at(-3, '10:00'), 'completed');
  const before = await totals(owner, 'finance', 'month', ['commissions', 'realized']);
  ok(await owner.patch(`/api/staff/pros/${r.rafa}`, { commission: 10 }));
  ok(await owner.patch(`/api/staff/services/${r.curto}`, { price: 100 }));
  assert.deepEqual(await totals(owner, 'finance', 'month', ['commissions', 'realized']), before);
  const items = ok(await rafa.get(`/api/staff/my/commissions?date=${dayKey(day(-3))}`)).items;
  assert.deepEqual([items.find((i) => i.id === b.id).pct, items.find((i) => i.id === b.id).value], [50, 30]);
  assert.equal((await totals(rafa, 'my/commissions', 'month', ['forecast'])).forecast, 4, 'o que ainda vai acontecer segue a regra nova');
  // Baixa desfeita e refeita mantém a comissão original
  ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'confirmed' }));
  assert.equal(ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' })).commissionValue, 30);
  const fresh = await make(r.rafa, r.curto, at(-3, '12:00'), 'completed');
  assert.deepEqual([fresh.price, fresh.commissionPct, fresh.commissionValue], [100, 10, 10], 'atendimento novo usa a regra nova');
  ok(await owner.patch(`/api/staff/services/${r.curto}`, { price: 60 }));
});

test('ordem das regras: serviço do colaborador, padrão do colaborador, padrão da casa', async () => {
  ok(await owner.put('/api/staff/settings', { defaultCommission: 25 }));
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { commission: 40, commissions: { [r.curto]: 70 } }));
  assert.equal((await make(r.leo, r.curto, at(-4, '10:00'), 'completed')).commissionPct, 70);
  assert.equal((await make(r.leo, r.longo, at(-4, '11:00'), 'completed')).commissionPct, 40);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { commission: null, commissions: { [r.curto]: null } }));
  assert.equal((await make(r.leo, r.curto, at(-4, '13:00'), 'completed')).commissionPct, 25);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { commission: 0 }));
  assert.deepEqual([(await make(r.leo, r.curto, at(-4, '14:00'), 'completed')).commissionPct], [0], 'zero é uma regra, não "sem regra"');
});

test('colaborador desativado mantém a receita passada no financeiro', async () => {
  const from = dayKey(day(-4)), find = async () => ok(await owner.get(`/api/staff/finance?period=week&date=${from}`)).pros.find((p) => p.id === r.leo);
  const before = await totals(owner, 'finance', 'month', ['realized', 'commissions']), mine = await find();
  assert.ok(mine.realized > 0);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { active: false }));
  assert.deepEqual(await totals(owner, 'finance', 'month', ['realized', 'commissions']), before);
  assert.deepEqual({ ...await find(), active: true }, mine);
  assert.equal((await find()).active, false);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { active: true }));
});

test('dashboard de hoje: feitos, por vir e pendentes, a qualquer hora do dia', async () => {
  const start = ok(await owner.get('/api/staff/dashboard'));
  assert.deepEqual([start.today.total, start.pending], [0, 0]);
  const t0 = +day(0), t1 = +day(1), now = Date.now();
  // Extremos do dia, para valer às 00:05 e às 23:55
  const rows = [['completed', t0, t0, 10], ['confirmed', t0, t0, 20], ['confirmed', t0, now + 10 * MIN, 30], ['confirmed', t1 - 1, t1 + 30 * MIN, 40], ['cancelled', t0, t0, 50], ['no_show', t0, t0, 60]];
  server.db((d) => rows.forEach(([status, s, e, price], i) => d.prepare("INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_name, start, end, price, status, commission_pct, commission_value, created_at) VALUES (?, 'est', ?, ?, 'Curto', 'X', ?,?,?,?,?,?,1)").run(`b_hoje_${i}`, r.rafa, r.curto, s, e, price, status, status === 'completed' ? 50 : null, status === 'completed' ? price / 2 : null)));
  const d = ok(await owner.get('/api/staff/dashboard'));
  assert.deepEqual([d.today.total, d.today.done, d.today.ahead, d.pending], [5, 1, 2, 1], 'cancelado não conta');
  assert.ok(d.today.occupancy >= 0 && d.today.occupancy <= 1);
  assert.equal(d.finance.realized - start.finance.realized, 10);
  assert.equal(d.finance.forecast - start.finance.forecast, 70);
  assert.equal(d.finance.commissions - start.finance.commissions, 5);
  assert.deepEqual(d.next.slice(0, 2).map((b) => b.id), ['b_hoje_2', 'b_hoje_3'], 'próximos: em andamento primeiro');
  const mine = ok(await rafa.get('/api/staff/my/day'));
  assert.deepEqual([mine.today.total, mine.today.done, mine.today.ahead, mine.pending.length], [5, 1, 2, 1]);
  server.db((x) => x.exec("DELETE FROM bookings WHERE id LIKE 'b_hoje_%'"));
});

test('ocupação desconta intervalos, ausências e bloqueios e nunca passa de 100%', async () => {
  const month = dayKey(day(10)), occ = async () => ok(await owner.get(`/api/staff/finance?date=${month}`)).occupancy;
  const before = await occ();
  assert.ok(before >= 0 && before <= 1);
  const b = await enter(server, google, 'ocupa@exemplo.com'), slots = (await laterSlots(b, r.rafa, r.longo)).filter((s) => dayKey(s).slice(0, 7) === month.slice(0, 7));
  const bk = await bookOnSite(b, r.rafa, r.longo, slots[0]);
  assert.ok(await occ() > before);
  ok(await b.del(`/api/bookings/${bk.id}`));
  ok(await owner.patch(`/api/staff/pros/${r.rafa}`, { timeOff: [{ from: dayKey(day(-300)), to: dayKey(day(300)) }] }));
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { timeOff: [{ from: dayKey(day(-300)), to: dayKey(day(300)) }] }));
  assert.equal(await occ(), null, 'sem horário oferecido não há porcentagem inventada');
  for (const p of [r.rafa, r.leo]) ok(await owner.patch(`/api/staff/pros/${p}`, { timeOff: [] }));
});

test('demonstração: os números batem com os atendimentos gravados', async () => {
  const demo = await demoServer();
  try {
    const o = await staffLogin(demo, 'Marina Prado'), f = ok(await o.get('/api/staff/finance?period=month')), from = +new Date(`${f.from}T00:00`), to = +new Date(`${f.to}T00:00`) + DAY;
    const sum = demo.db((d) => d.prepare("SELECT COALESCE(SUM(price), 0) AS p, COALESCE(SUM(commission_value), 0) AS c, COUNT(*) AS n FROM bookings WHERE status = 'completed' AND start >= ? AND start < ?").get(from, to));
    assert.deepEqual([f.realized, f.commissions, f.realizedCount], [Math.round(sum.p * 100) / 100, Math.round(sum.c * 100) / 100, sum.n]);
    assert.equal(ok(await o.get('/api/staff/dashboard')).pending, demo.db((d) => d.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'confirmed' AND end < ?").get(Date.now()).n));
    const h = ok(await (await staffLogin(demo, RAFAEL)).get('/api/staff/my/history?offset=30'));
    assert.ok(h.total > 30 && h.items.length > 0 && h.items.length <= 30);
  } finally { await demo.stop(); }
});
