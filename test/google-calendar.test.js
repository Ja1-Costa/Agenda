// Google Agenda: opcional, separado do login, e o agendamento nunca depende dele.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CALENDAR, startFakeGoogle } from './fake-google.js';
import { bookOnSite, DAY, day, dayKey, enter, googleLogin, laterSlots, linkCalendar, MIN, OWNER_EMAIL, phone, realServer, slotStatus, until } from './helpers.js';

let google, r, server, owner, rafa, leo;
const RAFA = 'rafa@exemplo.com', LEO = 'leo@exemplo.com';
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r);
  rafa = await enter(server, google, RAFA, 'staff'); leo = await enter(server, google, LEO, 'staff');
});
afterEach(() => google.reset());
after(async () => { await server.stop(); await google.stop(); });

const outcome = (resp) => new URL(resp.location).searchParams.get('google');
const jobs = (where = '1=1') => server.db((d) => d.prepare(`SELECT * FROM sync_jobs WHERE ${where}`).all());
const calendarOf = async (b) => (await b.get('/api/catalog')).data.me.calendar;
const eventFor = (email, id) => google.events(email).filter((e) => e.extendedProperties?.private.bookingId === id);
const settled = () => until(() => jobs("status = 'pending'").length === 0, { what: 'fila de sincronização vazia' });
/** Adianta o relógio das novas tentativas e faz a fila andar (reiniciar processa a fila na subida). */
const retryNow = async () => { server.db((d) => d.exec('UPDATE sync_jobs SET next_at = 1')); await server.restart(); };
let dayAt = 2;
const slot = async (b, pro = r.rafa) => { const [s] = await laterSlots(b, pro, r.curto, dayAt); dayAt = dayAt >= 24 ? 2 : dayAt + 1; return s; };

test('quem recusa a agenda continua logado e agendando; a tela sabe o que aconteceu', async () => {
  const b = await enter(server, google, 'semagenda@exemplo.com');
  assert.deepEqual(await calendarOf(b), { available: true, status: 'none', error: null });
  assert.equal(outcome(await linkCalendar(google, b, { email: 'semagenda@exemplo.com', calendar: false, next: '#/perfil' })), 'agenda_negada');
  assert.equal(outcome(await linkCalendar(google, b, { email: 'semagenda@exemplo.com', cancel: true })), 'cancelado');
  assert.equal(outcome(await linkCalendar(google, b, { email: 'outra@exemplo.com' })), 'outra_conta', 'não mistura contas');
  assert.equal((await calendarOf(b)).status, 'none');
  assert.equal(server.db((d) => d.prepare("SELECT refresh_token AS t FROM users WHERE email = 'semagenda@exemplo.com'").get().t), null);
  const bk = await bookOnSite(b, r.rafa, r.curto, await slot(b));
  assert.equal(bk.status, 'confirmed');
  assert.equal(jobs(`booking_id = '${bk.id}'`).length, 0);
});

test('conectar pede só o acesso a eventos e aproveita os agendamentos que já existiam', async () => {
  const b = await enter(server, google, 'cliente@exemplo.com');
  const bk = await bookOnSite(b, r.rafa, r.curto, await slot(b));
  const { url } = (await b.post('/api/me/calendar/connect', { next: '#/perfil' })).data, q = new URL(url).searchParams;
  assert.deepEqual([q.get('scope'), q.get('access_type'), q.get('prompt'), q.get('login_hint')], [`openid email ${CALENDAR}`, 'offline', 'consent', 'cliente@exemplo.com']);
  assert.equal((await b.get(google.approve(url, { email: 'cliente@exemplo.com' }).path)).location, `${server.base}/?google=agenda_ok#/perfil`);
  assert.equal((await calendarOf(b)).status, 'linked');
  await settled();
  const [ev] = eventFor('cliente@exemplo.com', bk.id);
  assert.deepEqual([Date.parse(ev.start.dateTime), Date.parse(ev.end.dateTime), ev.summary], [bk.start, bk.end, 'Curto · Meu estabelecimento']);
  assert.ok(!ev.description.includes('WhatsApp'));
  assert.equal((await b.get('/api/bookings')).data.bookings.find((x) => x.id === bk.id).inGoogle, true);
  assert.equal((await googleLogin(google, b, { email: 'cliente@exemplo.com' })).status, 302);
  assert.equal((await calendarOf(b)).status, 'linked', 'entrar de novo não desconecta a agenda');
});

