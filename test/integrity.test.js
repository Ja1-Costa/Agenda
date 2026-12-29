// Integridade: nada muda por baixo de uma reserva sem o cliente saber, e nenhuma identidade é presumida.
// Cada teste reproduz um cenário da auditoria da versão 1.1.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { ALL_DAY, at, bookOnSite, day, dayKey, enter, laterSlots, linkCalendar, MIN, phone, realServer, slotStatus } from './helpers.js';

let google, r, server, owner, n = 0;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const LEO = 'leo@exemplo.com';
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); });
afterEach(() => google.reset());
after(async () => { await server.stop(); await google.stop(); });

const person = () => enter(server, google, `pessoa${++n}@exemplo.com`);
const hold = (b, proId, serviceId, start, extra = {}) => b.post('/api/holds', { proId, serviceId, start, ...extra });
const confirm = (b, holdId, extra = {}) => b.post('/api/bookings', { holdId, phone: phone(), ...extra });
const pro = (id, body) => owner.patch(`/api/staff/pros/${id}`, body);
const units = (id) => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(id).n);

/* ═════ 1. Confirmação ═════ */
test('expediente, intervalo ou duração mudam durante a reserva: não confirma, explica e libera o horário', async () => {
  const wd = (ms) => new Date(ms).getDay();
  const cases = [
    ['expediente encurtado', (s) => pro(r.leo, { hours: { ...ALL_DAY, [wd(s)]: ['18:00', '19:00'] } }), () => pro(r.leo, { hours: ALL_DAY })],
    ['deixou de atender neste dia da semana', (s) => pro(r.leo, { hours: { ...ALL_DAY, [wd(s)]: null } }), () => pro(r.leo, { hours: ALL_DAY })],
    ['novo intervalo', () => pro(r.leo, { breaks: [['10:00', '11:00']] }), () => pro(r.leo, { breaks: [] })],
    ['férias', (s) => pro(r.leo, { timeOff: [{ from: dayKey(s), to: dayKey(s) }] }), () => pro(r.leo, { timeOff: [] })],
    ['serviço ficou mais longo', () => owner.patch(`/api/staff/services/${r.curto}`, { duration: 60 }), () => owner.patch(`/api/staff/services/${r.curto}`, { duration: 30 })],
  ];
  const b = await person(), start = at(5, '10:00');
  for (const [what, change, undo] of cases) {
    const h = ok(await hold(b, r.leo, r.curto, start));
    ok(await change(start));
    const c = await confirm(b, h.holdId);
    assert.deepEqual([c.status, c.data.code], [409, 'unavailable'], what);
    assert.ok(c.data.error.length > 20, what);
    assert.equal(units(h.holdId), 0, `${what}: nada ficou preso`);
    assert.equal(ok(await b.get('/api/bookings')).bookings.length, 0, what);
    ok(await undo());
    assert.equal(await slotStatus(b, r.leo, r.curto, start), 'free', `${what}: o horário voltou`);
  }
});

test('mudança que não atinge o horário reservado não atrapalha; e mudar o passo da grade também não', async () => {
  const b = await person(), start = at(5, '10:30');
  const h = ok(await hold(b, r.leo, r.curto, start));
  ok(await pro(r.leo, { breaks: [['12:00', '13:00']], slotStep: 60, hours: { ...ALL_DAY, [new Date(start).getDay()]: ['10:00', '19:00'] } }));
  ok(await confirm(b, h.holdId));
  ok(await pro(r.leo, { breaks: [], slotStep: 30, hours: ALL_DAY }));
});

/* ═════ 2. Remarcação ═════ */
test('serviço mudou de preço e duração depois: remarcar mantém o que foi contratado', async () => {
  const b = await person(), start = at(6, '10:00'), bk = await bookOnSite(b, r.rafa, r.curto, start);
  assert.deepEqual([bk.price, bk.end - bk.start], [60, 30 * MIN]);
  ok(await owner.patch(`/api/staff/services/${r.curto}`, { price: 100, duration: 60 }));
  try {
    const free = ok(await b.get(`/api/availability?pro=${r.rafa}&service=${r.curto}&move=${bk.id}`));
    assert.deepEqual([free.duration, free.price], [30, 60], 'a tela mostra as condições contratadas');
    const h = ok(await hold(b, r.rafa, r.curto, at(6, '15:00'), { rescheduleOf: bk.id }));
    assert.deepEqual([h.end - h.start, h.price], [30 * MIN, 60]);
    const moved = ok(await confirm(b, h.holdId));
    assert.deepEqual([moved.id, moved.price, moved.end - moved.start], [bk.id, 60, 30 * MIN]);
    const staff = ok(await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { start: at(6, '17:00') }));
    assert.deepEqual([staff.price, staff.end - staff.start], [60, 30 * MIN]);
    const other = await person();
    assert.equal((await other.get(`/api/availability?pro=${r.rafa}&service=${r.curto}&move=${bk.id}`)).status, 404, 'só o dono consulta o próprio agendamento');
  } finally { ok(await owner.patch(`/api/staff/services/${r.curto}`, { price: 60, duration: 30 })); }
});

