// A garantia central: dois atendimentos nunca ocupam o mesmo horário do mesmo profissional.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { bookOnSite, dayKey, demoServer, freeSlots, laterSlots, MIN, OWNER, phone, slotStatus, staffLogin, visitor, visitors } from './helpers.js';

let server, owner;
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); });
after(() => {
  // Conferência final no banco: nenhuma sobreposição em toda a agenda, e cada atendimento ativo ocupa os próprios blocos
  server.db((db) => {
    const rows = db.prepare("SELECT id, pro_id, start, end FROM bookings WHERE status <> 'cancelled' ORDER BY pro_id, start").all();
    rows.forEach((b, i) => { const next = rows[i + 1]; if (next?.pro_id === b.pro_id) assert.ok(next.start >= b.end, `sobreposição: ${b.id} e ${next.id}`); });
    for (const b of rows) assert.equal(db.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(b.id).n, (b.end - b.start) / (15 * MIN), b.id);
  });
  return server.stop();
});
const tally = (results) => { const n = {}; for (const r of results) n[r.status] = (n[r.status] || 0) + 1; return n; };

test('12 contas no mesmo horário: exatamente uma vence, as outras recebem 409', async () => {
  const users = await visitors(server, 12);
  const [start] = await laterSlots(users[0], 'rafael', 'completo');
  const results = await Promise.all(users.map((u) => u.post('/api/holds', { proId: 'rafael', serviceId: 'completo', start })));
  assert.deepEqual(tally(results), { 200: 1, 409: 11 });
  assert.ok(results.filter((r) => r.status === 409).every((r) => r.data.code === 'slot_taken'));
  const loser = users[results.findIndex((r) => r.status !== 200)], winner = users[results.findIndex((r) => r.status === 200)];
  assert.equal(await slotStatus(loser, 'rafael', 'completo', start), 'held');
  assert.equal(await slotStatus(winner, 'rafael', 'completo', start), 'mine');
});

test('fluxo completo em paralelo (reserva + confirmação): um único agendamento', async () => {
  const users = await visitors(server, 8);
  const [start] = await laterSlots(users[0], 'leo', 'padrao', 3);
  const done = await Promise.all(users.map(async (u) => {
    const h = await u.post('/api/holds', { proId: 'leo', serviceId: 'padrao', start });
    return h.status === 200 ? u.post('/api/bookings', { holdId: h.data.holdId, phone: phone() }) : h;
  }));
  assert.equal(done.filter((r) => r.status === 200).length, 1);
  assert.equal(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM bookings WHERE pro_id = 'leo' AND start = ? AND status = 'confirmed'").get(start).n), 1);
});

test('serviços de durações diferentes que se sobrepõem disputam os mesmos blocos', async () => {
  const [a, b, c] = await visitors(server, 3);
  const starts = await laterSlots(a, 'leo', 'completo', 4), start = starts[0]; // 75 min
  assert.equal((await a.post('/api/holds', { proId: 'leo', serviceId: 'completo', start })).status, 200);
  assert.equal((await b.post('/api/holds', { proId: 'leo', serviceId: 'manutencao', start: start + 30 * MIN })).status, 409);
  assert.equal((await c.post('/api/holds', { proId: 'leo', serviceId: 'manutencao', start: start + 60 * MIN })).status, 409, 'os últimos 15 minutos também contam');
});

test('"qualquer profissional": vencem tantos quantos podem atender, cada um com um profissional diferente', async () => {
  const users = await visitors(server, 9);
  const leo = new Set(await laterSlots(users[0], 'leo', 'manutencao', 5));
  const start = (await laterSlots(users[0], 'rafael', 'manutencao', 5)).find((s) => leo.has(s));
  assert.equal(await slotStatus(users[0], 'any', 'manutencao', start), 'free');
  const results = await Promise.all(users.map((u) => u.post('/api/holds', { proId: 'any', serviceId: 'manutencao', start })));
  assert.deepEqual(tally(results), { 200: 2, 409: 7 });
  assert.deepEqual(results.filter((r) => r.status === 200).map((r) => r.data.proId).sort(), ['leo', 'rafael']);
  const loser = users[results.findIndex((r) => r.status === 409)];
  assert.equal(await slotStatus(loser, 'any', 'manutencao', start), 'held', 'ninguém livre: não aparece como disponível');
  // Profissional que não faz o serviço nunca é escolhido
  const [t] = await laterSlots(loser, 'any', 'sessao', 3);
  assert.equal((await loser.post('/api/holds', { proId: 'any', serviceId: 'sessao', start: t })).data.proId, 'bia');
});

test('site e equipe disputando o mesmo horário: só um leva', async () => {
  for (let i = 0; i < 4; i++) {
    const [a, b] = await visitors(server, 2);
    const [start] = await laterSlots(a, 'rafael', 'padrao', 6);
    const byStaff = () => owner.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start, name: 'Por telefone', phone: phone(), channel: 'telefone' });
    const bySite = (u) => u.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start });
    const results = await Promise.all(i % 2 ? [bySite(a), byStaff(), bySite(b)] : [byStaff(), bySite(a), bySite(b)]);
    assert.deepEqual(tally(results), { 200: 1, 409: 2 });
  }
});