test('agendar, remarcar e cancelar refletem na agenda do cliente e do colaborador, sempre com um evento só', async () => {
  assert.equal((await linkCalendar(google, rafa, { email: RAFA, area: 'staff', next: '#/perfil' })).location, `${server.base}/admin/?google=agenda_ok#/perfil`);
  await settled();
  const b = await enter(server, google, 'cliente@exemplo.com');
  const bk = await bookOnSite(b, r.rafa, r.curto, await slot(b), { name: 'Cliente Sincronizado' });
  await settled();
  const [mine] = eventFor(RAFA, bk.id);
  assert.equal(mine.summary, 'Curto · Cliente Sincronizado');
  assert.ok(mine.description.includes(bk.clientPhone));
  assert.equal(eventFor('cliente@exemplo.com', bk.id).length, 1);
  const start = await slot(b);
  assert.equal((await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { start })).status, 200);
  await settled();
  for (const who of [RAFA, 'cliente@exemplo.com']) assert.deepEqual(eventFor(who, bk.id).map((e) => Date.parse(e.start.dateTime)), [start], who);
  assert.equal((await b.del(`/api/bookings/${bk.id}`)).status, 200);
  await settled();
  for (const who of [RAFA, 'cliente@exemplo.com']) assert.equal(eventFor(who, bk.id).length, 0, who);
});

test('trocar de colaborador leva o evento para a agenda do novo e tira da antiga', async () => {
  assert.equal(outcome(await linkCalendar(google, leo, { email: LEO, area: 'staff' })), 'agenda_ok');
  const start = await slot(owner), name = 'Troca de Profissional';
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name, phone: phone() })).data;
  await settled();
  await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { proId: r.leo, start });
  await settled();
  assert.deepEqual([eventFor(RAFA, bk.id).length, eventFor(LEO, bk.id).length], [0, 1]);
});

test('trocar de colaborador com o Google fora do ar não deixa evento na agenda de quem não vai atender', async () => {
  google.fail = { write: 503 };
  const start = await slot(owner);
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name: 'Troca Offline', phone: phone() })).data;
  await until(() => jobs(`booking_id = '${bk.id}' AND attempts = 1`).length === 1, { what: 'primeira tentativa' });
  assert.equal((await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { proId: r.leo, start })).status, 200);
  google.reset();
  await retryNow();
  await settled();
  assert.deepEqual([eventFor(RAFA, bk.id).length, eventFor(LEO, bk.id).length], [0, 1]);
});

test('Google fora do ar: o agendamento vale na hora e o evento chega depois, sem duplicar', async () => {
  google.fail = { write: 503 };
  const b = await enter(server, google, 'cliente@exemplo.com');
  const bk = await bookOnSite(b, r.rafa, r.curto, await slot(b));
  assert.equal(bk.status, 'confirmed');
  const mine = () => jobs(`booking_id = '${bk.id}'`);
  await until(() => mine().length === 2 && mine().every((j) => j.attempts === 1), { what: 'primeira tentativa' });
  assert.ok(mine().every((j) => j.status === 'pending' && j.next_at > Date.now() + 20_000 && /503/.test(j.last_error)), 'espera antes de insistir');
  await retryNow();
  await until(() => mine().every((j) => j.attempts === 2), { what: 'segunda tentativa' });
  assert.ok(mine().every((j) => j.next_at > Date.now() + 100_000), 'espera cada vez mais');
  google.reset();
  await retryNow();
  await settled();
  assert.deepEqual([eventFor(RAFA, bk.id).length, eventFor('cliente@exemplo.com', bk.id).length], [1, 1]);
});