test('remarcação que falha deixa o agendamento original intacto', async () => {
  const b = await person(), start = at(7, '10:00'), bk = await bookOnSite(b, r.rafa, r.curto, start);
  const h = ok(await hold(b, r.leo, r.curto, at(7, '15:00'), { rescheduleOf: bk.id }));
  ok(await pro(r.leo, { timeOff: [{ from: dayKey(day(7)), to: dayKey(day(7)) }] }));
  assert.equal((await confirm(b, h.holdId)).data.code, 'unavailable');
  const [mine] = ok(await b.get('/api/bookings')).bookings;
  assert.deepEqual([mine.id, mine.start, mine.proId, mine.status], [bk.id, start, r.rafa, 'confirmed']);
  assert.deepEqual([units(bk.id), units(h.holdId)], [2, 0], 'o horário antigo continua ocupado e o novo foi solto');
  ok(await pro(r.leo, { timeOff: [] }));
});

/* ═════ 3. Identidade ═════ */
test('duas contas Google com o mesmo telefone: cadastros, histórico e preferências separados', async () => {
  const tel = phone(), a = await person(), b = await person(), [s1, , s2] = (await laterSlots(a, r.rafa, r.curto, 8));
  const first = await bookOnSite(a, r.rafa, r.curto, s1, { phone: tel, consent: true }), second = await bookOnSite(b, r.rafa, r.curto, s2, { phone: tel });
  const customer = (id) => server.db((d) => d.prepare('SELECT customer_id AS c FROM bookings WHERE id = ?').get(id).c);
  assert.notEqual(customer(first.id), customer(second.id), 'telefone igual não junta duas contas');
  assert.deepEqual([ok(await a.get('/api/bookings')).bookings.map((x) => x.id), ok(await b.get('/api/bookings')).bookings.map((x) => x.id)], [[first.id], [second.id]]);
  assert.equal(ok(await b.get('/api/catalog')).me.consent, 'unknown');
  ok(await b.put('/api/me/consent', { consent: 'denied' }));
  assert.equal(ok(await a.get('/api/catalog')).me.consent, 'granted', 'recusar numa conta não mexe na outra');
  assert.equal((await b.del(`/api/bookings/${first.id}`)).status, 404);
  assert.equal((await hold(b, r.rafa, r.curto, at(9, '10:00'), { rescheduleOf: first.id })).status, 404);
});

test('telefone digitado no site nunca assume nem altera um cadastro da recepção', async () => {
  const tel = phone(), id = ok(await owner.post('/api/staff/clients', { name: 'João da Recepção', phone: tel })).id;
  const b = await person(), [start] = await laterSlots(b, r.leo, r.curto, 9);
  const bk = await bookOnSite(b, r.leo, r.curto, start, { phone: tel, consent: true });
  const card = ok(await owner.get(`/api/staff/clients/${id}`));
  assert.deepEqual([card.consent, card.name, card.history.length], ['unknown', 'João da Recepção', 0]);
  const own = server.db((d) => d.prepare('SELECT customer_id AS c FROM bookings WHERE id = ?').get(bk.id).c);
  assert.notEqual(own, id);
  assert.equal(ok(await owner.get(`/api/staff/clients/${own}`)).duplicates[0].id, id, 'a gestão é avisada do possível repetido');
});

/* ═════ 5. Google Agenda ═════ */
test('compromisso externo criado durante a reserva impede a confirmação', async () => {
  const leo = await enter(server, google, LEO, 'staff');
  await linkCalendar(google, leo, { email: LEO, area: 'staff' });
  const b = await person(), start = at(10, '10:00'), h = ok(await hold(b, r.leo, r.curto, start));
  google.addEvent(LEO, { summary: 'Surgiu agora', start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + 30 * MIN).toISOString() } });
  const c = await confirm(b, h.holdId);
  assert.deepEqual([c.status, c.data.code], [409, 'slot_taken']);
  assert.equal(units(h.holdId), 0);
});

test('consulta ao Google falhou: horário não é oferecido como livre, nem reservado, nem confirmado às cegas', async () => {
  const b = await person(), start = at(11, '10:00'), h = ok(await hold(b, r.leo, r.curto, start));
  google.fail = { calendar: 500 };
  const c = await confirm(b, h.holdId);
  assert.deepEqual([c.status, c.data.code], [503, 'external_unknown']);
  assert.match(c.data.error, /agenda/i);
  assert.equal(units(h.holdId), 2, 'a reserva continua valendo para tentar de novo');
  await server.restart(); // sem lista guardada
  const seen = ok(await b.get(`/api/availability?pro=${r.leo}&service=${r.curto}`));
  assert.ok(seen.days.flatMap((d) => d.slots).every((s) => !['free'].includes(s.status)), 'nada é oferecido como livre');
  assert.equal(seen.unverified, true);
  assert.equal((await hold(b, r.leo, r.curto, at(11, '15:00'))).data.code, 'external_unknown');
  const any = ok(await b.get(`/api/availability?pro=any&service=${r.curto}`));
  assert.ok(any.days.flatMap((d) => d.slots).some((s) => s.status === 'free'), 'quem não depende do Google continua disponível');
  const staff = { proId: r.leo, serviceId: r.curto, start: at(11, '16:00'), name: 'Por telefone', phone: phone() };
  assert.equal((await owner.post('/api/staff/bookings', staff)).data.code, 'external_unknown');
  assert.equal(ok(await owner.post('/api/staff/bookings', { ...staff, skipExternal: true })).status, 'confirmed', 'a equipe pode decidir, sabendo do risco');
  google.reset();
});

