// Financeiro por horário: a soma das faixas fecha com o Financeiro, e a ocupação bate com contas feitas à mão.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { at, day, dayKey, demoServer, enter, phone, RECEPTION, realServer, staffLogin } from './helpers.js';

let google, r, server, owner, tres, seq = 0;
const week = (on) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, on.includes(w) ? ['09:00', '13:00'] : null]));
/** Segunda-feira de daqui a três semanas: sempre no futuro e dentro de uma semana só. */
const MON = 21 - ((day(21).getDay() + 6) % 7);
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r);
  tres = ok(await owner.post('/api/staff/services', { name: 'Uma hora e meia', categoryId: r.cat, price: 100, duration: 90 })).id;
  for (const p of [r.rafa, r.leo]) ok(await owner.patch(`/api/staff/pros/${p}`, { hours: week([1, 2, 3, 4, 5]), breaks: [], services: [r.curto, r.longo, tres], slotStep: 15 }));
});
after(async () => { await server.stop(); await google.stop(); });

const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const make = async (proId, serviceId, start) => ok(await owner.post('/api/staff/bookings', { proId, serviceId, start, name: `Cliente ${++seq}`, phone: phone(), channel: 'presencial' }));
const cancel = async (b) => ok(await owner.post(`/api/staff/bookings/${b.id}/cancel`));
const look = async (n = MON, extra = {}, b = owner) => ok(await b.get(`/api/staff/finance/hours?${new URLSearchParams({ period: 'week', date: dayKey(day(n)), ...extra })}`));
const hour = (d, h) => d.hours.find((x) => x.hour === h), cell = (d, w, h) => { const c = hour(d, h).cells[w]; return [c.booked, c.available]; };
const cents = (n) => Math.round(n * 100), add = (list, f) => list.reduce((s, x) => s + f(x), 0);
/** Tudo o que este relatório e o Financeiro dizem em comum precisa ser igual. */
async function closes(n, period, b = owner) {
  const q = `period=${period}&date=${dayKey(day(n))}`, f = ok(await b.get(`/api/staff/finance?${q}`)), d = ok(await b.get(`/api/staff/finance/hours?${q}`));
  for (const k of ['realized', 'forecast']) { assert.equal(d[k], f[k], k); assert.equal(add(d.hours, (x) => cents(x[k])), cents(f[k]), `a soma das faixas fecha com o ${k}`); }
  assert.deepEqual([d.count, d.openCount, d.open, d.from, d.to], [f.realizedCount + f.forecastCount, f.openCount, f.open, f.from, f.to]);
  assert.equal(add(d.hours, (x) => x.count), d.count, 'cada atendimento conta uma vez nas faixas');
  assert.equal(add(d.weekdays, (x) => x), d.count, 'e uma vez nos dias');
  return { f, d };
}

test('período sem registros: nenhum valor, e o expediente aparece livre, não indisponível', async () => {
  const d = await look();
  assert.deepEqual([d.realized, d.forecast, d.count, d.occupancy.status], [0, 0, 0, 'exact']);
  assert.deepEqual(d.hours.map((x) => x.hour), [9, 10, 11, 12], 'só as faixas com expediente');
  assert.deepEqual(cell(d, 1, 9), [0, 120], 'dois colaboradores, uma hora cada');
  assert.deepEqual(cell(d, 0, 9), [0, 0], 'domingo sem expediente não é tempo ocioso');
});

test('durações diferentes: o valor se divide pelos minutos de cada faixa, sem duplicar nem perder centavo', async () => {
  const a = await make(r.rafa, tres, at(MON, '09:30')); // 90 min: 30 na faixa das 9h, 60 na das 10h
  const b = await make(r.rafa, r.curto, at(MON, '11:45')); // 30 min: 15 e 15
  let d = await look();
  assert.deepEqual([9, 10, 11, 12].map((h) => hour(d, h).forecast), [33.33, 66.67, 30, 30]);
  assert.deepEqual([9, 10, 11, 12].map((h) => hour(d, h).count), [1, 0, 1, 0], 'conta na faixa em que começa');
  assert.deepEqual([9, 10, 11, 12].map((h) => cell(d, 1, h)), [[30, 120], [60, 120], [15, 120], [15, 120]]);
  assert.deepEqual([d.forecast, d.count, d.weekdays[1]], [160, 2, 2]);
  await closes(MON, 'week');
  await cancel(a); await cancel(b); d = await look();
  assert.deepEqual([d.forecast, d.count, cell(d, 1, 9), cell(d, 1, 10)], [0, 0, [0, 120], [0, 120]], 'cancelado não é faturamento nem ocupação');
});

