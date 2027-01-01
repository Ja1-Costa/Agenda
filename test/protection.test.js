// Proteção contra abuso, aviso de cancelamento, senha nova, lembrete no celular, Google opcional e exclusão de dados.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { ALL_DAY, DAY, googleLogin, linkCalendar, startServer, until } from './helpers.js';

let server, google, owner, svc, pro, n = 0;
const S = '/api/staff/', ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
before(async () => {
  google = await startFakeGoogle();
  server = await startServer({ ...google.env, LOCAL_LOGIN: 'true', OWNER_EMAILS: 'Ja1', FIRST_ACCESS_CODE: 'codigo-de-teste-protecao', BOOKINGS_PER_IP_DAY: '5' });
  owner = server.browser(); ok(await owner.post(`${S}auth/password`, { code: 'codigo-de-teste-protecao', password: 'senha do dono' }));
  const cat = ok(await owner.post(`${S}categories`, { kind: 'service', name: 'Geral' })).id; svc = ok(await owner.post(`${S}services`, { name: 'Corte', categoryId: cat, price: 50, duration: 15 })).id;
  pro = ok(await owner.post(`${S}pros`, { name: 'Rafa', email: 'rafa@exemplo.com', hours: ALL_DAY, breaks: [], services: [svc] })).id;
});
after(async () => { await server.stop(); await google.stop(); });

const account = async (ip) => { n++; const b = server.browser(); if (ip) b.ip = ip; b.email = `pessoa${n}@exemplo.com`; ok(await b.post('/api/auth/register', { name: `Pessoa ${n}`, email: b.email, password: 'senha 12345' })); return b; };
let used = 0;
const times = async (b) => ok(await b.get(`/api/availability?pro=${pro}&service=${svc}`)).days.slice(2).flatMap((d) => d.slots).filter((x) => x.status === 'free').map((x) => x.start);
const hold = async (b, extra = {}) => b.post('/api/holds', { proId: pro, serviceId: svc, start: (await times(b))[used++ % 3], ...extra });
const book = async (b, body = {}) => { const h = await hold(b); return h.status === 200 ? b.post('/api/bookings', { holdId: h.data.holdId, ...body }) : h; };
const clientOf = (b) => server.db((d) => d.prepare('SELECT c.id FROM clients c JOIN users u ON u.id = c.user_id WHERE u.email = ?').get(b.email))?.id;

