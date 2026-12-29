// Sessões separadas, cookies, origem das requisições, hosts, verificação em duas etapas e auditoria.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { hotp, stepOf } from '../server/totp.js';
import { demoServer, OWNER, phone, RAFAEL, RECEPTION, siteLogin, staffLogin, startServer, visitor, signedIn } from './helpers.js';

let server;
before(async () => { server = await demoServer(); });
after(() => server.stop());

test('cookies: HttpOnly, SameSite e restritos por caminho; site e equipe são sessões independentes', async () => {
  const consumer = await siteLogin(server, 'Ana Ribeiro'), site = consumer.cookie('ag_site');
  assert.ok(site.attrs.httponly && site.attrs.samesite === 'Lax' && site.path === '/' && !('domain' in site.attrs));
  const owner = await staffLogin(server, OWNER), st = owner.cookie('ag_staff');
  assert.ok(st.attrs.httponly && st.attrs.samesite === 'Strict' && st.path === '/api/staff' && !('domain' in st.attrs));

  assert.equal(await signedIn(consumer), false);
  const swapped = server.browser();
  swapped.jar.set('x', { name: 'ag_site', value: st.value, path: '/' });
  assert.equal((await swapped.get('/api/bookings')).status, 401, 'token da equipe não vale como sessão do site');
  assert.equal((await owner.get('/api/catalog')).data.me, null, 'entrar na equipe não entra no site');
  // Sair de um lado não derruba o outro
  owner.jar.set('site', { name: 'ag_site', value: site.value, path: '/' });
  await owner.post('/api/staff/auth/logout');
  assert.equal(await signedIn(owner), false);
  assert.equal((await owner.get('/api/bookings')).status, 200);
});

test('o banco guarda só o hash do token de sessão', async () => {
  const b = await siteLogin(server, 'Ana Ribeiro'), { value } = b.cookie('ag_site');
  server.db((d) => { for (const s of d.prepare('SELECT * FROM sessions').all()) assert.ok(!Object.values(s).includes(value)); });
});

test('consumidor não entra na área da equipe nem pela demonstração', async () => {
  const b = server.browser();
  const ana = (await b.get('/api/catalog')).data.auth.demoUsers.find((u) => u.name === 'Ana Ribeiro');
  const r = await b.post('/api/staff/auth/demo', { userId: ana.id });
  assert.equal(r.status, 403);
  assert.ok(!b.cookie('ag_staff'));
  const staff = (await b.get('/api/staff/auth/options')).data.demoUsers.find((u) => u.name === OWNER);
  assert.equal((await b.post('/api/auth/demo', { userId: staff.id })).status, 400, 'conta da equipe não é oferecida no site');
});

test('sair encerra a sessão no servidor; token adulterado ou antigo é recusado', async () => {
  const b = await staffLogin(server, RAFAEL), old = { ...b.cookie('ag_staff') };
  const forged = server.browser();
  forged.jar.set('x', { ...old, value: `${old.value.slice(0, -2)}xx` });
  assert.equal(await signedIn(forged), false);
  const other = await staffLogin(server, RAFAEL);
  const list = (await b.get('/api/staff/sessions')).data.sessions;
  assert.ok(list.length >= 2 && list.filter((s) => s.current).length === 1);
  assert.ok(!JSON.stringify(list).includes(old.value));
  assert.ok((await b.post('/api/staff/sessions/revoke-others')).data.count >= 1);
  assert.equal(await signedIn(other), false);
  assert.equal(await signedIn(b), true);
  await b.post('/api/staff/auth/logout');
  assert.ok(!b.cookie('ag_staff'));
  forged.jar.set('x', old);
  assert.equal(await signedIn(forged), false, 'copiar o cookie antes de sair não adianta');

  const c = await visitor(server), copy = server.browser();
  copy.jar.set('x', { ...c.cookie('ag_site') });
  await c.post('/api/auth/logout');
  assert.equal((await copy.get('/api/bookings')).status, 401);
  assert.equal((await c.post('/api/auth/logout')).status, 200, 'sair duas vezes não é erro');
});

test('trocar de conta no mesmo navegador invalida a sessão anterior', async () => {
  const b = await visitor(server, 'Primeira Conta'), old = { ...b.cookie('ag_site') };
  await b.post('/api/auth/demo', { name: 'Segunda Conta' });
  assert.equal((await b.get('/api/catalog')).data.me.name, 'Segunda Conta');
  const copy = server.browser(); copy.jar.set('x', old);
  assert.equal((await copy.get('/api/bookings')).status, 401);
});

test('sessão expira por inatividade e por tempo total', async () => {
  for (const sql of ['last_seen = last_seen - idle_ms - 1000', 'expires_at = 1']) {
    const b = await staffLogin(server, RECEPTION);
    assert.equal(await signedIn(b), true);
    server.db((d) => d.exec(`UPDATE sessions SET ${sql} WHERE kind = 'staff' AND user_id = (SELECT id FROM users WHERE name = '${RECEPTION}')`));
    assert.equal(await signedIn(b), false, sql);
  }
});

test('escrita vinda de outra origem é recusada (CSRF)', async () => {
  const b = await staffLogin(server, OWNER), c = await siteLogin(server, 'Ana Ribeiro');
  for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: 'http://localhost:1' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) {
    for (const r of [await b.put('/api/staff/settings', { name: 'Invadido' }, { origin: false, headers }), await c.put('/api/me/consent', { consent: 'denied' }, { origin: false, headers })]) {
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.equal(r.data.code, 'origin');
    }
  }
  assert.notEqual((await b.get('/api/catalog')).data.settings.name, 'Invadido');
});

