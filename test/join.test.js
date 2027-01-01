// Visitas da mesma pessoa em um cadastro só, sem dar a quem digitou o contato nenhum poder sobre o cadastro.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_DAY, startServer } from './helpers.js';

let server, owner, svc, pro, n = 0; const S = '/api/staff/', DAY = 864e5, ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
before(async () => {
  server = await startServer({ LOCAL_LOGIN: 'true', OWNER_EMAILS: 'Ja1', FIRST_ACCESS_CODE: 'codigo-de-teste-juntar' }); owner = server.browser(); ok(await owner.post(`${S}auth/password`, { code: 'codigo-de-teste-juntar', password: 'senha do dono' }));
  const cat = ok(await owner.post(`${S}categories`, { kind: 'service', name: 'Cabelo' })).id; svc = ok(await owner.post(`${S}services`, { name: 'Corte', categoryId: cat, price: 50, duration: 15, expectedDays: 30 })).id; pro = ok(await owner.post(`${S}pros`, { name: 'Rafa', hours: ALL_DAY, breaks: [], services: [svc] })).id;
});
after(() => server.stop());
const guest = async (name, contact) => { const b = server.browser(); ok(await b.post('/api/auth/guest', { name, contact })); return b; };
const book = async (b, body = {}) => { const t = ok(await b.get(`/api/availability?pro=${pro}&service=${svc}`)).days.slice(2).flatMap((d) => d.slots).filter((x) => x.status === 'free')[n++ % 5].start, h = await b.post('/api/holds', { proId: pro, serviceId: svc, start: t }); return h.status === 200 ? b.post('/api/bookings', { holdId: h.data.holdId, ...body }) : h; };
const past = async (id, days) => { const t = Date.now() - days * DAY; server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(t, t + 9e5, id)); ok(await owner.patch(`${S}bookings/${id}`, { status: 'completed' })); };
const visit = async (name, contact, days) => { const b = await guest(name, contact); await past(ok(await book(b)).id, days); return b; };
const list = async (q) => ok(await owner.get(`${S}clients?q=${encodeURIComponent(q)}`)).clients, card = async (id) => ok(await owner.get(`${S}clients/${id}`));

test('João volta todo mês com um acesso novo: um cadastro, três visitas, intervalo certo no CRM', async () => {
  for (const [name, d] of [['João', 95], ['joao silva', 65], ['João Silva', 35]]) await visit(name, '11955551234', d);
  const c = await list('5555-1234'.replace('-', '')); assert.deepEqual(c.map((x) => [x.name, x.visits, x.interval, x.daysLate]), [['joao silva', 3, 30, 5]]);
  await visit('João', '(11) 95555-1234', 1); const [x] = await list('55551234'); assert.deepEqual([x.visits, x.daysLate], [4, 0], 'atendido ontem não aparece atrasado');
  const m = await visit('Lia Reis', 'lia@exemplo.com', 40); await visit('Lia', 'LIA@exemplo.com', 10); assert.deepEqual((await list('lia@')).map((z) => z.visits), [2], 'pelo e-mail também'); assert.equal(ok(await m.get('/api/bookings')).bookings.length, 1, 'cada aparelho vê só o que marcou');
});

test('família, dúvida e "são pessoas diferentes" não são juntados', async () => {
  await visit('Maria', '11955550010', 10); await visit('Pedro', '11955550010', 5); assert.equal((await list('55550010')).length, 2); assert.ok(ok(await owner.get(`${S}clients/duplicates`)).pairs.length >= 1);
  await visit('Ana Lima', '11955550011', 20); await visit('Ana Dias', '11955550011', 10); await visit('Ana', '11955550011', 5); assert.equal((await list('55550011')).length, 3, '"Ana" pode ser qualquer uma das duas');
  ok(await owner.post(`${S}clients`, { name: 'Caio', phone: '11955550012' })); ok(await owner.post(`${S}clients`, { name: 'Caio Neto', phone: '11955550012', shared: true })); await visit('Caio', '11955550012', 3); assert.equal((await list('55550012')).length, 3, 'a equipe disse que são dois: o terceiro pode ser qualquer um');
});

