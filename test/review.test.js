// Defeitos achados na revisão independente: cada teste reproduz o cenário original.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { at, bookOnSite, day, dayKey, enter, laterSlots, phone, realServer } from './helpers.js';

let google, r, server, owner, reception, seq = 0;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r);
  ok(await owner.post('/api/staff/access', { email: 'recepcao@exemplo.com', role: 'receptionist' }));
  reception = await enter(server, google, 'recepcao@exemplo.com', 'staff');
});
after(async () => { await server.stop(); await google.stop(); });

const book = async (proId, serviceId, start, extra = {}) => ok(await owner.post('/api/staff/bookings', { proId, serviceId, start, name: `Pessoa ${++seq}`, phone: phone(), channel: 'presencial', ...extra }));
const client = async (id) => ok(await owner.get(`/api/staff/clients/${id}`));

test('quem só digitou o telefone de outra pessoa não vê nem muda a preferência dela', async () => {
  const tel = phone(), victim = ok(await owner.post('/api/staff/clients', { name: 'João', phone: tel, consent: 'granted' })).id;
  const other = await enter(server, google, 'estranho@exemplo.com');
  const [start] = await laterSlots(other, r.rafa, r.curto);
  const b = await bookOnSite(other, r.rafa, r.curto, start, { phone: tel });
  assert.equal(ok(await other.get('/api/catalog')).me.consent, 'unknown', 'não revela a preferência');
  ok(await other.put('/api/me/consent', { consent: 'denied' }));
  let c = await client(victim);
  assert.deepEqual([c.consent, c.doNotContact], ['granted', false]);
  assert.equal(ok(await other.get('/api/catalog')).me.consent, 'denied', 'a própria escolha fica guardada');
  assert.ok(!c.history.some((h) => h.id === b.id), 'e nada é anexado ao cadastro dela');
});

test('mesmo número e nome: as visitas aparecem juntas para a equipe, mas a conta não vira dona do cadastro; só depois que a gestão junta', async () => {
  const tel = phone(), id = ok(await owner.post('/api/staff/clients', { name: 'Maria', phone: tel, consent: 'granted' })).id;
  const maria = await enter(server, google, 'maria@exemplo.com');
  const start = (await laterSlots(maria, r.leo, r.curto))[0], b = await bookOnSite(maria, r.leo, r.curto, start, { phone: tel });
  server.db((d) => d.prepare('UPDATE bookings SET start = start - 864000000, end = end - 864000000 WHERE id = ?').run(b.id));
  ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' }));
  ok(await maria.put('/api/me/consent', { consent: 'granted' }));
  assert.equal((await client(id)).history.length, 1, 'visita reunida no cadastro da recepção');
  ok(await maria.put('/api/me/consent', { consent: 'denied' }));
  assert.equal((await maria.put('/api/me/consent', { consent: 'granted' })).status, 409, 'recusar vale; voltar atrás, só com a equipe');
  const own = server.db((d) => d.prepare('SELECT user_id, email FROM clients WHERE id = ?').get(id)); assert.deepEqual([own.user_id, own.email], [null, null]);
  const c = await client(id);
  assert.deepEqual([c.consent, c.doNotContact, c.history.length], ['denied', true, 1]);
});

test('baixa desfeita e remarcada para outro colaborador usa a comissão de quem atendeu', async () => {
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { commission: 40 }));
  const b = await book(r.rafa, r.curto, at(-1, '09:00'));
  assert.equal(ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' })).commissionValue, 30);
  ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'confirmed' }));
  ok(await owner.post(`/api/staff/bookings/${b.id}/reschedule`, { proId: r.leo, start: at(-1, '11:00') }));
  const done = ok(await owner.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' }));
  assert.deepEqual([done.commissionPct, done.commissionValue], [40, 24]);
});

test('a recepção não recebe comissão nem receita em nenhuma resposta', async () => {
  const b = await book(r.rafa, r.curto, at(-1, '13:00'));
  const seen = [ok(await reception.patch(`/api/staff/bookings/${b.id}`, { status: 'completed' })), ok(await reception.get(`/api/staff/agenda?date=${dayKey(day(-1))}&days=1`)), ok(await reception.get('/api/staff/dashboard')), ok(await reception.get('/api/staff/crm/returns')), ok(await reception.get('/api/staff/clients'))];
  assert.ok(seen[1].bookings.length > 0);
  for (const x of seen) assert.doesNotMatch(JSON.stringify(x), /"(commission\w*|revenue|ticket)":/);
  assert.match(JSON.stringify(ok(await owner.get(`/api/staff/agenda?date=${dayKey(day(-1))}&days=1`))), /"commissionValue":30/);
});