test('resposta perdida depois de gravar: a nova tentativa não cria um segundo evento', async () => {
  google.fail = { lose: true };
  const start = await slot(owner);
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name: 'Resposta Perdida', phone: phone() })).data;
  await until(() => jobs(`booking_id = '${bk.id}' AND attempts >= 1`).length, { what: 'falha registrada' });
  google.reset();
  await retryNow();
  await settled();
  const all = [...google.calendars.get(`sub-${RAFA}`).values()].filter((e) => e.extendedProperties?.private.bookingId === bk.id);
  assert.equal(all.length, 1);
});

test('desiste depois de várias tentativas e avisa a gestão', async () => {
  google.fail = { write: 500 };
  const start = await slot(owner), before = (await owner.get('/api/staff/dashboard')).data.syncProblems;
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name: 'Desistência', phone: phone() })).data;
  await until(() => jobs(`booking_id = '${bk.id}' AND attempts = 1`).length, { what: 'primeira tentativa' });
  server.db((d) => d.prepare('UPDATE sync_jobs SET attempts = 5 WHERE booking_id = ?').run(bk.id));
  await retryNow();
  await until(() => jobs(`booking_id = '${bk.id}' AND status = 'failed'`).length, { what: 'desistência' });
  assert.equal((await owner.get('/api/staff/dashboard')).data.syncProblems, before + 1);
  assert.equal((await owner.get(`/api/staff/agenda?date=${dayKey(start)}`)).data.bookings.find((x) => x.id === bk.id).status, 'confirmed');
  google.reset();
  assert.equal(outcome(await linkCalendar(google, rafa, { email: RAFA, area: 'staff' })), 'agenda_ok');
  await settled();
  assert.equal(eventFor(RAFA, bk.id).length, 1, 'reconectar envia o que tinha ficado para trás');
});

test('token de acesso vencido é renovado sozinho', async () => {
  const before = google.count('POST', /^\/token$/), start = await slot(owner);
  google.expireAccess();
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name: 'Renovação', phone: phone() })).data;
  await settled();
  assert.equal(eventFor(RAFA, bk.id).length, 1);
  assert.ok(google.count('POST', /^\/token$/) > before);
});

test('acesso revogado no Google: avisa, segue agendando e, ao reconectar, a agenda fica igual à do sistema', async () => {
  const make = async (name) => (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start: await slot(owner), name, phone: phone() })).data;
  const moved = await make('Remarcado'), cancelled = await make('Cancelado');
  await settled();
  const free = await slot(owner);
  google.revoke(RAFA);
  const blind = await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start: free, name: 'Descobriu', phone: phone() });
  assert.equal(blind.data.code, 'external_unknown', 'quem descobre a queda é avisado, em vez de marcar às cegas');
  const during = await make('Durante a Queda');
  assert.equal(during.status, 'confirmed');
  const status = async () => (await rafa.get('/api/staff/me')).data.calendar;
  await until(async () => (await status()).status === 'error', { what: 'agenda marcada com problema' });
  assert.match((await status()).error, /[Rr]econecte/);
  const start = await slot(owner);
  assert.equal((await owner.post(`/api/staff/bookings/${moved.id}/reschedule`, { start })).status, 200);
  assert.equal((await owner.post(`/api/staff/bookings/${cancelled.id}/cancel`)).status, 200);
  assert.equal((await rafa.get('/api/staff/my/day')).status, 200, 'a pessoa continua logada');

  assert.equal(outcome(await linkCalendar(google, rafa, { email: RAFA, area: 'staff' })), 'agenda_ok');
  await settled();
  assert.deepEqual(await status(), { available: true, status: 'linked', error: null });
  assert.equal(eventFor(RAFA, during.id).length, 1);
  assert.deepEqual(eventFor(RAFA, moved.id).map((e) => Date.parse(e.start.dateTime)), [start], 'o horário novo');
  assert.equal(eventFor(RAFA, cancelled.id).length, 0, 'o cancelado sai da agenda');
});

