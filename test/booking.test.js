// Agendamento pelo site e pela equipe: preço combinado, confirmação, idempotência, remarcação e cancelamento.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, bookOnSite, DAY, day, dayKey, demoServer, laterSlots, MIN, OWNER, phone, RECEPTION, slotStatus, staffLogin, visitor, visitors } from './helpers.js';

let server, owner, reception;
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); reception = await staffLogin(server, RECEPTION); });
after(() => server.stop());
const hold = (b, proId, serviceId, start, extra = {}) => b.post('/api/holds', { proId, serviceId, start, ...extra });
const confirm = (b, holdId, extra = {}) => b.post('/api/bookings', { holdId, phone: phone(), ...extra });

test('visitante vê preços e horários, mas precisa entrar para reservar', async () => {
  const anon = server.browser();
  const cat = (await anon.get('/api/catalog')).data;
  assert.ok(cat.services.length && cat.services.every((s) => typeof s.price === 'number'));
  assert.equal(cat.me, null);
  const [start] = await laterSlots(anon, 'rafael', 'padrao');
  const r = await hold(anon, 'rafael', 'padrao', start);
  assert.equal(r.status, 401);
  assert.equal(r.data.code, 'login_required');
  for (const [m, p] of [['GET', '/api/bookings'], ['POST', '/api/bookings'], ['DELETE', '/api/bookings/x'], ['DELETE', '/api/holds/x'], ['POST', '/api/waitlist'], ['PUT', '/api/me/consent'], ['POST', '/api/me/calendar/connect'], ['POST', '/api/me/calendar/disconnect']]) assert.equal((await anon.req(p, { method: m, ...(m === 'GET' ? {} : { body: {} }) })).status, 401, `${m} ${p}`);
});

test('a disponibilidade respeita expediente, intervalo, duração e antecedência mínima', async () => {
  const b = await visitor(server);
  const cat = (await owner.get('/api/staff/catalog')).data, pro = cat.pros.find((p) => p.id === 'bia'), svc = cat.services.find((s) => s.id === 'projeto');
  const { data } = await b.get('/api/availability?pro=bia&service=projeto');
  assert.equal(data.days.length, 30);
  const min = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  for (const d of data.days) {
    const hours = pro.hours[new Date(`${d.date}T12:00`).getDay()];
    assert.equal(d.closed, !hours, d.date);
    for (const s of d.slots) {
      const t = min(s.time);
      assert.ok(t >= min(hours[0]) && t + svc.duration <= min(hours[1]), `${d.date} ${s.time} fora do expediente`);
      for (const [x, y] of pro.breaks) assert.ok(t + svc.duration <= min(x) || t >= min(y), `${s.time} invade o intervalo`);
      assert.ok(s.start >= Date.now() + 29 * MIN, 'antecedência mínima de 30 min');
    }
  }
  assert.equal((await b.get('/api/availability?pro=bia&service=padrao')).status, 409, 'profissional não faz o serviço');
  assert.equal((await b.get('/api/availability?pro=naoexiste&service=padrao')).status, 404);
  assert.equal((await b.get('/api/availability?pro=rafael&service=naoexiste')).status, 404);
});

test('horários inventados são recusados: passado, fora do expediente, desalinhado e além do período', async () => {
  const b = await visitor(server);
  const [start] = await laterSlots(b, 'rafael', 'padrao');
  for (const bad of [at(-1, '10:00'), at(3, '03:00'), at(3, '12:30'), start + 1, start + 7 * MIN, at(45, '10:00'), Date.now() - (Date.now() % (15 * MIN))]) {
    const r = await hold(b, 'rafael', 'padrao', bad);
    assert.equal(r.status, 400, new Date(bad).toString());
  }
  assert.equal((await hold(b, 'bia', 'padrao', start)).status, 409);
});