test('colaborador promovido volta a ser só colaborador', async () => {
  const email = 'leo@exemplo.com', role = async () => { const b = await enter(server, google, email, 'staff'); return ok(await b.get('/api/staff/me')).role; };
  ok(await owner.post('/api/staff/access', { email, role: 'receptionist' }));
  assert.equal(await role(), 'receptionist');
  const row = ok(await owner.get('/api/staff/access')).access.find((a) => a.email === email);
  assert.equal(row.proId, r.leo);
  ok(await owner.patch(`/api/staff/access/${row.id}`, { role: 'professional' }));
  assert.equal(await role(), 'professional');
  // Outro caminho: acesso administrativo desligado e e-mail regravado na ficha
  ok(await owner.post('/api/staff/access', { email, role: 'receptionist' }));
  ok(await owner.patch(`/api/staff/access/${row.id}`, { active: false }));
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { email: null }));
  ok(await owner.patch(`/api/staff/pros/${r.leo}`, { email }));
  assert.equal(await role(), 'professional');
  const plain = ok(await owner.get('/api/staff/access')).access.find((a) => a.email === 'recepcao@exemplo.com');
  assert.equal((await owner.patch(`/api/staff/access/${plain.id}`, { role: 'professional' })).status, 400, 'sem ficha de colaborador não há para onde voltar');
});

test('lista de espera: nada de oferta em dia de ausência; agendar pela oferta encerra a espera', async () => {
  const wait = async (name) => { const id = ok(await owner.post('/api/staff/clients', { name, phone: phone() })).id; ok(await owner.post('/api/staff/waitlist', { clientId: id, serviceId: r.curto, dateFrom: dayKey(day(3)), dateTo: dayKey(day(4)) })); return id; };
  const id = await wait('Espera Um'), list = async () => ok(await owner.get('/api/staff/waitlist'));
  const a = await book(r.rafa, r.curto, at(3, '15:00')), b = await book(r.rafa, r.curto, at(4, '15:00'));
  ok(await owner.patch(`/api/staff/pros/${r.rafa}`, { timeOff: [{ from: dayKey(day(3)), to: dayKey(day(3)), reason: 'Folga' }] }));
  assert.equal(ok(await owner.post(`/api/staff/bookings/${a.id}/cancel`)).waiting, 0);
  assert.equal(ok(await owner.post(`/api/staff/bookings/${b.id}/cancel`)).waiting, 1);
  const { offers: [offer] } = await list();
  ok(await owner.post('/api/staff/bookings', { clientId: id, proId: offer.proId, serviceId: offer.serviceId, start: offer.start, offerId: offer.id, channel: 'telefone' }));
  const left = await list();
  assert.deepEqual([left.offers.length, left.entries.filter((e) => e.clientId === id).length], [0, 0]);
});

test('bloqueio fora do expediente não muda a ocupação; dentro dele, muda', async () => {
  const id = ok(await owner.post('/api/staff/pros', { name: 'Caio', hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, ['10:00', '12:00']])), breaks: [['11:00', '11:30']], services: [r.curto], commission: 50 })).id;
  for (const p of [r.rafa, r.leo]) ok(await owner.patch(`/api/staff/pros/${p}`, { active: false }));
  const future = 20, occ = async () => ok(await owner.get(`/api/staff/finance?period=week&date=${dayKey(day(future))}`)).occupancy;
  await book(id, r.curto, at(future, '10:00'));
  const start = await occ();
  assert.ok(start > 0);
  ok(await owner.post('/api/staff/blocks', { proId: id, start: at(future, '15:00'), end: at(future, '20:00') }));
  ok(await owner.post('/api/staff/blocks', { proId: id, start: at(future, '11:00'), end: at(future, '11:30') }));
  assert.equal(await occ(), start, 'à tarde e no intervalo ele já não atendia');
  ok(await owner.post('/api/staff/blocks', { proId: id, start: at(future, '11:30'), end: at(future, '12:00') }));
  assert.ok(await occ() > start);
});
