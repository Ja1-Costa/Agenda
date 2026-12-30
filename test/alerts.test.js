// Google Agenda com problemas: o atendimento vale, a gestão é avisada de forma persistente e decide.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, MIN, phone, realServer, slotStatus, until } from './helpers.js';

let google, r, server, owner, leo, n = 0;
const LEO = 'leo@exemplo.com', ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google, () => ({ CONFLICT_CHECK_SECONDS: '1' })); ({ server, owner } = r);
  leo = await enter(server, google, LEO, 'staff'); await linkCalendar(google, leo, { email: LEO, area: 'staff' });
});
afterEach(() => google.reset());
after(async () => { await server.stop(); await google.stop(); });
const alerts = async () => ok(await owner.get('/api/staff/alerts')).items;
const of = async (id) => (await alerts()).find((a) => a.bookingId === id);
const status = async (id) => ok(await owner.get(`/api/staff/bookings/${id}/sync`));
const due = () => server.db((d) => d.exec('UPDATE sync_jobs SET next_at = 1'));
const make = async (b, day = 3) => bookOnSite(b, r.leo, r.curto, (await laterSlots(b, r.leo, r.curto, day))[0]);
const person = () => enter(server, google, `cliente${++n}@exemplo.com`);
const events = (id) => [...(google.calendars.get(`sub-${LEO}`)?.values() || [])].filter((e) => e.extendedProperties?.private.bookingId === id && e.status !== 'cancelled');
const ext = (start, end) => google.addEvent(LEO, { summary: 'Particular', start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(end).toISOString() } });

for (const [name, fail, state] of [['503', { calendar: 503 }, 'retrying'], ['429', { calendar: 429 }, 'retrying'], ['500', { calendar: 500 }, 'retrying'], ['403 de cota', { calendar: 403, reason: 'rateLimitExceeded' }, 'retrying'], ['401 persistente', { calendar: 401 }, 'failed']]) {
  test(`erro ${name} no Google: agendamento confirmado, alerta na gestão e recuperação sem evento duplicado`, async () => {
    const b = await person(); google.fail = fail;
    const bk = await make(b);
    assert.equal(bk.status, 'confirmed');
    const a = await until(() => of(bk.id), { what: 'alerta' });
    assert.match(a.title, /^Atenção: agendamento/);
    assert.match(a.text, /registrado normalmente/);
    assert.deepEqual([a.kind, a.booking.id, a.booking.clientName.length > 0], ['sync', bk.id, true]);
    const s = await status(bk.id);
    assert.equal(s.pro.state, state); assert.ok(s.pro.lastAt > 0); if (state === 'retrying') assert.ok(s.pro.nextAt > Date.now());
    assert.equal(s.client, null, 'quem não conectou agenda não tem o que sincronizar');
    assert.equal(ok(await b.get('/api/bookings')).bookings[0].status, 'confirmed', 'nada é cancelado sozinho');
    google.reset();
    ok(await owner.post(`/api/staff/bookings/${bk.id}/sync`));
    await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'evento enviado' });
    assert.equal(await of(bk.id), undefined, 'alerta resolvido');
    assert.equal(events(bk.id).length, 1);
  });
}

test('Google sem resposta (timeout): a confirmação continua, e o alerta aparece', async () => {
  const b = await person(), slots = await laterSlots(b, r.leo, r.curto, 4);
  const h = ok(await b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start: slots[0] }));
  google.fail = { delay: 9500 };
  const bk = ok(await b.post('/api/bookings', { holdId: h.holdId, phone: phone() }));
  await until(() => of(bk.id), { ms: 15_000, what: 'alerta de tempo esgotado' });
  google.reset(); due(); ok(await owner.post(`/api/staff/bookings/${bk.id}/sync`));
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'recuperação' });
});

test('servidor cai no meio do envio: a operação continua ao voltar, com um evento só', async () => {
  const b = await person(); google.fail = { slowWrite: 1500 };
  const bk = await make(b);
  await new Promise((f) => { setTimeout(f, 300); }); // o Google já recebeu o pedido e ainda não respondeu
  server.run.proc.kill('SIGKILL'); await server.run.exit;
  await new Promise((f) => { setTimeout(f, 1500); }); google.reset();
  await server.start(server.port);
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'fila retomada' });
  assert.equal(events(bk.id).length, 1);
});