test('confirmar transforma a reserva em agendamento e ocupa o horário', async () => {
  const [a, b] = await visitors(server, 2);
  const [start] = await laterSlots(a, 'bia', 'sessao');
  const h = (await hold(a, 'bia', 'sessao', start, { expectedPrice: 280 })).data;
  assert.equal(h.price, 280);
  assert.equal(h.end - h.start, 90 * MIN);
  const tel = phone();
  const r = await confirm(a, h.holdId, { phone: tel, name: 'Nome no Pedido', notes: 'Prefiro silêncio', consent: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'confirmed');
  assert.equal(r.data.clientPhone, tel);
  assert.equal((await hold(b, 'bia', 'sessao', start)).status, 409);
  const mine = (await a.get('/api/bookings')).data.bookings;
  assert.deepEqual(mine.map((x) => [x.id, x.start, x.price, x.canChange]), [[r.data.id, start, 280, true]]);
  assert.equal((await b.get('/api/bookings')).data.bookings.length, 0, 'ninguém vê o agendamento dos outros');
  const seen = (await owner.get(`/api/staff/agenda?date=${dayKey(start)}&pro=bia`)).data.bookings.find((x) => x.id === r.data.id);
  assert.deepEqual([seen.clientName, seen.notes, seen.channel], ['Nome no Pedido', 'Prefiro silêncio', 'site']);
  // Versões antigas gravavam dois campos a mais: nada se perde, viram observação
  server.db((d) => d.prepare('UPDATE bookings SET placement = ?, size = ? WHERE id = ?').run('dado antigo', '10 cm', r.data.id));
  const old = (await owner.get(`/api/staff/agenda?date=${dayKey(start)}&pro=bia`)).data.bookings.find((x) => x.id === r.data.id);
  assert.equal(old.notes, 'Prefiro silêncio · dado antigo · 10 cm');
});

test('preço combinado: mudou antes da reserva → avisa; mudou durante a reserva → vale o combinado', async () => {
  const [a, b] = await visitors(server, 2);
  const [s1, , s2] = await laterSlots(a, 'rafael', 'rapido');
  const h = (await hold(a, 'rafael', 'rapido', s1, { expectedPrice: 20 })).data;
  assert.equal((await owner.patch('/api/staff/services/rapido', { price: 35 })).status, 200);
  const stale = await hold(b, 'rafael', 'rapido', s2, { expectedPrice: 20 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'price_changed');
  assert.equal(stale.data.price, 35);
  assert.equal(await slotStatus(a, 'rafael', 'rapido', s2), 'free', 'nada ficou preso');
  assert.equal((await confirm(a, h.holdId)).data.price, 20, 'quem já tinha reservado paga o valor que viu');
  assert.equal((await hold(b, 'rafael', 'rapido', s2, { expectedPrice: 35 })).data.price, 35);
  assert.equal((await owner.patch('/api/staff/services/rapido', { price: 20 })).status, 200);
});

test('expectedPrice só aceita número de verdade', async () => {
  const b = await visitor(server);
  const [start] = await laterSlots(b, 'rafael', 'padrao');
  for (const bad of [null, '', [], '60', -1, true, {}]) assert.equal((await hold(b, 'rafael', 'padrao', start, { expectedPrice: bad })).status, 400, JSON.stringify(bad));
});

test('confirmação repetida devolve o mesmo agendamento, inclusive em paralelo', async () => {
  const [a, b] = await visitors(server, 2);
  const [start] = await laterSlots(a, 'leo', 'padrao');
  const h = (await hold(a, 'leo', 'padrao', start)).data, tel = phone();
  const results = await Promise.all(Array.from({ length: 4 }, () => confirm(a, h.holdId, { phone: tel })));
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(new Set(results.map((r) => r.data.id)).size, 1);
  assert.equal((await confirm(a, h.holdId)).data.id, results[0].data.id, 'e também mais tarde');
  assert.equal((await a.get('/api/bookings')).data.bookings.length, 1);
  assert.equal((await confirm(b, h.holdId)).status, 410, 'a reserva de outra pessoa não serve');
});

test('repetir a confirmação depois do atendimento não mostra comissão nem dados internos ao cliente', async () => {
  const a = await visitor(server);
  const [start] = await laterSlots(a, 'leo', 'padrao');
  const h = (await hold(a, 'leo', 'padrao', start)).data, tel = phone();
  const bk = (await confirm(a, h.holdId, { phone: tel })).data;
  server.db((d) => d.prepare('UPDATE bookings SET start = start - ?, end = end - ? WHERE id = ?').run(4 * DAY, 4 * DAY, bk.id));
  assert.ok((await owner.patch(`/api/staff/bookings/${bk.id}`, { status: 'completed' })).data.commissionValue > 0);
  for (const seen of [bk, (await confirm(a, h.holdId, { phone: tel })).data, ...(await a.get('/api/bookings')).data.bookings]) for (const k of ['commissionPct', 'commissionValue', 'customerId', 'attributed']) assert.ok(!(k in seen), k);
  server.db((d) => { d.prepare('DELETE FROM slot_units WHERE ref = ?').run(bk.id); d.prepare('DELETE FROM bookings WHERE id = ?').run(bk.id); });
});

test('dados inválidos na confirmação não consomem a reserva', async () => {
  const a = await visitor(server);
  const [start] = await laterSlots(a, 'leo', 'manutencao');
  const h = (await hold(a, 'leo', 'manutencao', start)).data;
  for (const body of [{ phone: '123' }, { phone: 11987654321 }, { consent: 'sim' }, { consent: null }, { consent: 1 }, { name: '' }, { name: 'x'.repeat(200) }, { notes: 'x'.repeat(2000) }, { notes: null }]) {
    const r = await confirm(a, h.holdId, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    assert.ok(Object.hasOwn(r.data.fields, Object.keys(body)[0]), 'o erro aponta o campo');
  }
  assert.equal((await confirm(a, h.holdId)).status, 200, 'a pessoa corrige e segue');
});

test('consentimento: só o que foi marcado conta, e o cliente muda quando quiser', async () => {
  const [yes, no] = await visitors(server, 2);
  const slots = await laterSlots(yes, 'rafael', 'manutencao');
  const client = async (id) => (await owner.get(`/api/staff/clients/${id}`)).data;
  const customer = (id) => server.db((d) => d.prepare('SELECT customer_id AS c FROM bookings WHERE id = ?').get(id).c);
  const b1 = await bookOnSite(yes, 'rafael', 'manutencao', slots[0], { consent: true }), b2 = await bookOnSite(no, 'rafael', 'manutencao', slots[2], { consent: false });
  assert.equal((await client(customer(b1.id))).consent, 'granted');
  assert.equal((await client(customer(b2.id))).consent, 'unknown', 'não marcar não é autorizar');
  for (const bad of [{}, { consent: true }, { consent: 'unknown' }, { consent: null }]) assert.equal((await yes.put('/api/me/consent', bad)).status, 400, JSON.stringify(bad));
  await yes.put('/api/me/consent', { consent: 'denied' });
  assert.deepEqual([(await client(customer(b1.id))).consent, (await client(customer(b1.id))).contact.code], ['denied', 'blocked']);
  assert.equal((await yes.get('/api/catalog')).data.me.consent, 'denied');
  await yes.put('/api/me/consent', { consent: 'granted' });
  assert.equal((await client(customer(b1.id))).contact.ok, true);
});

test('serviço, colaborador ou categoria desativados durante a reserva: não confirma, explica e libera o horário', async () => {
  const cases = [
    ['serviço', '/api/staff/services/manutencao', { active: false }, { active: true }],
    ['colaborador', '/api/staff/pros/leo', { active: false }, { active: true }],
    ['categoria', '/api/staff/categories/atendimentos', { active: false }, { active: true }],
    ['serviço que o colaborador deixou de fazer', '/api/staff/pros/leo', { services: ['padrao', 'completo', 'rapido'] }, { services: ['padrao', 'completo', 'rapido', 'manutencao'] }],
  ];
  const a = await visitor(server);
  for (const [what, path, off, on] of cases) {
    const [start] = await laterSlots(a, 'leo', 'manutencao', 5);
    const h = (await hold(a, 'leo', 'manutencao', start)).data;
    assert.equal((await owner.patch(path, off)).status, 200, what);
    const r = await confirm(a, h.holdId);
    assert.equal(r.status, 409, what);
    assert.equal(r.data.code, 'unavailable', what);
    assert.equal((await hold(a, 'leo', 'manutencao', start)).status, 409, `${what}: nem uma nova reserva`);
    assert.equal((await owner.patch(path, on)).status, 200);
    assert.equal(await slotStatus(a, 'leo', 'manutencao', start), 'free', `${what}: horário liberado`);
    assert.equal((await confirm(a, h.holdId)).status, 410);
  }
});

test('ausência cadastrada durante a reserva impede a confirmação', async () => {
  const a = await visitor(server);
  const [start] = await laterSlots(a, 'bia', 'avaliacao', 6);
  const h = (await hold(a, 'bia', 'avaliacao', start)).data, date = dayKey(start);
  assert.equal((await owner.patch('/api/staff/pros/bia', { timeOff: [{ from: date, to: date, reason: 'Consulta médica' }] })).status, 200);
  const r = await confirm(a, h.holdId);
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'unavailable');
  const d = (await a.get('/api/availability?pro=bia&service=avaliacao')).data.days.find((x) => x.date === date);
  assert.equal(d.closed, true);
  assert.ok(!JSON.stringify(d).includes('médica'), 'o motivo não aparece no site');
  await owner.patch('/api/staff/pros/bia', { timeOff: [] });
});

test('por padrão, o cliente cancela até a hora marcada; depois que começa, não', async () => {
  const [a] = await visitors(server, 1), [start] = await laterSlots(a, 'bia', 'avaliacao', 6), bk = await bookOnSite(a, 'bia', 'avaliacao', start);
  await owner.put('/api/staff/settings', { cancelNoticeHours: 0 });
  const move = (ms) => server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(Date.now() + ms, Date.now() + ms + 30 * MIN, bk.id)), can = async () => (await a.get('/api/bookings')).data.bookings.find((x) => x.id === bk.id).canChange;
  move(-MIN); assert.deepEqual([await can(), (await a.del(`/api/bookings/${bk.id}`)).data.code], [false, 'too_late']);
  move(5 * MIN); assert.deepEqual([await can(), (await a.del(`/api/bookings/${bk.id}`)).status], [true, 200]);
});

test('WhatsApp do cliente é opcional: em branco agenda, errado avisa, apagar remove do cadastro', async () => {
  const [a] = await visitors(server, 1), times = await laterSlots(a, 'bia', 'avaliacao', 5);
  await owner.put('/api/staff/settings', { maxUpcoming: 0 });
  const hold = async (start) => (await a.post('/api/holds', { proId: 'bia', serviceId: 'avaliacao', start })).data.holdId;
  const saved = () => server.db((d) => d.prepare('SELECT c.phone_e164 AS p, c.consent FROM clients c JOIN bookings b ON b.customer_id = c.id WHERE b.id = ?').get(first.id));
  const h = await hold(times[0]);
  assert.equal((await a.post('/api/bookings', { holdId: h, phone: '123' })).status, 400);
  const { status, data: first } = await a.post('/api/bookings', { holdId: h, phone: '', consent: true }); assert.equal(status, 200);
  assert.deepEqual({ ...saved() }, { p: null, consent: 'unknown' }, 'sem número não há o que autorizar');
  assert.equal((await a.post('/api/bookings', { holdId: await hold((await laterSlots(a, 'bia', 'avaliacao', 5))[2]), phone: '11955554444' })).status, 200); assert.equal(saved().p, '+5511955554444');
  assert.equal((await a.post('/api/bookings', { holdId: await hold((await laterSlots(a, 'bia', 'avaliacao', 5))[4]) })).status, 200); assert.equal(saved().p, '+5511955554444', 'não enviar o campo não apaga');
  assert.equal((await a.post('/api/bookings', { holdId: await hold((await laterSlots(a, 'bia', 'avaliacao', 6))[2]), phone: null })).status, 200); assert.equal(saved().p, null);
});

test('cancelar libera o horário; só o dono cancela e dentro do prazo', async () => {
  const [a, b] = await visitors(server, 2);
  const [start] = await laterSlots(a, 'bia', 'avaliacao', 7);
  const bk = await bookOnSite(a, 'bia', 'avaliacao', start);
  assert.equal((await b.del(`/api/bookings/${bk.id}`)).status, 404, 'outra pessoa nem enxerga o agendamento');
  await owner.put('/api/staff/settings', { cancelNoticeHours: 168 });
  server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(Date.now() + 5 * DAY, Date.now() + 5 * DAY + 30 * MIN, bk.id));
  const late = await a.del(`/api/bookings/${bk.id}`);
  assert.equal(late.status, 400);
  assert.equal(late.data.code, 'too_late');
  assert.equal((await a.get('/api/bookings')).data.bookings[0].canChange, false);
  await owner.put('/api/staff/settings', { cancelNoticeHours: 2 });
  server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(start, start + 30 * MIN, bk.id));
  assert.equal((await a.del(`/api/bookings/${bk.id}`)).status, 200);
  assert.equal((await a.del(`/api/bookings/${bk.id}`)).status, 404, 'cancelar de novo não faz nada');
  assert.equal((await hold(b, 'bia', 'avaliacao', start)).status, 200);
});