test('equipe não passa por cima de uma reserva em andamento; quando ela expira, o horário volta', async () => {
  const a = await visitor(server);
  const [start] = await laterSlots(a, 'leo', 'padrao', 7);
  const hold = await a.post('/api/holds', { proId: 'leo', serviceId: 'padrao', start });
  const create = () => owner.post('/api/staff/bookings', { proId: 'leo', serviceId: 'padrao', start, name: 'Outra Pessoa', phone: phone() });
  assert.equal((await create()).status, 409);
  assert.equal((await owner.post('/api/staff/blocks', { proId: 'leo', start, end: start + 45 * MIN })).status, 409);
  server.db((d) => { d.exec('UPDATE holds SET expires_at = 1'); d.exec("UPDATE slot_units SET expires_at = 1 WHERE kind = 'hold'"); });
  assert.equal((await create()).status, 200, 'reserva vencida não segura o horário');
  const late = await a.post('/api/bookings', { holdId: hold.data.holdId, phone: phone() });
  assert.equal(late.status, 410);
  assert.equal(late.data.code, 'hold_expired');
});

test('cada conta segura um horário por vez', async () => {
  const [a, b] = await visitors(server, 2);
  const [s1, s2] = await laterSlots(a, 'rafael', 'manutencao', 8);
  const h1 = await a.post('/api/holds', { proId: 'rafael', serviceId: 'manutencao', start: s1 });
  assert.equal((await a.post('/api/holds', { proId: 'rafael', serviceId: 'manutencao', start: s2 })).status, 200);
  assert.equal(await slotStatus(b, 'rafael', 'manutencao', s1), 'free', 'o anterior foi liberado');
  assert.equal((await a.post('/api/bookings', { holdId: h1.data.holdId, phone: phone() })).status, 410);
  // Tentar um horário ocupado não derruba a reserva que a pessoa já tinha
  await bookOnSite(b, 'rafael', 'manutencao', s1);
  assert.equal((await a.post('/api/holds', { proId: 'rafael', serviceId: 'manutencao', start: s1 })).status, 409);
  assert.equal(await slotStatus(a, 'rafael', 'manutencao', s2), 'mine');
});

test('remarcação simultânea para o mesmo destino: uma vence e a outra fica exatamente como estava', async () => {
  const [a, b] = await visitors(server, 2);
  const [s1, , s2, , s3] = await laterSlots(a, 'rafael', 'manutencao', 9);
  const b1 = await bookOnSite(a, 'rafael', 'manutencao', s1), b2 = await bookOnSite(b, 'rafael', 'manutencao', s2);
  const results = await Promise.all([b1, b2].map((x) => owner.post(`/api/staff/bookings/${x.id}/reschedule`, { start: s3 })));
  assert.deepEqual(tally(results), { 200: 1, 409: 1 });
  const [lost, original] = results[0].status === 409 ? [b1, s1] : [b2, s2];
  const agenda = (await owner.get(`/api/staff/agenda?days=7&pro=rafael&date=${dayKey(original)}`)).data.bookings;
  assert.equal(agenda.find((x) => x.id === lost.id).start, original);
  const units = server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(lost.id).n);
  assert.equal(units, 2, 'os blocos do horário original continuam ocupados');
});

test('bloqueio e atendimento não se sobrepõem, em qualquer ordem', async () => {
  const a = await visitor(server);
  const [start] = await laterSlots(a, 'leo', 'completo', 10);
  const range = { proId: 'leo', start, end: start + 75 * MIN };
  const [blk, hold] = await Promise.all([owner.post('/api/staff/blocks', { ...range, reason: 'Curso' }), a.post('/api/holds', { proId: 'leo', serviceId: 'completo', start })]);
  assert.deepEqual([blk.status, hold.status].sort(), [200, 409]);
  if (hold.status === 200) { await a.del(`/api/holds/${hold.data.holdId}`); }
  const id = blk.data.id || (await owner.post('/api/staff/blocks', range)).data.id;
  assert.equal(await slotStatus(a, 'leo', 'completo', start), 'busy');
  assert.equal((await owner.post('/api/staff/bookings', { proId: 'leo', serviceId: 'completo', start, name: 'Alguém', phone: phone() })).status, 409);
  assert.equal((await owner.del(`/api/staff/blocks/${id}`)).status, 200);
  assert.equal(await slotStatus(a, 'leo', 'completo', start), 'free');
  const bk = await bookOnSite(a, 'leo', 'completo', start);
  const again = await owner.post('/api/staff/blocks', range);
  assert.equal(again.status, 409);
  assert.match(again.data.error, /Remarque-os/);
  assert.ok((await a.get('/api/bookings')).data.bookings.some((x) => x.id === bk.id && x.status === 'confirmed'));
});

test('cancelar e reservar ao mesmo tempo nunca deixa o horário preso nem duplicado', async () => {
  const users = await visitors(server, 5);
  const [start] = await freeSlots(users[0], 'bia', 'avaliacao').then((l) => l.slice(-1));
  const bk = await bookOnSite(users[0], 'bia', 'avaliacao', start);
  const [cancel, ...rest] = await Promise.all([users[0].del(`/api/bookings/${bk.id}`), ...users.slice(1).map((u) => u.post('/api/holds', { proId: 'bia', serviceId: 'avaliacao', start }))]);
  assert.equal(cancel.status, 200);
  assert.ok(rest.filter((r) => r.status === 200).length <= 1);
  assert.notEqual(await slotStatus(users[0], 'bia', 'avaliacao', start), 'busy');
});