test('host desconhecido é recusado; em desenvolvimento, localhost e rede local funcionam', async () => {
  for (const [host, status] of [['evil.example', 404], ['localhost.evil.example', 404], ['8.8.8.8', 404], ['', 404], ['172.32.0.1', 404], ['127.0.0.1:9', 200], ['192.168.0.10:5173', 200], ['10.0.0.2', 200], ['[::1]:80', 200]]) {
    const r = await server.raw(`GET /api/catalog HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, status, host);
  }
});

test('cliente e gestão em endereços separados: cada domínio só serve o que é seu', async () => {
  const s = await startServer((port) => ({ DEMO_MODE: 'true', PUBLIC_URL: `http://site.test:${port}`, ADMIN_URL: `http://gestao.test:${port}` }));
  try {
    const site = s.browser({ host: `site.test:${s.port}` }), admin = s.browser({ host: `gestao.test:${s.port}` });
    assert.equal((await site.get('/api/catalog')).status, 200);
    assert.equal((await admin.get('/api/catalog')).status, 404);
    assert.equal((await site.get('/api/staff/auth/options')).status, 404);
    const { demoUsers } = (await admin.get('/api/staff/auth/options')).data;
    assert.equal((await admin.post('/api/staff/auth/demo', { userId: demoUsers[0].id })).status, 200);
    assert.equal((await admin.get('/api/staff/me')).data.role, 'owner');
    site.jar = admin.jar;
    assert.equal((await site.get('/api/staff/me')).status, 404, 'nem com o cookie certo a gestão abre no domínio do cliente');
    assert.equal((await site.get('/equipe/')).location, `http://gestao.test:${s.port}/admin/`);
    assert.equal((await admin.get('/')).location, '/admin/');
    assert.equal((await admin.put('/api/staff/settings', { name: 'Xis' }, { origin: false, headers: { Origin: site.origin } })).status, 403, 'o site do cliente não comanda a gestão');
  } finally { await s.stop(); }
});

test('cabeçalhos de proteção em todas as respostas da API', async () => {
  const r = await server.browser().get('/api/catalog');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['cache-control'], 'no-store');
});

test('duas etapas: exige o código, não aceita repetição e limita tentativas', async () => {
  const b = await staffLogin(server, 'Bia Kuroda');
  const elsewhere = await staffLogin(server, 'Bia Kuroda');
  const { secret, uri } = (await b.post('/api/staff/mfa/setup')).data;
  assert.ok(uri.startsWith('otpauth://totp/'));
  assert.ok(!server.db((d) => JSON.stringify(d.prepare("SELECT totp_secret FROM users WHERE name = 'Bia Kuroda'").get())).includes(secret), 'segredo cifrado no banco');
  assert.equal((await b.post('/api/staff/mfa/enable', { code: '000000x' })).status, 400);
  const step = stepOf(), code = hotp(secret, step);
  assert.equal((await b.post('/api/staff/mfa/enable', { code })).status, 200);
  assert.equal(await signedIn(elsewhere), false, 'ativar derruba as outras sessões');

  const again = await staffLogin(server, 'Bia Kuroda');
  assert.deepEqual((await again.get('/api/staff/me')).data, { pending: 'mfa' }, 'antes do código não aparece nada da conta');
  for (const path of ['my/day', 'agenda', 'catalog', 'sessions']) {
    const r = await again.get(`/api/staff/${path}`);
    assert.deepEqual([r.status, r.data.code], [401, 'mfa_required'], path);
  }
  assert.equal((await again.post('/api/staff/mfa/verify', { code })).status, 400, 'o mesmo código não vale duas vezes');
  assert.equal((await again.post('/api/staff/mfa/verify', { code: hotp(secret, step + 1) })).status, 200);
  assert.equal((await again.get('/api/staff/my/day')).status, 200);
  let last;
  for (let i = 0; i < 8; i++) last = await again.post('/api/staff/mfa/disable', { code: '000000x' });
  assert.equal(last.status, 429, 'adivinhar por tentativa não funciona');
  assert.ok(Number(last.headers['retry-after']) > 0);
  assert.equal((await again.get('/api/staff/me')).data.mfa, true);
});

test('quem segura horários em excesso é freado', async () => {
  const b = await visitor(server);
  let r;
  for (let i = 0; i < 31; i++) r = await b.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start: 900_000 });
  assert.equal(r.status, 429);
  assert.equal(r.data.code, 'rate_limited');
});

test('auditoria registra quem mudou o quê, e só a gestão consulta', async () => {
  const owner = await staffLogin(server, OWNER);
  await owner.patch('/api/staff/services/padrao', { price: 65 });
  await owner.post('/api/staff/clients', { name: 'Auditado', phone: phone() });
  const { items } = (await owner.get('/api/staff/audit')).data;
  const change = items.find((i) => i.action === 'service.updated' && i.target === 'padrao');
  assert.deepEqual([change.details.priceFrom, change.details.priceTo, change.actor_name], [60, 65, OWNER]);
  for (const action of ['login', 'client.created', 'mfa.enabled']) assert.ok(items.some((i) => i.action === action), action);
  const older = (await owner.get(`/api/staff/audit?before=${items[0].id}`)).data.items;
  assert.ok(older.every((i) => i.id < items[0].id));
});