test('remarcação pelo site: mesma marcação, mesmo preço, idempotente, sem perder o horário antigo antes da hora', async () => {
  const [a, b] = await visitors(server, 2);
  const slots = await laterSlots(a, 'rafael', 'padrao', 8), [s1] = slots, s2 = slots.find((s) => s >= s1 + 45 * MIN);
  const bk = await bookOnSite(a, 'rafael', 'padrao', s1);
  await owner.patch('/api/staff/services/padrao', { price: 75 });
  const h = await hold(a, 'rafael', 'padrao', s2, { rescheduleOf: bk.id });
  assert.equal(h.status, 200);
  assert.equal(h.data.price, 60, 'remarcar não muda o preço combinado');
  assert.equal(await slotStatus(b, 'rafael', 'padrao', s1), 'busy', 'até confirmar, o original continua garantido');
  const [r1, r2] = await Promise.all([confirm(a, h.data.holdId), confirm(a, h.data.holdId)]);
  assert.deepEqual([r1.status, r2.status, r1.data.id, r2.data.id], [200, 200, bk.id, bk.id]);
  const mine = (await a.get('/api/bookings')).data.bookings;
  assert.deepEqual(mine.map((x) => [x.start, x.price]), [[s2, 60]]);
  assert.equal(server.db((d) => d.prepare('SELECT reschedule_count AS n FROM bookings WHERE id = ?').get(bk.id).n), 1, 'conta uma vez só');
  assert.equal(await slotStatus(b, 'rafael', 'padrao', s1), 'free');
  await owner.patch('/api/staff/services/padrao', { price: 60 });
  assert.equal((await hold(b, 'rafael', 'padrao', s1, { rescheduleOf: bk.id })).status, 404, 'não remarca o que é dos outros');
  assert.equal((await hold(a, 'rafael', 'manutencao', s1, { rescheduleOf: bk.id })).status, 400, 'remarcar não troca o serviço');
});

