// Configuração: o modo demonstração é explícito, a produção é exigente e os dados fictícios não se misturam aos reais.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoServer, startServer, tryStart } from './helpers.js';
import { CLIENT_ID, CLIENT_SECRET } from './fake-google.js';

const PROD = { NODE_ENV: 'production', PUBLIC_URL: 'https://empresa.exemplo.com', ADMIN_URL: 'https://gestao.exemplo.com', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) };
const without = (k) => { const { [k]: _, ...rest } = PROD; return rest; };
const refuses = async (env, why) => { const r = await tryStart(env); assert.equal(r.started, false, 'não deveria subir'); assert.match(r.output, why); };

test('sem DEMO_MODE o modo demonstração fica totalmente desligado, mesmo sem Google', async () => {
  for (const env of [{}, { DEMO_MODE: '' }, { DEMO_MODE: '1' }, { DEMO_MODE: 'TRUE ' }]) {
    const server = await startServer(env);
    try {
      const b = server.browser(), cat = (await b.get('/api/catalog')).data;
      assert.deepEqual(cat.auth, { google: false, local: false, demo: false, demoUsers: [] });
      assert.equal(cat.services.length, 0, 'banco real nasce vazio');
      assert.equal((await b.post('/api/auth/demo', { name: 'Intruso' })).status, 404);
      const opts = (await b.get('/api/staff/auth/options')).data;
      assert.equal(opts.demo, false);
      assert.deepEqual(opts.demoUsers, []);
      assert.equal((await b.post('/api/staff/auth/demo', { userId: 'qualquer' })).status, 404);
      assert.equal(b.jar.size, 0, 'nenhuma sessão criada');
      assert.equal((await b.get('/auth/google')).status, 404, 'sem Google configurado não há login simulado');
      assert.equal(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM users').get().n), 0);
    } finally { await server.stop(); }
  }
});

test('demonstração é proibida em produção', () => refuses({ ...PROD, DEMO_MODE: 'true' }, /DEMO_MODE=true é proibido/));

test('produção exige HTTPS, Google e chave de cifragem', async () => {
  await refuses({ ...PROD, PUBLIC_URL: 'http://empresa.exemplo.com' }, /PUBLIC_URL precisa ser https/);
  await refuses({ ...PROD, ADMIN_URL: 'http://gestao.exemplo.com' }, /ADMIN_URL precisa ser https/);
  await refuses(without('PUBLIC_URL'), /PUBLIC_URL precisa ser https/);
  await refuses({ ...without('GOOGLE_CLIENT_ID'), GOOGLE_CLIENT_SECRET: '' }, /GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET/);
  await refuses(without('GOOGLE_CLIENT_SECRET'), /juntos/);
  await refuses(without('TOKEN_ENCRYPTION_KEY'), /TOKEN_ENCRYPTION_KEY/);
  await refuses({ ...PROD, TOKEN_ENCRYPTION_KEY: 'curta' }, /TOKEN_ENCRYPTION_KEY/);
  await refuses({ PUBLIC_URL: 'https://x.exemplo.com/pasta' }, /PUBLIC_URL inválida/);
});

test('produção bem configurada: sobe, só atende aos próprios domínios e usa cookies Secure', async () => {
  const server = await startServer(PROD);
  try {
    assert.equal((await server.browser().get('/healthz')).status, 200);
    assert.equal((await server.browser().get('/api/catalog')).status, 404, 'localhost não é atendido em produção');
    const site = server.browser({ host: 'empresa.exemplo.com' }), admin = server.browser({ host: 'gestao.exemplo.com' });
    const cat = await site.get('/api/catalog');
    assert.equal(cat.status, 200);
    assert.match(cat.headers['strict-transport-security'], /max-age/);
    assert.equal((await site.get('/api/staff/auth/options')).status, 404, 'a API da equipe não existe no domínio do cliente');
    assert.equal((await admin.get('/api/staff/auth/options')).status, 200);
    assert.equal((await admin.get('/api/catalog')).status, 404);
    assert.equal((await site.get('/admin/')).location, 'https://gestao.exemplo.com/admin/');
    const go = await site.get('/auth/google');
    assert.equal(go.status, 302);
    assert.ok(go.location.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
    assert.equal(new URL(go.location).searchParams.get('redirect_uri'), 'https://empresa.exemplo.com/auth/google/callback');
    assert.match(go.headers['set-cookie'][0], /; Secure/);
    const staff = await admin.get('/auth/google');
    assert.equal(new URL(staff.location).searchParams.get('redirect_uri'), 'https://gestao.exemplo.com/auth/google/callback');
  } finally { await server.stop(); }
});

test('GOOGLE_FAKE_URL só vale nos testes automatizados', async () => {
  const server = await startServer({ NODE_ENV: 'development', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, GOOGLE_FAKE_URL: 'http://localhost:1' });
  try { assert.ok((await server.browser().get('/auth/google')).location.startsWith('https://accounts.google.com/')); } finally { await server.stop(); }
});

test('banco de demonstração não abre no modo real, nem o real no modo demonstração', async () => {
  const demo = await demoServer(), real = await startServer();
  try {
    await demo.halt(); await real.halt();
    await refuses({ DB_FILE: demo.dbFile }, /dados de demonstração/);
    await refuses({ DB_FILE: real.dbFile, DEMO_MODE: 'true' }, /dados reais/);
    // Banco antigo sem a marca, mas com contas fictícias: também é recusado
    const old = join(demo.dir, 'sem-marca.db');
    copyFileSync(demo.dbFile, old);
    demo.dbFile = old;
    demo.db((d) => d.exec("DELETE FROM instance WHERE key = 'kind'"));
    await refuses({ DB_FILE: old }, /contas de demonstração/);
  } finally { await demo.stop(); await real.stop(); }
});

test('os dados sobrevivem ao reinício e ao encerramento forçado', async () => {
  const { bookOnSite, laterSlots, siteLogin } = await import('./helpers.js');
  const server = await demoServer();
  try {
    const b = await siteLogin(server, 'Ana Ribeiro');
    const [slot] = await laterSlots(b, 'rafael', 'padrao');
    const bk = await bookOnSite(b, 'rafael', 'padrao', slot);
    server.run.proc.kill('SIGKILL'); // queda de energia: o que foi confirmado já está no disco
    await server.run.exit;
    await server.start(server.port);
    const mine = (await b.get('/api/bookings')).data.bookings;
    assert.ok(mine.some((x) => x.id === bk.id && x.status === 'confirmed'), 'agendamento e sessão continuam valendo');
  } finally { await server.stop(); }
});
