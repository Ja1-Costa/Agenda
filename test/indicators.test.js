// Indicadores: cada número diz exatamente o que é. Realizado não é "recebido", falta não é "atendido".
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { ALL_DAY, at, dayKey, DAY, day, enter, phone, realServer } from './helpers.js';

let google, r, server, owner, n = 0;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); });
after(async () => { await server.stop(); await google.stop(); });
/** Grava direto no banco para não depender da hora em que o teste roda. */
const put = (start, status, { price = 60, pro = r.rafa, service = r.curto } = {}) => server.db((d) => { const id = `i_${++n}`; d.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_name, start, end, price, status, channel, created_at, commission_pct, commission_value)
  VALUES (?, 'est', ?, ?, 'X', 'Y', ?, ?, ?, ?, 'painel', 1, ?, ?)`).run(id, pro, service, start, start + 60_000, price, status, status === 'completed' ? 50 : null, status === 'completed' ? price / 2 : null); return id; });

test('início: atendidos, por atender, sem baixa, faltas e cancelados de hoje são números separados', async () => {
  const past = +day(0) + 60_000, ahead = Date.now() + 5 * 60_000; // logo depois da meia-noite e daqui a pouco
  put(past, 'completed'); put(past, 'no_show'); put(past, 'cancelled'); put(past, 'confirmed'); put(ahead, 'confirmed');
  const { today } = ok(await owner.get('/api/staff/dashboard'));
  if (dayKey(ahead) !== dayKey(Date.now())) return; // virada do dia no meio do teste
  assert.deepEqual([today.total, today.done, today.ahead, today.open, today.noShow, today.cancelled], [4, 1, 1, 1, 1, 1]);
});

test('financeiro: faltas e cancelamentos aparecem e não somam em nada', async () => {
  const f = ok(await owner.get('/api/staff/finance?period=month'));
  assert.equal(f.realized, 60);
  assert.deepEqual([f.noShow, f.cancelled], [1, 1]);
});

test('centavos: a soma das partes é igual ao total, na comissão realizada e na prevista', async () => {
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { commission: 33.3 }));
  ok(await owner.patch(`/api/staff/services/${r.longo}`, { price: 33.35 }));
  for (const h of ['08:00', '10:00', '12:00']) ok(await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.longo, start: at(3, h), name: `Centavo ${++n}`, phone: phone(), channel: 'telefone' }));
  const f = ok(await owner.get(`/api/staff/finance?period=week&date=${dayKey(day(3))}`)), leo = f.pros.find((p) => p.id === r.leo);
  assert.equal(leo.forecastCommission, 33.33, '3 × R$ 11,11: arredonda cada atendimento, como será gravado');
  const past = put(+day(-2) + 10 * 3600_000, 'confirmed', { price: 33.35, pro: r.leo, service: r.longo });
  assert.equal(ok(await owner.patch(`/api/staff/bookings/${past}`, { status: 'completed' })).commissionValue, 11.11);
});

test('CRM: agendamento futuro de um serviço não esconde o atraso em outro', async () => {
  const id = ok(await owner.post('/api/staff/clients', { name: 'Dois Serviços', phone: phone(), consent: 'granted' })).id;
  const visit = (ago, service, status = 'completed') => server.db((d) => d.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, customer_id, client_name, start, end, price, status, channel, created_at) VALUES (?, 'est', ?, ?, 'X', ?, 'Dois', ?, ?, 40, ?, 'painel', 1)`)
    .run(`v_${++n}`, r.leo, service, id, Date.now() - ago * DAY, Date.now() - ago * DAY + 60_000, status));
  visit(50, r.curto); visit(40, r.longo); visit(5, r.longo, 'no_show');
  const rows = async (q = '') => ok(await owner.get(`/api/staff/crm/returns?cls=overdue${q}`)).items.filter((c) => c.id === id);
  assert.equal((await rows()).length, 1);
  ok(await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.longo, start: at(4, '10:00'), clientId: id, channel: 'telefone' }));
  const [c] = await rows();
  assert.deepEqual([c.returnService, c.interval, c.intervalSource, c.daysLate], [r.curto, 30, 'servico', 20], 'convida só para o que não está marcado');
  assert.deepEqual([(await rows(`&service=${r.curto}`)).length, (await rows(`&service=${r.longo}`)).length], [1, 0]);
  const msg = ok(await owner.post('/api/staff/crm/contacts', { clientId: id })).message;
  assert.match(msg, /curto/i, 'a mensagem fala do serviço certo');
  ok(await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.curto, start: at(5, '10:00'), clientId: id, channel: 'telefone' }));
  assert.equal((await rows()).length, 0);
});

