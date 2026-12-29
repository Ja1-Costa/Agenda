// Testes da trava de horários (v2), mantidos na v3. Mudanças em relação à v2:
// - os clientes simultâneos são contas de demonstração criadas no próprio teste;
// - o painel e a administração agora exigem sessão de EQUIPE (/api/painel/*).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { firstFree, siteLogin, siteSignup, staffLogin, startServer } from './helpers.js';

let server;
before(async () => { server = await startServer(); });
after(() => server.stop());

const many = (n) => Promise.all(Array.from({ length: n }, (_, i) => siteSignup(server, `Cliente ${i + 1}`)));

test('visitante anônimo vê preços mas não consegue reservar', async () => {
  const anon = server.browser();
  const cat = await anon.get('/api/catalog');
  assert.equal(cat.status, 200);
  assert.ok(cat.data.services.length && cat.data.services.every((s) => typeof s.price === 'number'));
  const slot = await firstFree(anon, 'rafael', 'corte');
  const r = await anon.post('/api/holds', { proId: 'rafael', serviceId: 'corte', start: slot.start });
  assert.equal(r.status, 401);
  assert.equal(r.data.code, 'login_required');
});

test('requisições simultâneas: só uma pessoa leva o horário', async () => {
  const users = await many(7);
  const slot = await firstFree(users[0], 'rafael', 'combo');
  const results = await Promise.all(users.map((u) => u.post('/api/holds', { proId: 'rafael', serviceId: 'combo', start: slot.start })));
  assert.equal(results.filter((r) => r.status === 200).length, 1, 'esperava exatamente 1 vencedor');
  assert.equal(results.filter((r) => r.status === 409).length, users.length - 1);
  const loser = users[results.findIndex((r) => r.status !== 200)];
  const after = await loser.get('/api/availability?pro=rafael&service=combo');
  assert.equal(after.data.days.flatMap((d) => d.slots).find((x) => x.start === slot.start).status, 'held');
});

test('serviço sobreposto (duração diferente) também é bloqueado', async () => {
  const [a, b] = await many(2);
  const slot = await firstFree(a, 'leo', 'combo');
  assert.equal((await a.post('/api/holds', { proId: 'leo', serviceId: 'combo', start: slot.start })).status, 200);
  const r2 = await b.post('/api/holds', { proId: 'leo', serviceId: 'barba', start: slot.start + 30 * 60000 });
  assert.equal(r2.status, 409);
});

test('confirmação converte a reserva e bloqueia o horário para sempre', async () => {
  const [a, b] = await many(2);
  const slot = await firstFree(a, 'bia', 'flash');
  const hold = await a.post('/api/holds', { proId: 'bia', serviceId: 'flash', start: slot.start });
  assert.equal(hold.status, 200);
  const [c1, c2] = await Promise.all([
    a.post('/api/bookings', { holdId: hold.data.holdId, phone: '(11) 91234-5678', name: 'Teste' }),
    a.post('/api/bookings', { holdId: hold.data.holdId, phone: '(11) 91234-5678', name: 'Teste' }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 410], 'a mesma reserva não pode virar dois agendamentos');
  assert.equal((await b.post('/api/holds', { proId: 'bia', serviceId: 'flash', start: slot.start })).status, 409);
  assert.equal((await b.post('/api/bookings', { holdId: hold.data.holdId, phone: '(11) 91234-5678' })).status, 410);
});

test('cancelar libera o horário', async () => {
  const [a, b] = await many(2);
  const slot = await firstFree(a, 'caio', 'consulta');
  const hold = await a.post('/api/holds', { proId: 'caio', serviceId: 'consulta', start: slot.start });
  const bk = await a.post('/api/bookings', { holdId: hold.data.holdId, phone: '(11) 91234-5679' });
  assert.equal(bk.status, 200);
  assert.equal((await b.del(`/api/bookings/${bk.data.id}`)).status, 404, 'outra pessoa não enxerga o agendamento');
  assert.equal((await a.del(`/api/bookings/${bk.data.id}`)).status, 200);
  assert.equal((await b.post('/api/holds', { proId: 'caio', serviceId: 'consulta', start: slot.start })).status, 200);
});

test('painel: consumidor bloqueado, proprietário vê projeção e comissões', async () => {
  const consumer = await siteLogin(server, 'Ana Ribeiro');
  assert.equal((await consumer.get('/api/painel/dashboard')).status, 401, 'sessão do site não vale no painel');
  const owner = await staffLogin(server, 'Marina Prado');
  const d = await owner.get('/api/painel/dashboard?pro=all');
  assert.equal(d.status, 200);
  assert.equal(d.data.days.length, 7);
  assert.ok(d.data.totals.projected >= d.data.totals.revenue);
  assert.equal(d.data.commissions.length, 4);
  const before = d.data.commissions.find((c) => c.proId === 'leo');
  await owner.put('/api/painel/commissions', { rules: [{ proId: 'leo', serviceId: '*', percent: 10 }] });
  const now = (await owner.get('/api/painel/dashboard?pro=all')).data.commissions.find((c) => c.proId === 'leo');
  if (before.revenue > 0) assert.ok(now.commission < before.commission);
});
