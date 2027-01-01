// Diagnóstico: cada resposta tem um identificador, o que importa fica no log, e o log não guarda segredos nem conversas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, realServer, tryStart, until } from './helpers.js';

test('log: identificador por requisição, eventos operacionais e de segurança, e nada sensível', async () => {
  const google = await startFakeGoogle(), r = await realServer(google, () => ({ LOG_LEVEL: 'debug' })), { server, owner } = r;
  let out = ''; const all = () => out + server.run.out + server.run.err;
  try {
    const b = await enter(server, google, 'segredo.pessoal@exemplo.com'); await linkCalendar(google, b, { email: 'segredo.pessoal@exemplo.com' });
    const res = await b.get('/api/catalog');
    assert.match(res.headers['x-request-id'], /^[0-9a-f]{12}$/);
    google.fail = { calendar: 503 };
    await bookOnSite(b, r.rafa, r.curto, (await laterSlots(b, r.rafa, r.curto))[0], { phone: '11955554444', notes: 'Alergia grave' });
    const c = (await owner.post('/api/staff/clients', { name: 'Fulana Sigilosa', phone: '11933332222', consent: 'granted' })).data.id, p = (await owner.post('/api/staff/crm/contacts', { clientId: c })).data.interactionId;
    await owner.post(`/api/staff/crm/contacts/${p}/open`, { message: 'Texto particular da conversa' });
    const denied = await b.post('/api/staff/bookings', {});
    assert.equal(denied.status, 401);
    await owner.post('/api/staff/clients', {}, { headers: { Origin: 'https://malicioso.exemplo' } });
    await until(() => /google\.sync_failed/.test(all()) && /security\.forbidden/.test(all()), { what: 'falha de sincronização e recusa no log' });
    for (const ev of ['server.start', 'google.calendar_linked', 'google.sync_failed', 'security.no_session', 'security.forbidden']) assert.ok(all().includes(ev), ev);
    assert.ok(all().includes(`req=${denied.headers['x-request-id']}`), 'o identificador da resposta encontra a linha do log');
    await server.halt(); assert.match(all(), /server\.stop/);
    const text = all(), secrets = [...google.access.keys(), ...google.refresh.keys(), ...b.jar.values(), ...owner.jar.values(), 'Texto particular', 'Alergia', '955554444', '933332222', 'Fulana Sigilosa', 'segredo.pessoal'];
    assert.ok(secrets.length > 8);
    for (const s of secrets) assert.ok(!text.includes(String(s)), `no log: ${String(s).slice(0, 12)}…`);
    server.log = ''; // o 503 proposital não é erro interno
  } finally { await server.stop(); await google.stop(); }
});

test('saúde: responde pouco, e deixa de responder "ok" quando o banco não aceita escrita', async () => {
  const google = await startFakeGoogle(), { server } = await realServer(google), b = server.browser();
  try {
    assert.deepEqual((await b.get('/healthz')).data, { ok: true });
    const d = new DatabaseSync(server.dbFile); d.exec('BEGIN IMMEDIATE'); // outro processo prende o banco
    const x = await b.get('/healthz'); d.exec('ROLLBACK'); d.close();
    assert.deepEqual([x.status, x.data], [503, { ok: false }]);
    assert.equal((await b.get('/healthz')).status, 200);
    await server.halt(); assert.match(server.log, /health\.failed/); server.log = '';
  } finally { await server.stop(); await google.stop(); }
});

test('atualização do banco que falha é desfeita, explica e deixa tudo como estava', async () => {
  const google = await startFakeGoogle(), { server } = await realServer(google);
  try {
    await server.halt();
    // Volta o registro da versão 5 e deixa um objeto no caminho: a migração não consegue terminar
    server.db((d) => d.exec('DELETE FROM schema_migrations WHERE version = 5'));
    const before = server.db((d) => JSON.stringify([d.prepare('SELECT * FROM services').all(), d.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()]));
    const x = await tryStart({ DB_FILE: server.dbFile });
    assert.equal(x.started, false);
    assert.match(x.output, /falhou e foi desfeita[\s\S]*continua na versão anterior/);
    await tryStart({ DB_FILE: server.dbFile });
    assert.equal(readdirSync(server.dir).filter((f) => f.endsWith('.bak')).length, 0, 'tentativas repetidas não acumulam cópias');
    assert.equal(server.db((d) => JSON.stringify([d.prepare('SELECT * FROM services').all(), d.prepare('SELECT sql FROM sqlite_master ORDER BY name').all()])), before);
    assert.ok(join(server.dir));
  } finally { await server.stop(); await google.stop(); }
});

test('banco antigo com vários estabelecimentos: não escolhe em silêncio, e a instância atende só o indicado', async () => {
  const google = await startFakeGoogle(), { server } = await realServer(google);
  try {
    await server.halt();
    server.db((d) => d.exec("INSERT INTO establishments (id, slug, name, created_at) VALUES ('est_b', 'segundo', 'Segundo', 9e12)"));
    const x = await tryStart({ DB_FILE: server.dbFile });
    assert.equal(x.started, false); assert.match(x.output, /2 estabelecimentos.*ESTABLISHMENT_SLUG/);
    const slug = server.db((d) => d.prepare("SELECT slug FROM establishments WHERE id = 'est'").get().slug);
    assert.equal((await tryStart({ DB_FILE: server.dbFile, ESTABLISHMENT_SLUG: slug })).started, true);
    assert.equal((await tryStart({ DB_FILE: server.dbFile, ESTABLISHMENT_SLUG: 'inexistente' })).started, false);
  } finally { await server.stop(); await google.stop(); }
});