test('API da agenda desligada no projeto Google: mensagem que ajuda a resolver', async () => {
  const b = await enter(server, google, 'cliente@exemplo.com');
  google.fail = { calendar: 403, reason: 'accessNotConfigured' };
  const look = async () => (await b.get(`/api/availability?pro=${r.leo}&service=${r.curto}`)).data.unverified;
  assert.deepEqual([await look(), await look()], [true, false], 'a primeira consulta avisa; depois a agenda fica marcada com problema e deixa de valer');
  await bookOnSite(b, r.leo, r.curto, await slot(b, r.leo));
  await until(async () => (await calendarOf(b)).status === 'error', { what: 'aviso' });
  assert.match((await calendarOf(b)).error, /Calendar API não está ativada/);
  google.reset();
  await linkCalendar(google, b, { email: 'cliente@exemplo.com' }); await linkCalendar(google, leo, { email: LEO, area: 'staff' });
  await settled();
});

test('compromisso pessoal do colaborador bloqueia o horário; "disponível" e cancelado não', async () => {
  const b = await enter(server, google, 'olheiro@exemplo.com'), base = +day(26) + 10 * 3600_000;
  const iso = (ms) => ({ dateTime: new Date(ms).toISOString() });
  const ids = [
    google.addEvent(LEO, { summary: 'Dentista sigiloso', start: iso(base), end: iso(base + 60 * MIN) }),
    google.addEvent(LEO, { summary: 'Lembrete', transparency: 'transparent', start: iso(base + 2 * 60 * MIN), end: iso(base + 3 * 60 * MIN) }),
    google.addEvent(LEO, { status: 'cancelled', start: iso(base + 4 * 60 * MIN), end: iso(base + 5 * 60 * MIN) }),
    google.addEvent(LEO, { summary: 'Viagem', start: { date: dayKey(day(27)) }, end: { date: dayKey(day(28)) } }),
  ];
  const { data } = await b.get(`/api/availability?pro=${r.leo}&service=${r.curto}`);
  const at = (ms) => data.days.flatMap((d) => d.slots).find((s) => s.start === ms)?.status;
  assert.deepEqual([at(base), at(base + 30 * MIN), at(base + 60 * MIN), at(base + 120 * MIN), at(base + 240 * MIN)], ['busy', 'busy', 'free', 'free', 'free']);
  assert.ok(data.days.find((d) => d.date === dayKey(day(27))).slots.every((s) => s.status === 'busy'), 'dia inteiro');
  assert.ok(!JSON.stringify(data).includes('sigiloso'));
  // Compromisso criado agora há pouco: a reserva confere de novo, sem usar o que estava guardado
  google.addEvent(LEO, { summary: 'De última hora', start: iso(base + 6 * 60 * MIN), end: iso(base + 7 * 60 * MIN) });
  const late = await b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start: base + 6 * 60 * MIN });
  assert.deepEqual([late.status, late.data.code], [409, 'slot_taken']);
  const any = await b.post('/api/holds', { proId: 'any', serviceId: r.curto, start: base });
  assert.deepEqual([any.status, any.data.proId], [200, r.rafa], '"qualquer profissional" escolhe quem está livre de verdade');
  await b.del(`/api/holds/${any.data.holdId}`);
  assert.equal((await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.curto, start: base, name: 'Equipe', phone: phone() })).status, 409);
  assert.equal(ids.length, 4);
});