test('remarcar para um horário que encosta no próprio atendimento reaproveita os blocos', async () => {
  const a = await visitor(server);
  const slots = await laterSlots(a, 'leo', 'padrao', 9), s1 = slots.find((s) => slots.includes(s + 30 * MIN));
  const bk = await bookOnSite(a, 'leo', 'padrao', s1); // 45 min
  const h = await hold(a, 'leo', 'padrao', s1 + 30 * MIN, { rescheduleOf: bk.id });
  assert.equal(h.status, 200);
  assert.equal((await confirm(a, h.data.holdId)).data.start, s1 + 30 * MIN);
  assert.equal(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(bk.id).n), 3);
});

test('desistir da remarcação mantém o horário original', async () => {
  const [a, b] = await visitors(server, 2);
  const slots = await laterSlots(a, 'leo', 'padrao', 10), s1 = slots.find((s) => slots.includes(s + 30 * MIN));
  const bk = await bookOnSite(a, 'leo', 'padrao', s1);
  const h = (await hold(a, 'leo', 'padrao', s1 + 30 * MIN, { rescheduleOf: bk.id })).data;
  await a.del(`/api/holds/${h.holdId}`);
  assert.equal(await slotStatus(b, 'leo', 'padrao', s1), 'busy');
  assert.equal(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(bk.id).n), 3);
});