test('configuração inicial: só fica pronta quando há horário que um cliente conseguiria marcar', async () => {
  const setup = async () => ok(await owner.get('/api/staff/dashboard')).setup, step = (s, k) => s.steps.find((x) => x.key === k).done;
  let s = await setup();
  assert.deepEqual([s.ready, step(s, 'identity'), step(s, 'hours')], [true, false, false], 'valor padrão não conta como configurado');
  ok(await owner.put('/api/staff/settings', { brandColor: '#123456', hours: ALL_DAY }));
  s = await setup();
  assert.deepEqual([step(s, 'identity'), step(s, 'hours')], [true, true]);
  const pros = [r.rafa, r.leo], all = (body) => Promise.all(pros.map(async (p) => ok(await owner.patch(`/api/staff/pros/${p}`, body))));
  await all({ hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, ['09:00', '09:15']])) }); // expediente menor que qualquer serviço
  s = await setup();
  assert.equal(s.ready, false); assert.match(s.why, /horário livre/);
  await all({ hours: ALL_DAY, services: [] });
  s = await setup();
  assert.equal(s.ready, false); assert.match(s.why, /realize/);
  assert.equal(ok(await server.browser().get('/api/catalog')).services.length, 0, 'mesma regra do catálogo público');
  await all({ services: [r.curto, r.longo] });
  assert.equal((await setup()).ready, true);
});

test('agenda Google que desconectou aparece para a gestão', async () => {
  assert.deepEqual(ok(await owner.get('/api/staff/dashboard')).calendarBroken, []);
  await enter(server, google, 'leo@exemplo.com', 'staff');
  server.db((d) => d.prepare("UPDATE users SET calendar_status = 'error' WHERE id = (SELECT user_id FROM staff WHERE pro_id = ?)").run(r.leo));
  assert.deepEqual(ok(await owner.get('/api/staff/dashboard')).calendarBroken, ['Leo']);
});

test('CRM: várias oportunidades do mesmo cliente viram uma linha só, contam uma vez e dividem a mesma carência', async () => {
  const c = ok(await owner.post('/api/staff/clients', { name: 'Duas Oportunidades', phone: phone(), consent: 'granted' })).id;
  server.db((d) => { for (const [s, ago] of [[r.curto, 50], [r.longo, 60]]) d.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, customer_id, client_name, start, end, price, status, channel, created_at) VALUES (?, 'est', ?, ?, 'X', ?, 'Duas', ?, ?, 40, 'completed', 'painel', 1)`).run(`op_${++n}`, r.leo, s, c, Date.now() - ago * DAY, Date.now() - ago * DAY + 60_000); });
  const list = async (q = '') => ok(await owner.get(`/api/staff/crm/returns?cls=overdue&limit=200${q}`)), all = await list();
  const mine = all.items.filter((x) => x.id === c);
  assert.equal(mine.length, 1);
  assert.equal(all.counts.overdue, new Set(all.items.map((x) => x.id)).size, 'o indicador conta pessoas, não serviços');
  assert.deepEqual(mine[0].returns.filter((x) => x.cls === 'overdue').map((x) => x.serviceId).sort(), [r.curto, r.longo].sort());
  assert.ok(!Object.keys(mine[0]).some((k) => /potential|potencial|forecast/i.test(k)), 'nenhuma receita suposta');
  const p = ok(await owner.post('/api/staff/crm/contacts', { clientId: c, serviceId: r.curto }));
  ok(await owner.patch(`/api/staff/crm/contacts/${p.interactionId}`, { status: 'contacted' }));
  for (const s of [r.curto, r.longo]) {
    assert.equal((await owner.post('/api/staff/crm/contacts', { clientId: c, serviceId: s })).data.code, 'resting');
    assert.equal((await list(`&service=${s}`)).items.find((x) => x.id === c).contact.code, 'resting');
  }
});