test('insistir na confirmação com o Google fora do ar não prorroga a reserva', async () => {
  const b = await person(), h = ok(await hold(b, r.leo, r.curto, at(12, '10:00'))), end = Date.now() + 20_000;
  server.db((d) => { d.prepare('UPDATE holds SET expires_at = ?, deadline = ? WHERE id = ?').run(end, end, h.holdId); d.prepare('UPDATE slot_units SET expires_at = ? WHERE ref = ?').run(end, h.holdId); });
  google.fail = { calendar: 500 };
  for (let i = 0; i < 4; i++) for (const x of await Promise.all([confirm(b, h.holdId), confirm(b, h.holdId)])) assert.equal(x.data.code, 'external_unknown'); // aos pares, ao mesmo tempo
  assert.deepEqual(server.db((d) => [d.prepare('SELECT expires_at AS e FROM holds WHERE id = ?').get(h.holdId).e, d.prepare('SELECT MAX(expires_at) AS e FROM slot_units WHERE ref = ?').get(h.holdId).e]), [end, end]);
  google.reset();
  assert.equal((await confirm(b, h.holdId)).status, 200, 'o Google voltou dentro do prazo: confirma');
});

/* ═════ Achados da revisão independente ═════ */
test('recepção agenda por telefone: conta do aplicativo com o mesmo número nunca recebe o horário sozinha', async () => {
  const tel = phone(), maria = await enter(server, google, 'maria.curiosa@exemplo.com'), [s0, s1] = await laterSlots(maria, r.rafa, r.curto, 13);
  await bookOnSite(maria, r.rafa, r.curto, s0, { phone: tel, name: 'Maria' });
  const name = server.db((d) => d.prepare('SELECT name FROM clients WHERE phone_e164 = ?').get(`+55${tel.replace(/\D/g, '')}`)).name;
  const book = (x) => owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start: s1, name, phone: tel, ...x });
  const ask = await book();
  assert.deepEqual([ask.status, ask.data.code, ask.data.clients.map((c) => c.hasAccount)], [409, 'phone_exists', [true]]);
  ok(await book({ newClient: true }));
  assert.equal(ok(await maria.get('/api/bookings')).bookings.length, 1, 'não vê o horário marcado para outra pessoa');
});

test('a equipe mudou o horário enquanto o cliente remarcava: não passa por cima, e nada se perde', async () => {
  const b = await person(), free = await laterSlots(b, r.rafa, r.curto, 14), bk = await bookOnSite(b, r.rafa, r.curto, free[0]);
  const h = ok(await hold(b, r.rafa, r.curto, free[4], { rescheduleOf: bk.id }));
  ok(await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { start: free[8] }));
  assert.equal((await confirm(b, h.holdId)).data.code, 'moved');
  assert.equal(ok(await b.get('/api/bookings')).bookings[0].start, free[8]);
  assert.equal(units(h.holdId), 0);
});

test('renovar a mesma reserva sem parar tem limite', async () => {
  const b = await person(), start = (await laterSlots(b, r.rafa, r.curto, 15))[0], got = [];
  for (let i = 0; i < 8; i++) got.push((await hold(b, r.rafa, r.curto, start)).status);
  assert.deepEqual([got[0], got.at(-1)], [200, 429]);
});

test('cinco mil clientes: a lista e a ficha não travam o servidor', async () => {
  server.db((d) => { d.exec('BEGIN'); const add = d.prepare("INSERT INTO clients (id, establishment_id, name, phone_e164, email, consent, source, created_at, updated_at) VALUES (?, 'est', ?, ?, ?, 'unknown', 'painel', 1, 1)"); for (let i = 0; i < 5000; i++) add.run(`m_${i}`, `Massa ${i}`, `+55119${String(10_000_000 + (i % 4990))}`, `m${i % 4995}@exemplo.com`); d.exec('COMMIT'); });
  const t = performance.now(), list = ok(await owner.get('/api/staff/clients?q=massa&limit=30'));
  assert.ok(performance.now() - t < 1000, `lista em ${Math.round(performance.now() - t)} ms`);
  assert.ok(list.duplicates >= 15, `10 pares por telefone e 5 por e-mail (${list.duplicates})`);
  assert.equal(ok(await owner.get('/api/staff/clients/m_1')).duplicates.length, 2, 'um pelo telefone, outro pelo e-mail');
});