test('atendimentos simultâneos de colaboradores diferentes somam tempo e valor; remarcar move os dois', async () => {
  const a = await make(r.rafa, r.longo, at(MON + 1, '10:00')), b = await make(r.leo, r.longo, at(MON + 1, '10:00'));
  let d = await look();
  assert.deepEqual([cell(d, 2, 10), hour(d, 10).forecast, hour(d, 10).count], [[120, 120], 80, 2], '100%, sem passar disso');
  ok(await owner.post(`/api/staff/bookings/${a.id}/reschedule`, { start: at(MON + 3, '12:00') }));
  d = await look();
  assert.deepEqual([cell(d, 2, 10), cell(d, 4, 12), hour(d, 10).forecast, hour(d, 12).forecast, d.count], [[60, 120], [60, 120], 40, 40, 2]);
  await closes(MON, 'week');
  await cancel(a); await cancel(b);
});

test('intervalo, bloqueio e ausência saem do tempo disponível, mesmo quando se sobrepõem', async () => {
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { breaks: [['11:00', '11:30']], timeOff: [{ from: dayKey(day(MON + 2)), to: dayKey(day(MON + 2)) }] }));
  const bl = ok(await owner.post('/api/staff/blocks', { proId: r.leo, start: at(MON, '11:15'), end: at(MON, '12:30') }));
  const d = await look(MON, { pro: r.leo });
  assert.deepEqual([9, 10, 11, 12].map((h) => cell(d, 1, h)[1]), [60, 60, 0, 30], 'segunda: intervalo das 11h e bloqueio até 12h30');
  assert.deepEqual([9, 11].map((h) => cell(d, 2, h)[1]), [60, 30], 'terça: só o intervalo');
  assert.deepEqual([9, 10, 11, 12].map((h) => cell(d, 3, h)), Array(4).fill([0, 0]), 'quarta: ausente não é ocioso');
  ok(await owner.del(`/api/staff/blocks/${bl.id || (bl.block || {}).id}`)); ok(await owner.patch(`/api/staff/pros/${r.leo}`, { breaks: [], timeOff: [] }));
});

test('filtros: por colaborador, por serviço e os dois juntos', async () => {
  const list = [await make(r.rafa, r.longo, at(MON, '09:00')), await make(r.rafa, r.curto, at(MON, '10:00')), await make(r.leo, r.curto, at(MON, '09:00'))];
  const seen = async (q) => { const d = await look(MON, q); return [d.forecast, d.count, cell(d, 1, 9), cell(d, 1, 10)]; };
  assert.deepEqual(await seen({}), [160, 3, [90, 120], [30, 120]]);
  assert.deepEqual(await seen({ pro: r.rafa }), [100, 2, [60, 60], [30, 60]]);
  assert.deepEqual(await seen({ service: r.curto }), [120, 2, [30, 120], [30, 120]], 'a parte do tempo disponível que o serviço ocupou');
  assert.deepEqual(await seen({ pro: r.rafa, service: r.curto }), [60, 1, [0, 60], [30, 60]]);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { services: [r.longo, tres] }));
  assert.deepEqual((await seen({ service: r.curto }))[2], [30, 120], 'quem deixou de fazer o serviço ainda conta onde o atendeu');
  await cancel(list[2]);
  assert.deepEqual((await seen({ service: r.curto }))[3], [30, 60], 'sem atendimento dele, só entra quem faz o serviço');
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { services: [r.curto, r.longo, tres] }));
  for (const q of [{ pro: 'nada' }, { service: 'nada' }]) assert.equal((await owner.get(`/api/staff/finance/hours?${new URLSearchParams(q)}`)).status, 404);
  for (const b of list.slice(0, 2)) await cancel(b);
});