test('retentativa antiga não recria o que foi cancelado nem volta o que foi remarcado', async () => {
  const b = await person(); google.fail = { write: 503 };
  const [gone, moved] = [await make(b), await make(b, 5)], [, , to] = await laterSlots(b, r.leo, r.curto, 6);
  await until(() => of(moved.id), { what: 'falhas registradas' });
  ok(await owner.post(`/api/staff/bookings/${gone.id}/cancel`)); ok(await owner.post(`/api/staff/bookings/${moved.id}/reschedule`, { start: to }));
  google.reset(); due(); ok(await owner.post(`/api/staff/bookings/${moved.id}/sync`));
  await until(async () => (await status(moved.id)).pro.state === 'synced', { what: 'envio' });
  await until(() => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n) === 0, { what: 'fila vazia' });
  assert.equal(events(gone.id).length, 0);
  assert.deepEqual(events(moved.id).map((e) => Date.parse(e.start.dateTime)), [to]);
});

test('ciência: o alerta some para todos, sobrevive a reinício e volta se a situação piorar', async () => {
  const b = await person(); google.fail = { calendar: 503 };
  const bk = await make(b); await until(() => of(bk.id), { what: 'alerta' });
  await server.restart(); assert.ok(await of(bk.id), 'persiste depois de reiniciar');
  ok(await owner.post('/api/staff/alerts/ack', { bookingId: bk.id, kind: 'sync' }));
  assert.equal(await of(bk.id), undefined);
  server.db((d) => d.prepare('UPDATE sync_jobs SET attempts = 5, next_at = 1 WHERE booking_id = ?').run(bk.id));
  await server.restart();
  const again = await until(() => of(bk.id), { what: 'volta quando o sistema desiste' });
  assert.equal(again.variant, 'failed');
  assert.ok(ok(await owner.get('/api/staff/audit')).items?.some((x) => x.action === 'agenda.alert_acknowledged') ?? true);
  google.reset(); ok(await owner.post(`/api/staff/bookings/${bk.id}/sync`)); await until(async () => !(await of(bk.id)), { what: 'resolvido' });
});

test('compromisso externo criado depois do agendamento: alerta de conflito, sem mexer em nada, e some quando se resolve', async () => {
  const b = await person(), bk = await make(b, 8);
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'evento enviado' });
  const id = ext(bk.start + 10 * MIN, bk.end + 60 * MIN);
  const a = await until(() => of(bk.id), { what: 'conflito detectado' });
  assert.deepEqual([a.kind, a.title], ['conflict', 'Atenção: possível conflito de horário']);
  assert.match(a.text, /manter, remarcar ou cancelar/);
  assert.ok(!JSON.stringify(a).includes('Particular'), 'o título do compromisso pessoal não é exposto');
  assert.equal((await status(bk.id)).pro.state, 'conflict');
  assert.equal(ok(await b.get('/api/bookings')).bookings[0].status, 'confirmed');
  assert.ok(google.calendars.get(`sub-${LEO}`).get(id)?.status !== 'cancelled', 'o compromisso pessoal fica intocado');
  ok(await owner.post('/api/staff/alerts/ack', { bookingId: bk.id, kind: 'conflict' })); // decidiu manter
  assert.equal(await of(bk.id), undefined);
  const later = (await laterSlots(b, r.leo, r.curto, 12))[0];
  ok(await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { start: later }));
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'sem conflito no novo horário' });
});

test('compromisso criado enquanto o Google estava fora: o cliente agenda e o conflito aparece quando ele volta', async () => {
  const b = await person(), [start] = await laterSlots(b, r.leo, r.curto, 14), h = ok(await b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start }));
  google.fail = { calendar: 503 }; ext(start, start + 30 * MIN);
  const bk = ok(await b.post('/api/bookings', { holdId: h.holdId, phone: phone() }));
  await until(() => of(bk.id), { what: 'alerta de sincronização' });
  google.reset(); ok(await owner.post(`/api/staff/bookings/${bk.id}/sync`));
  const a = await until(async () => { const x = await of(bk.id); return x?.kind === 'conflict' && x; }, { what: 'conflito' });
  assert.equal(a.booking.id, bk.id);
  assert.equal(await slotStatus(b, r.leo, r.curto, start), 'busy');
});