test('quem só digitou o contato não apaga, não muda o telefone, não reativa mensagens nem descobre a recusa', async () => {
  const id = ok(await owner.post(`${S}clients`, { name: 'Rosa Alves', phone: '11955550020', email: 'rosa@exemplo.com', notes: 'cliente antiga' })).id;
  const real = ok(await owner.post(`${S}bookings`, { proId: pro, serviceId: svc, start: ok(await owner.get(`/api/availability?pro=${pro}&service=${svc}`)).days[8].slots.filter((x) => x.status === 'free')[0].start, clientId: id })).id;
  const x = await guest('Rosa', '11955550020'), b = ok(await book(x)); assert.equal((await card(id)).history.length, 2); assert.deepEqual(ok(await x.get('/api/bookings')).bookings.map((z) => z.id), [b.id]);
  ok(await owner.patch(`${S}clients/${id}`, { consent: 'denied', doNotContact: true })); assert.equal(ok(await x.get('/api/catalog')).me.consent, 'unknown'); assert.equal((await x.put('/api/me/consent', { consent: 'granted' })).status, 409); assert.equal((await card(id)).doNotContact, true);
  ok(await book(x, { phone: '11900001111' })); assert.equal((await card(id)).phone, '(11) 95555-0020', 'trocar o número abre outro cadastro');
  const y = await guest('Rosa', '11955550020'); ok(await book(y)); assert.deepEqual(ok(await y.del('/api/me')), { ok: true, kept: true });
  const c = await card(id); assert.deepEqual([c.name, c.notes, c.history.find((h) => h.id === real).status], ['Rosa Alves', 'cliente antiga', 'confirmed']);
});

test('o primeiro acesso também não manda nas visitas dos outros; a equipe apaga tudo de uma vez', async () => {
  const a = await guest('Téo', '11955550030'); ok(await book(a)); const b = await guest('Téo', '11955550030'), kb = ok(await book(b)), [c] = await list('55550030');
  ok(await book(a, { phone: '11955550031' })); assert.equal((await card(c.id)).phone, '(11) 95555-0030');
  assert.equal(ok(await a.del('/api/me')).ok, true); assert.equal(ok(await b.get('/api/bookings')).bookings.find((z) => z.id === kb.id).status, 'confirmed', 'o horário do outro aparelho continua');
  ok(await owner.post(`${S}clients/${c.id}/erase`)); assert.equal((await b.get('/api/bookings')).status, 401); assert.equal((await list('55550030')).length, 0);
});

test('bloqueio vale para quem está ligado; link da equipe abre o acesso que marcou por último; limite não manda cancelar o que a pessoa não vê', async () => {
  const a = await guest('Bia', '11955550040'); ok(await book(a)); const b = await guest('Bia', '11955550040'), kb = ok(await book(b)), [c] = await list('55550040');
  const u = new URL(ok(await owner.post(`${S}clients/${c.id}/reset`)).url), z = server.browser(); ok(await z.post('/api/auth/reset', { code: u.searchParams.get('entrar') })); assert.equal(ok(await z.get('/api/bookings')).bookings[0].id, kb.id);
  ok(await book(a)); const r = await book(await guest('Bia', '11955550040')); assert.equal(r.data.code, 'too_many_contact'); assert.doesNotMatch(r.data.error, /Meus horários/);
  ok(await owner.post(`${S}clients/${c.id}/block`, { blocked: true, cancelUpcoming: true })); assert.equal((await book(b)).data.code, 'booking_blocked');
});

test('ao atualizar, junta uma única vez o que já estava separado', async () => {
  server.db((d) => { const k = Object.keys(d.prepare('SELECT * FROM clients LIMIT 1').get()).filter((x) => !['id', 'name', 'phone_e164', 'user_id', 'email'].includes(x)); for (const [id, name] of [['v1', 'Gil Costa'], ['v2', 'Gil'], ['v3', 'Gil Costa'], ['v4', 'Nara']]) d.exec(`INSERT INTO clients (id, name, phone_e164, ${k}) SELECT '${id}', '${name}', '+5511955550050', ${k} FROM clients LIMIT 1`); d.exec("DELETE FROM instance WHERE key = 'joined_repeated'"); });
  await server.restart(); assert.deepEqual((await list('55550050')).map((x) => x.name).sort(), ['Gil Costa', 'Nara']);
  assert.ok(ok(await owner.get(`${S}audit`)).items.some((i) => i.action === 'client.joined'));
});
