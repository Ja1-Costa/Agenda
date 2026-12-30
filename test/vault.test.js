// Segredos em repouso: cifra autenticada, chave com versão, troca sem perder vínculos e recusa clara quando a chave está errada.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CLIENT_ID, CLIENT_SECRET, startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, realServer, tryStart } from './helpers.js';
import { decrypt, encrypt, makeKey } from '../server/keys.js';

const [K1, K2] = ['a'.repeat(40), 'b'.repeat(40)];

test('cifra autenticada: qualquer bit alterado, rótulo trocado ou chave errada é recusado', () => {
  const k = makeKey(K1, 'x'), raw = encrypt(k, Buffer.from('segredo'), 'enc2:'), other = makeKey(K1, 'y');
  assert.equal(decrypt(k, raw, 'enc2:').toString(), 'segredo');
  for (let i = 0; i < raw.length; i++) { const bad = Buffer.from(raw); bad[i] ^= 1; assert.throws(() => decrypt(k, bad, 'enc2:'), `byte ${i}`); }
  assert.throws(() => decrypt(k, raw, 'enc1:')); assert.throws(() => decrypt(other, raw, 'enc2:')); assert.throws(() => decrypt(k, raw.subarray(0, 20), 'enc2:'));
  assert.notDeepEqual(encrypt(k, Buffer.from('segredo')), encrypt(k, Buffer.from('segredo')), 'nunca repete');
});

test('troca de chave: converte ao iniciar, mantém os vínculos e dispensa a antiga; sem ela, a produção não sobe', async () => {
  const google = await startFakeGoogle();
  let env = { TOKEN_ENCRYPTION_KEY: K1 };
  const r = await realServer(google, () => env), { server, owner } = r;
  try {
    const b = await enter(server, google, 'rotacao@exemplo.com');
    await linkCalendar(google, b, { email: 'rotacao@exemplo.com' });
    const secret = (await owner.post('/api/staff/mfa/setup')).data.secret;
    const rows = () => server.db((d) => d.prepare('SELECT refresh_token AS a, access_token AS b, totp_secret AS c FROM users').all().flatMap((x) => Object.values(x)).filter(Boolean));
    const kids = () => [...new Set(rows().map((v) => v.split(':')[1]))], [old] = kids();
    assert.ok(rows().length >= 3 && !rows().join().includes(secret));
    const only = (key, extra = {}) => tryStart({ NODE_ENV: 'production', PUBLIC_URL: 'https://a.exemplo.com', ADMIN_URL: 'https://b.exemplo.com', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, DB_FILE: join(server.dir, 'copia.db'), TOKEN_ENCRYPTION_KEY: key, ...extra });
    await server.halt();
    copyFileSync(server.dbFile, join(server.dir, 'copia.db'));
    const wrong = await only(K2);
    assert.equal(wrong.started, false); assert.match(wrong.output, /TOKEN_ENCRYPTION_KEYS_OLD/); assert.ok(!wrong.output.includes(K2), 'a chave não aparece na mensagem');
    assert.equal((await only(K2, { TOKEN_ENCRYPTION_KEYS_OLD: K1 })).started, true);

    env = { TOKEN_ENCRYPTION_KEY: K2, TOKEN_ENCRYPTION_KEYS_OLD: K1 };
    await server.start(server.port);
    assert.equal(kids().length, 1); assert.notEqual(kids()[0], old, 'tudo passou para a chave nova');
    env = { TOKEN_ENCRYPTION_KEY: K2 };
    await server.restart();
    assert.equal((await b.get('/api/catalog')).data.me.calendar.status, 'linked');
    await bookOnSite(b, r.rafa, r.curto, (await laterSlots(b, r.rafa, r.curto))[0]);
    for (let i = 0; i < 60 && !google.events('rotacao@exemplo.com').length; i++) await new Promise((ok) => { setTimeout(ok, 50); });
    assert.equal(google.events('rotacao@exemplo.com').length, 1, 'o token aberto com a chave nova funciona de verdade');

    // Adulterado no banco: não abre, e a pessoa é convidada a reconectar
    server.db((d) => d.prepare("UPDATE users SET access_token = NULL, token_expiry = NULL, refresh_token = substr(refresh_token, 1, length(refresh_token) - 2) || CASE substr(refresh_token, -2) WHEN 'AA' THEN 'BB' ELSE 'AA' END WHERE email = 'rotacao@exemplo.com'").run());
    await bookOnSite(b, r.rafa, r.curto, (await laterSlots(b, r.rafa, r.curto, 2))[0]);
    for (let i = 0; i < 60 && (await b.get('/api/catalog')).data.me.calendar.status !== 'error'; i++) await new Promise((ok) => { setTimeout(ok, 50); });
    assert.equal((await b.get('/api/catalog')).data.me.calendar.status, 'error');
    assert.ok(existsSync(server.dbFile));
  } finally { await server.stop(); await google.stop(); }
});

test('chave perdida: aceitar vale uma vez, a pessoa volta a entrar, e a proteção contra chave errada continua', async () => {
  const google = await startFakeGoogle(), r = await realServer(google, () => ({ TOKEN_ENCRYPTION_KEY: K1 })), { server, owner } = r;
  try {
    const b = await enter(server, google, 'perdida@exemplo.com'); await linkCalendar(google, b, { email: 'perdida@exemplo.com' });
    await owner.post('/api/staff/mfa/setup'); server.db((d) => d.exec('UPDATE users SET totp_enabled = 1 WHERE totp_secret IS NOT NULL'));
    await server.halt();
    const run = (key, extra = {}) => tryStart({ NODE_ENV: 'production', PUBLIC_URL: 'https://a.exemplo.com', ADMIN_URL: 'https://b.exemplo.com', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, DB_FILE: server.dbFile, TOKEN_ENCRYPTION_KEY: key, ...extra });
    assert.equal((await run(K2)).started, false);
    assert.equal((await run(K2, { ACCEPT_LOST_KEY: 'true' })).started, true);
    assert.equal((await run(K2)).started, true, 'na próxima subida, a opção não é mais necessária');
    const u = server.db((d) => d.prepare('SELECT SUM(refresh_token IS NOT NULL OR totp_secret IS NOT NULL) AS left, SUM(totp_enabled) AS mfa, SUM(calendar_status = \'error\') AS broken FROM users').get());
    assert.deepEqual({ ...u }, { left: 0, mfa: 0, broken: 1 });
  } finally { await server.stop(); await google.stop(); }
});