test('teto por cliente: para no 3º, vale na corrida, libera ao cancelar, remarcar não conta, e o dono ajusta', async () => {
  const a = await account('10.1.0.1'), got = []; for (let i = 0; i < 3; i++) got.push(ok(await book(a)));
  const r = await book(a); assert.deepEqual([r.status, r.data.code], [409, 'too_many']);
  const move = ok(await hold(a, { rescheduleOf: got[0].id })); ok(await a.post('/api/bookings', { holdId: move.holdId }));
  ok(await a.del(`/api/bookings/${got[1].id}`)); ok(await book(a)); assert.equal((await book(a)).status, 409);
  // Reservou com vaga no teto e o teto baixou antes de confirmar: a gravação confere de novo e solta o horário
  ok(await a.del(`/api/bookings/${got[2].id}`)); const h = ok(await hold(a)); ok(await owner.put(`${S}settings`, { maxUpcoming: 1 }));
  assert.equal((await a.post('/api/bookings', { holdId: h.holdId })).data.code, 'too_many'); assert.equal(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE ref = ?').get(h.holdId).n), 0);
  assert.equal((await owner.put(`${S}settings`, { maxUpcoming: 99 })).status, 400); ok(await owner.put(`${S}settings`, { maxUpcoming: 3 }));
  // A equipe não tem teto
  for (let i = 0; i < 4; i++) ok(await owner.post(`${S}bookings`, { proId: pro, serviceId: svc, start: (await times(a))[0], clientId: clientOf(a) }));
});

test('várias contas novas na mesma conexão: para no teto do dia, mesmo depois de reiniciar; outra rede e quem já foi atendido seguem', async () => {
  const ip = '10.2.0.1', list = []; for (let i = 0; i < 5; i++) { const b = await account(ip); list.push(b); ok(await book(b)); }
  const more = await account(ip); assert.deepEqual([(await book(more)).data.code], ['too_many_origin']);
  await server.restart(); assert.equal((await book(more)).data.code, 'too_many_origin', 'o teto não fica só na memória');
  ok(await book(await account('10.2.0.2')));
  server.db((d) => d.prepare("UPDATE bookings SET status = 'completed', start = start - 1000000000, end = end - 1000000000 WHERE client_id = (SELECT id FROM users WHERE email = ?)").run(list[0].email)); ok(await book(list[0]));
  assert.ok(!JSON.stringify(server.db((d) => d.prepare('SELECT * FROM booking_origins').all())).includes(ip), 'o endereço não é guardado');
});

test('bloquear: cancela os futuros, impede novos, vale para o mesmo número em outra conta, e dá para liberar', async () => {
  const a = await account('10.3.0.1'); ok(await book(a, { phone: '11955550001' })); ok(await book(a)); const id = clientOf(a);
  assert.equal(ok(await owner.post(`${S}clients/${id}/block`, { blocked: true, cancelUpcoming: true })).cancelled, 2);
  assert.equal((await book(a)).data.code, 'booking_blocked'); assert.equal(ok(await owner.get(`${S}clients/${id}`)).bookingBlocked, true);
  const b = await account('10.3.0.2'); assert.equal((await book(b, { phone: '(11) 95555-0001' })).data.code, 'booking_blocked');
  ok(await owner.post(`${S}clients/${id}/block`, { blocked: false })); ok(await book(a));
});

test('o colaborador cancela: sai do Google dos dois lados, o cliente vê o motivo, e o colaborador também remarca o que é dele', async () => {
  const rafa = server.browser(); assert.match((await googleLogin(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' })).location, /google=ok/); await linkCalendar(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' });
  // Conta com senha liga a agenda que quiser; isto não vira login nem confirma o e-mail
  const a = await account('10.4.0.1'); assert.match((await linkCalendar(google, a, { email: 'outra.conta@exemplo.com' })).location, /google=agenda_ok/);
  assert.equal(server.db((d) => d.prepare('SELECT google_sub FROM users WHERE email = ?').get(a.email).google_sub), null);
  const b = ok(await book(a)); const of = (who) => google.events(who).filter((e) => e.extendedProperties?.private?.bookingId === b.id), both = (k) => until(() => of('rafa@exemplo.com').length === k && of('outra.conta@exemplo.com').length === k, { what: `${k} evento(s) em cada agenda` });
  await both(1); assert.deepEqual(of('outra.conta@exemplo.com')[0].reminders.overrides.map((x) => x.minutes), [1440, 120]);
  const later = (await times(a)).at(-1); ok(await rafa.post(`${S}bookings/${b.id}/reschedule`, { start: later })); await until(() => Date.parse(of('outra.conta@exemplo.com')[0]?.start.dateTime) === later, { what: 'remarcado no Google' });
  ok(await rafa.post(`${S}bookings/${b.id}/cancel`, { reason: 'Fiquei doente' })); await both(0);
  const mine = ok(await a.get('/api/bookings')).bookings[0]; assert.deepEqual([mine.status, mine.byTeam, mine.reason], ['cancelled', true, 'Fiquei doente']);
  const c = ok(await book(a)); ok(await a.del(`/api/bookings/${c.id}`)); assert.equal(ok(await a.get('/api/bookings')).bookings.find((x) => x.id === c.id).byTeam, undefined, 'cancelado por ele mesmo não vira aviso');
});

test('agenda do celular: .ics com horário certo e dois avisos, só para o dono do horário', async () => {
  const a = await account('10.5.0.1'), b = ok(await book(a)), r = await a.get(`/api/bookings/${b.id}/agenda.ics`), t = r.buffer.toString();
  assert.match(r.headers['content-type'], /text\/calendar/); assert.ok(t.includes(`DTSTART:${new Date(b.start).toISOString().replace(/[-:]|\.\d{3}/g, '')}`)); assert.deepEqual([...t.matchAll(/TRIGGER:(\S+)/g)].map((m) => m[1]), ['-P1D', '-PT2H']);
  assert.ok(t.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)); assert.equal((await (await account('10.5.0.2')).get(`/api/bookings/${b.id}/agenda.ics`)).status, 404); assert.equal((await server.browser().get(`/api/bookings/${b.id}/agenda.ics`)).status, 401);
});

test('senha esquecida: a equipe gera o link, vale uma vez, derruba as sessões antigas', async () => {
  const a = await account('10.6.0.1'); ok(await book(a)); const x = ok(await owner.post(`${S}clients/${clientOf(a)}/reset`)), code = new URL(x.url).searchParams.get('senha'), b = server.browser();
  assert.equal((await b.post('/api/auth/reset', { code, password: 'curta' })).status, 400); ok(await b.post('/api/auth/reset', { code, password: 'senha nova 123' }));
  assert.equal((await b.post('/api/auth/reset', { code, password: 'outra senha 1' })).data.code, 'reset_invalid'); assert.equal((await a.get('/api/bookings')).status, 401);
  assert.equal((await server.browser().post('/api/auth/login', { email: a.email, password: 'senha 12345' })).status, 400); ok(await server.browser().post('/api/auth/login', { email: a.email, password: 'senha nova 123' }));
});

test('sem conta: nome e WhatsApp ou e-mail bastam; não vê nada de quem já usava o contato; o teto vale por contato; a equipe abre em outro aparelho', async () => {
  const guest = async (contact, name = 'Visita') => { const b = server.browser(); return [b, await b.post('/api/auth/guest', { name, contact })]; };
  for (const bad of ['', '123', 'a@', '119999']) assert.equal((await guest(bad))[1].status, 400, bad);
  const [a, r] = await guest('(11) 95555-8888', 'Lia'); assert.deepEqual([ok(r).me.guest, r.data.me.phone, r.data.me.email], [true, '(11) 95555-8888', null]);
  const first = ok(await book(a)); assert.equal(server.db((d) => d.prepare('SELECT client_phone AS p FROM bookings WHERE id = ?').get(first.id).p), '(11) 95555-8888');
  const h = ok(await hold(a)); assert.equal((await a.post('/api/bookings', { holdId: h.holdId, phone: '' })).status, 400, 'sem contato não confirma'); ok(await a.post('/api/bookings', { holdId: h.holdId }));
  const [b] = await guest('11955558888', 'Lia'); assert.deepEqual(ok(await b.get('/api/bookings')).bookings, [], 'o contato digitado não abre o que é de outra pessoa');
  ok(await book(b)); assert.equal((await book(b)).data.code, 'too_many_contact', 'trocar de aparelho não zera o teto');
  const [m, mr] = await guest('Lia@Exemplo.com'); assert.equal(ok(mr).me.email, 'lia@exemplo.com'); const mb = ok(await book(m)); assert.equal(server.db((d) => d.prepare('SELECT client_email AS e FROM bookings WHERE id = ?').get(mb.id).e), 'lia@exemplo.com');
  const id = server.db((d) => d.prepare('SELECT customer_id AS c FROM bookings WHERE id = ?').get(first.id).c); assert.equal(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM clients WHERE phone_e164 = '+5511955558888'").get().n), 1, 'um cadastro só para a equipe');
  assert.equal(ok(await owner.get(`${S}clients/${id}`)).account, 'visitante'); const x = ok(await owner.post(`${S}clients/${id}/reset`)), code = new URL(x.url).searchParams.get('entrar'), c = server.browser();
  ok(await c.post('/api/auth/reset', { code })); assert.ok(ok(await c.get('/api/bookings')).bookings.length >= 1); assert.equal((await server.browser().post('/api/auth/reset', { code })).status, 400);
  assert.equal(ok(await b.get('/api/bookings')).bookings.length, 1, 'juntar os cadastros não tira o horário do aparelho');
});

test('exigir WhatsApp: vale com e sem Google, não prende quem quer remarcar, e a equipe segue livre', async () => {
  const before = await account('10.8.0.1'), old = ok(await book(before)); ok(await owner.put(`${S}settings`, { requirePhone: true })); assert.equal(ok(await server.browser().get('/api/catalog')).settings.requirePhone, true);
  const g = server.browser(); for (const contact of ['x@exemplo.com', '']) assert.ok((await g.post('/api/auth/guest', { name: 'Nina', contact })).data.fields.contact); ok(await g.post('/api/auth/guest', { name: 'Nina', contact: '11955556666' })); ok(await book(g));
  const a = server.browser(); await googleLogin(google, a, { email: 'com.google@exemplo.com' }); const h = ok(await hold(a)); for (const body of [{}, { phone: '' }, { phone: null }]) { const r = await a.post('/api/bookings', { holdId: h.holdId, ...body }); assert.equal(r.status, 400); assert.ok(r.data.fields.phone); }
  ok(await a.post('/api/bookings', { holdId: h.holdId, phone: '11955556667' })); ok(await book(a), 'da segunda vez, vale o número já informado');
  const move = ok(await hold(before, { rescheduleOf: old.id })); ok(await before.post('/api/bookings', { holdId: move.holdId })); ok(await owner.post(`${S}bookings`, { proId: pro, serviceId: svc, start: (await times(before))[0], name: 'Balcão Sem Número' }));
  assert.equal((await owner.put(`${S}settings`, { requirePhone: 'sim' })).status, 400); ok(await owner.put(`${S}settings`, { requirePhone: false })); ok(await server.browser().post('/api/auth/guest', { name: 'Nina', contact: 'x@exemplo.com' }));
});

test('excluir a conta: dados somem, futuros são cancelados, o financeiro não muda, e a recusa de contato continua valendo', async () => {
  const a = await account('10.7.0.1'), past = ok(await book(a, { phone: '11955557777', notes: 'segredo' })), next = ok(await book(a)), id = clientOf(a);
  server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(Date.now() - 3600_000, Date.now() - 1800_000, past.id)); ok(await owner.patch(`${S}bookings/${past.id}`, { status: 'completed' }));
  ok(await a.put('/api/me/consent', { consent: 'denied' })); const money = ok(await owner.get(`${S}finance`)).realized;
  ok(await a.del('/api/me')); assert.equal((await a.get('/api/bookings')).status, 401);
  const left = server.db((d) => ({ rows: d.prepare('SELECT status, client_name, client_phone, client_email, notes, client_id, customer_id FROM bookings WHERE id IN (?,?) ORDER BY start').all(past.id, next.id).map((x) => ({ ...x })), c: d.prepare('SELECT COUNT(*) AS n FROM clients WHERE id = ?').get(id).n, u: d.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(a.email).n }));
  const none = { client_name: 'Cliente excluído', client_phone: null, client_email: null, notes: '', client_id: null, customer_id: null }; assert.deepEqual(left, { rows: [{ status: 'completed', ...none }, { status: 'cancelled', ...none }], c: 0, u: 0 });
  assert.equal(ok(await owner.get(`${S}finance`)).realized, money); ok(await owner.get(`${S}dashboard`)); ok(await owner.get(`${S}agenda?from=${new Date().toISOString().slice(0, 10)}&days=7`));
  const again = ok(await owner.post(`${S}clients`, { name: 'De volta', phone: '11955557777' })); assert.equal(ok(await owner.get(`${S}clients/${again.id}`)).doNotContact, true);
  const b = await account('10.7.0.2'); ok(await book(b)); ok(await owner.post(`${S}clients/${clientOf(b)}/erase`)); assert.equal((await b.get('/api/bookings')).status, 401);
});

test('balcão: cliente novo sem número; e a comparação do mês usa o mesmo trecho do anterior', async () => {
  assert.equal(ok(await owner.post(`${S}bookings`, { proId: pro, serviceId: svc, start: (await times(owner))[0], name: 'Seu Zé' })).clientPhone || '', '');
  const t = new Date(), prev = new Date(t.getFullYear(), t.getMonth() - 1, 1), put = (at) => server.db((d) => { const c = Object.keys(d.prepare('SELECT * FROM bookings LIMIT 1').get()).filter((k) => !['id', 'hold_id', 'start', 'end', 'status', 'price'].includes(k)); d.prepare(`INSERT INTO bookings (id, start, end, status, price, ${c}) SELECT 'x' || ?, ?, ?, 'completed', 100, ${c} FROM bookings LIMIT 1`).run(at, at, at + 900_000); });
  const was = ok(await owner.get(`${S}finance?period=month`)); put(+prev); put(+new Date(t.getFullYear(), t.getMonth(), 1) - 60_000 * 60); // começo e fim do mês passado
  const f = ok(await owner.get(`${S}finance?period=month`)); assert.deepEqual([f.previous - was.previous, f.previousToDate - was.previousToDate], [200, Date.now() - +new Date(t.getFullYear(), t.getMonth(), 1) > +new Date(t.getFullYear(), t.getMonth(), 1) - 3600_000 - +prev ? 200 : 100]);
  assert.ok(DAY);
});