test('realizado, falta e sem baixa: valor só do realizado; o tempo reservado continua ocupado', async () => {
  const PAST = -7 - ((day(-7).getDay() + 6) % 7), ids = [];
  const put = (id, hhmm, min, status, price) => { ids.push(id); server.db((d) => d.prepare("INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_name, start, end, price, status, commission_pct, commission_value, created_at) SELECT ?, establishment_id, ?, ?, 'Longo', 'x', ?, ?, ?, ?, 50, ?, 1 FROM professionals LIMIT 1").run(id, r.rafa, r.longo, at(PAST, hhmm), at(PAST, hhmm) + min * 60000, price, status, price / 2)); };
  put('h1', '09:00', 60, 'completed', 40.01); put('h2', '10:00', 60, 'no_show', 40); put('h3', '11:00', 60, 'confirmed', 40); put('h4', '12:00', 60, 'cancelled', 40); put('h5', '12:20', 40, 'completed', 0.01);
  const { d } = await closes(PAST, 'week'); await closes(PAST, 'month');
  assert.deepEqual([d.realized, d.forecast, d.count, d.openCount, d.open], [40.02, 0, 2, 1, 40]);
  assert.deepEqual([9, 10, 11, 12].map((h) => cell(d, 1, h)[0]), [60, 60, 60, 40]);
  assert.equal(d.occupancy.status, 'estimated', 'o cadastro mudou depois daquela semana');
  assert.deepEqual(d.occupancy.changed.sort(), ['Leo', 'Rafa']);
  // Sem registro de mudança no cadastro, a conta é exata; atendimento fora do expediente atual denuncia que ele mudou
  server.db((x) => x.exec("UPDATE audit_log SET created_at = 1 WHERE action LIKE 'professional.%'"));
  assert.equal((await look(PAST)).occupancy.status, 'exact');
  put('h6', '15:00', 60, 'completed', 10);
  const o = await look(PAST);
  assert.deepEqual([o.occupancy.status, o.occupancy.outside, cell(o, 1, 15)], ['estimated', true, [60, 60]], 'nunca passa de 100%');
  server.db((x) => ids.forEach((id) => x.prepare('DELETE FROM bookings WHERE id = ?').run(id)));
});

test('sem expediente: indisponível. Colaborador que saiu mantém o valor e fica fora da ocupação', async () => {
  const b = await make(r.leo, r.longo, at(MON, '09:00'));
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { active: false }));
  const all = await look(), only = await look(MON, { pro: r.leo });
  assert.deepEqual([all.forecast, cell(all, 1, 9), all.occupancy.status, all.occupancy.inactive], [40, [0, 60], 'estimated', ['Leo']]);
  assert.deepEqual([only.forecast, only.count, only.occupancy.status], [40, 1, 'unavailable']);
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { active: true })); await cancel(b);
  for (const p of [r.rafa, r.leo]) ok(await owner.patch(`/api/staff/pros/${p}`, { hours: week([]) }));
  const none = await look();
  assert.deepEqual([none.hours, none.occupancy.status], [[], 'unavailable'], 'não inventa porcentagem');
  for (const p of [r.rafa, r.leo]) ok(await owner.patch(`/api/staff/pros/${p}`, { hours: week([1, 2, 3, 4, 5]) }));
});

test('só quem vê o Financeiro vê este relatório, e consultar não muda nada', async () => {
  const rafa = await enter(server, google, 'rafa@exemplo.com', 'staff'), site = await enter(server, google, 'cliente@exemplo.com'), url = '/api/staff/finance/hours';
  assert.deepEqual([(await rafa.get(url)).status, (await rafa.get(`${url}?pro=${r.rafa}`)).status, (await site.get(url)).status, (await server.browser().get(url)).status], [403, 403, 401, 401]);
  const dump = () => server.db((d) => JSON.stringify(['bookings', 'slot_units', 'professionals', 'services', 'audit_log', 'settings'].map((t) => d.prepare(`SELECT * FROM ${t}`).all())));
  const was = dump(); await look(); await look(MON, { pro: r.rafa, service: r.curto, period: 'month' });
  assert.equal(dump(), was);
  assert.equal((await owner.post(url)).status, 404, 'só leitura');
});

test('demonstração, com um mês cheio: fecha com o Financeiro, e a ocupação média é a mesma', async () => {
  const demo = await demoServer();
  try {
    const o = await staffLogin(demo, 'Marina Prado');
    for (const n of [-40, -7, 0, 7]) for (const period of ['month', 'week']) {
      const { f, d } = await closes(n, period, o), all = d.hours.flatMap((x) => x.cells), got = add(all, (c) => c.booked) / add(all, (c) => c.available);
      assert.ok(all.every((c) => c.booked <= c.available));
      if (!d.occupancy.outside) assert.ok(Math.abs(got - f.occupancy) < 1e-9, `${period} ${n}: ${got} e ${f.occupancy}`);
      for (const key of ['pro', 'service']) { const list = ok(await o.get('/api/staff/catalog'))[key === 'pro' ? 'pros' : 'services'], parts = []; for (const x of list) parts.push(ok(await o.get(`/api/staff/finance/hours?${new URLSearchParams({ period, date: dayKey(day(n)), [key]: x.id })}`))); assert.equal(add(parts, (p) => cents(p.realized) + cents(p.forecast)), cents(d.realized) + cents(d.forecast), `a soma dos filtros por ${key} é o total`); }
    }
    assert.equal((await (await staffLogin(demo, RECEPTION)).get('/api/staff/finance/hours')).status, 403);
  } finally { await demo.stop(); }
});