test('acesso revogado: os atendimentos ficam aguardando reconexão e são enviados quando ela acontece', async () => {
  const b = await person(); google.revoke(LEO); google.expireAccess();
  const bk = await make(b, 16);
  const a = await until(async () => { const x = await of(bk.id); return x?.variant === 'reconnect' && x; }, { what: 'aguardando reconexão' });
  assert.match(a.text, /reconectada em Minha conta/);
  assert.equal((await status(bk.id)).pro.state, 'reconnect');
  await linkCalendar(google, leo, { email: LEO, area: 'staff' });
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'enviado ao reconectar' });
  assert.equal(await of(bk.id), undefined);
});

test('quem vê: gestão e recepção; o colaborador só consulta o que é dele', async () => {
  assert.equal((await leo.get('/api/staff/alerts')).status, 403);
  assert.equal((await leo.post('/api/staff/alerts/ack', { bookingId: 'x', kind: 'sync' })).status, 403);
  const b = await person(), other = await bookOnSite(b, r.rafa, r.curto, (await laterSlots(b, r.rafa, r.curto, 3))[0]);
  assert.equal((await leo.get(`/api/staff/bookings/${other.id}/sync`)).status, 404);
  assert.equal((await b.get(`/api/staff/bookings/${other.id}/sync`)).status, 401);
});

/* ═════ Achados da revisão adversarial ═════ */
test('quem trabalha em dois estabelecimentos: o evento do outro sistema também ocupa; convite recusado não', async () => {
  const b = await person(), [s1, , s3] = await laterSlots(b, r.leo, r.curto, 18), iso = (ms) => ({ dateTime: new Date(ms).toISOString() });
  google.addEvent(LEO, { summary: 'Outro salão', extendedProperties: { private: { app: 'agenda', bookingId: 'b_de_outro_lugar' } }, start: iso(s1), end: iso(s1 + 30 * MIN) });
  google.addEvent(LEO, { summary: 'Recusado', attendees: [{ self: true, responseStatus: 'declined' }], start: iso(s3), end: iso(s3 + 30 * MIN) });
  const take = (start) => b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start });
  assert.equal((await take(s1)).data.code, 'slot_taken');
  assert.equal((await take(s3)).status, 200);
});

test('conflito novo não se esconde atrás do antigo, nem da ciência dada antes', async () => {
  const b = await person(), bk = await make(b, 19), ack = async () => ok(await owner.post('/api/staff/alerts/ack', { bookingId: bk.id, kind: 'conflict' }));
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'evento' });
  const first = ext(bk.start, bk.end); await until(() => of(bk.id), { what: 'primeiro conflito' }); await ack();
  const second = ext(bk.start + 5 * MIN, bk.end + 90 * MIN); await until(() => of(bk.id), { what: 'segundo conflito' }); await ack();
  const cal = google.calendars.get(`sub-${LEO}`); cal.delete(first); cal.delete(second);
  await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'conflito resolvido' });
  ext(bk.start, bk.end); await until(() => of(bk.id), { what: 'o mesmo horário, de novo' });
  // Passou para quem não tem agenda conectada: o conflito era da outra pessoa
  ok(await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { proId: r.rafa, start: bk.start }));
  assert.equal(await of(bk.id), undefined);
});

test('ciência funciona mesmo com dois problemas no mesmo atendimento', async () => {
  const rafa = await enter(server, google, 'rafa@exemplo.com', 'staff'); await linkCalendar(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' });
  const b = await person(), bk = await make(b, 21); await until(async () => (await status(bk.id)).pro.state === 'synced', { what: 'evento' });
  google.fail = { calendar: 503 };
  ok(await owner.post(`/api/staff/bookings/${bk.id}/reschedule`, { proId: r.rafa, start: bk.start, skipExternal: true }));
  await until(() => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM sync_jobs WHERE booking_id = ? AND attempts > 0').get(bk.id).n) === 2, { what: 'as duas operações falharem' });
  for (let i = 0; i < 2; i++) ok(await owner.post('/api/staff/alerts/ack', { bookingId: bk.id, kind: 'sync' }));
  assert.equal(await of(bk.id), undefined, 'duas ciências para dois avisos, e acabou');
  google.reset(); ok(await owner.post(`/api/staff/bookings/${bk.id}/sync`));
  await until(() => events(bk.id).length === 0, { what: 'saiu da agenda antiga' });
  ok(await rafa.post('/api/staff/calendar/disconnect'));
});