test('gravação lenta no Google não atrasa a confirmação; com o Google fora do ar, o que já se conhecia continua bloqueando', async () => {
  const b = await enter(server, google, 'olheiro@exemplo.com'), start = await slot(b, r.leo);
  const h = (await b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start })).data;
  google.fail = { slowWrite: 3000 };
  const t = performance.now();
  assert.equal((await b.post('/api/bookings', { holdId: h.holdId, phone: phone() })).status, 200);
  assert.ok(performance.now() - t < 1500, 'a confirmação não espera o envio do evento');
  const ext = +day(20) + 15 * 3600_000;
  google.addEvent(LEO, { summary: 'Já conhecido', start: { dateTime: new Date(ext).toISOString() }, end: { dateTime: new Date(ext + 60 * MIN).toISOString() } });
  await server.restart(); await laterSlots(b, r.leo, r.curto); // o Google responde e o compromisso passa a ser conhecido
  google.fail = { calendar: 500 };
  await server.restart(); // nada em memória
  assert.equal(await slotStatus(b, r.leo, r.curto, start), 'busy', 'a reserva local continua valendo');
  assert.equal(await slotStatus(b, r.leo, r.curto, ext), 'busy', 'o compromisso externo conhecido continua bloqueando, mesmo depois de reiniciar');
  assert.ok((await laterSlots(b, r.leo, r.curto)).length > 0, 'a agenda interna continua atendendo');
  google.reset();
  await retryNow();
  await settled();
});

test('tokens nunca ficam em texto puro: nem no banco, nem nos arquivos ao lado, nem nas respostas', async () => {
  assert.ok(google.issued.length > 5);
  const scan = () => { for (const f of readdirSync(server.dir)) { const text = readFileSync(join(server.dir, f), 'latin1'); for (const t of google.issued) assert.ok(!text.includes(t), `token em ${f}`); } };
  scan();
  const rows = server.db((d) => d.prepare('SELECT refresh_token, access_token FROM users WHERE refresh_token IS NOT NULL').all());
  assert.ok(rows.length >= 2 && rows.every((x) => x.refresh_token.startsWith('enc2:') && (!x.access_token || x.access_token.startsWith('enc2:'))));
  for (const path of ['/api/staff/me', '/api/staff/pros', '/api/staff/access', '/api/staff/audit']) { const text = JSON.stringify((await owner.get(path)).data); assert.ok(!/enc1:|1\/\/|ya29/.test(text), path); }
  assert.ok(existsSync(`${server.dbFile}.key`), 'em desenvolvimento a chave fica fora do banco');
  await server.halt();
  scan();
  await server.start(server.port);
});

test('desconectar: revoga no Google, apaga os tokens e para de enviar; a conta continua', async () => {
  const revoked = google.count('POST', /^\/revoke$/);
  assert.equal((await rafa.post('/api/staff/calendar/disconnect')).status, 200);
  assert.equal(google.count('POST', /^\/revoke$/), revoked + 1);
  assert.equal([...google.refresh.values()].filter((x) => x.user.email === RAFA).length, 0);
  const row = server.db((d) => d.prepare('SELECT refresh_token, access_token, calendar_status FROM users WHERE email = ?').get(RAFA));
  assert.deepEqual({ ...row }, { refresh_token: null, access_token: null, calendar_status: 'none' });
  const start = await slot(owner);
  const bk = (await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start, name: 'Depois', phone: phone() })).data;
  assert.equal(jobs(`booking_id = '${bk.id}'`).length, 0);
  assert.equal((await rafa.get('/api/staff/me')).data.calendar.status, 'none');
  assert.equal((await rafa.post('/api/staff/calendar/disconnect')).status, 200, 'desconectar duas vezes não é erro');
  assert.equal((await owner.get('/api/staff/pros')).data.pros.find((p) => p.id === r.leo).calendar, 'linked', 'a do colega não muda');
});

test('chave de cifragem trocada: pede para reconectar em vez de quebrar', async () => {
  const g = await startFakeGoogle();
  let key = 'a'.repeat(40);
  const x = await realServer(g, () => ({ TOKEN_ENCRYPTION_KEY: key }));
  try {
    const b = await enter(x.server, g, 'troca@exemplo.com');
    await linkCalendar(g, b, { email: 'troca@exemplo.com' });
    key = 'b'.repeat(40);
    await x.server.restart();
    const [start] = await laterSlots(b, x.rafa, x.curto);
    assert.equal((await bookOnSite(b, x.rafa, x.curto, start)).status, 'confirmed');
    await until(async () => (await calendarOf(b)).status === 'error', { what: 'aviso para reconectar' });
    assert.ok(DAY && OWNER_EMAIL);
  } finally { await x.server.stop(); await g.stop(); }
});