test('equipe agenda por telefone, remarca (até para outro profissional) e cancela', async () => {
  const b = await visitor(server);
  const leo = new Set(await laterSlots(b, 'leo', 'padrao', 11));
  const start = (await laterSlots(b, 'rafael', 'padrao', 11)).find((s) => leo.has(s));
  const tel = phone();
  const r = await reception.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start, name: 'Cliente do Telefone', phone: tel, channel: 'telefone', notes: 'Ligou de manhã' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.channel, r.data.price, r.data.clientPhone], ['telefone', 60, tel]);
  const slots = (await reception.get(`/api/staff/slots?pro=rafael&service=padrao&date=${dayKey(start)}&ignore=${r.data.id}`)).data.slots;
  assert.equal(slots.find((s) => s.start === start).free, true, 'o próprio horário aparece livre ao remarcar');
  const moved = await reception.post(`/api/staff/bookings/${r.data.id}/reschedule`, { proId: 'leo', start });
  assert.deepEqual([moved.status, moved.data.proId, moved.data.rescheduleCount], [200, 'leo', 1]);
  assert.equal(await slotStatus(b, 'rafael', 'padrao', start), 'free');
  assert.equal(await slotStatus(b, 'leo', 'padrao', start), 'busy');
  assert.equal((await reception.post(`/api/staff/bookings/${r.data.id}/reschedule`, { proId: 'bia', start })).status, 409, 'ela não faz este serviço');
  assert.equal((await reception.post(`/api/staff/bookings/${r.data.id}/cancel`, { reason: 'Desistiu' })).status, 200);
  assert.equal((await reception.post(`/api/staff/bookings/${r.data.id}/cancel`)).status, 409);
  assert.equal((await reception.post(`/api/staff/bookings/${r.data.id}/reschedule`, { start })).status, 400);
  assert.equal((await reception.patch(`/api/staff/bookings/${r.data.id}`, { status: 'completed' })).status, 400);
});

test('equipe: só dentro do expediente, no máximo 7 dias atrás; realizado só depois do horário', async () => {
  const make = (start) => reception.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'manutencao', start, name: 'Cliente Balcão', phone: phone() });
  assert.equal((await make(at(3, '04:00'))).status, 400);
  assert.equal((await make(at(3, '12:30'))).status, 400, 'intervalo');
  assert.equal((await make(at(-9, '10:00'))).status, 400);
  assert.equal((await make(at(200, '10:00'))).status, 400);
  const b = await visitor(server), [start] = await laterSlots(b, 'rafael', 'manutencao', 12);
  const f = (await make(start)).data;
  for (const status of ['completed', 'no_show']) assert.equal((await owner.patch(`/api/staff/bookings/${f.id}`, { status })).status, 400, 'ainda não aconteceu');
  for (const status of ['cancelled', 'x', null, '']) assert.equal((await owner.patch(`/api/staff/bookings/${f.id}`, { status })).status, 400);
});

test('serviço fora do catálogo não aceita marcação nova, mas a equipe ainda remarca o que já existe', async () => {
  const b = await visitor(server);
  const slots = await laterSlots(b, 'rafael', 'completo', 13), s1 = slots[0], s2 = slots.find((s) => s >= s1 + DAY);
  const bk = await bookOnSite(b, 'rafael', 'completo', s1);
  await owner.patch('/api/staff/services/completo', { active: false });
  assert.equal((await reception.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'completo', start: s2, name: 'Novo', phone: phone() })).status, 409);
  const r = await reception.post(`/api/staff/bookings/${bk.id}/reschedule`, { start: s2 });
  assert.deepEqual([r.status, r.data.start, r.data.end - r.data.start], [200, s2, 75 * MIN]);
  await owner.patch('/api/staff/services/completo', { active: true });
});

test('avisos em tempo real: o site recebe mudanças de horário sem nenhum dado pessoal', async () => {
  const s = await server.browser().open('/api/stream');
  assert.match(s.headers['content-type'], /event-stream/);
  const b = await visitor(server);
  const [start] = await laterSlots(b, 'bia', 'avaliacao', 14);
  await bookOnSite(b, 'bia', 'avaliacao', start, { name: 'Nome Sigiloso' });
  const { until } = await import('./helpers.js');
  await until(() => s.text().includes('"slots"'), { what: 'aviso de horários' });
  s.close();
  assert.ok(!/Sigiloso|bookings|waitlist/.test(s.text()));
  assert.ok(+day(0) < start);
});
