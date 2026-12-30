// Login com Google de ponta a ponta contra um servidor OAuth falso. Falhou → ninguém entra, e a tela sabe o motivo.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { CALENDAR, CLIENT_ID, startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, googleLogin, laterSlots, OWNER_EMAIL, phone, realServer, startServer, signedIn } from './helpers.js';

let google, r, server, owner;
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); });
afterEach(() => google.reset());
after(async () => { await server.stop(); await google.stop(); });

const outcome = (resp) => new URL(resp.location).searchParams.get('google');
const loggedIn = async (b) => (await b.get('/api/catalog')).data.me !== null;
const denied = async (b, resp, code) => {
  assert.equal(resp.status, 302);
  assert.equal(outcome(resp), code);
  assert.ok(!b.cookie('ag_site') && !b.cookie('ag_staff'), 'nenhuma sessão criada');
  assert.equal(await loggedIn(b), false);
};

test('o pedido de login é mínimo e protegido: sem agenda, com PKCE, state e nonce', async () => {
  const b = server.browser(), resp = await b.get('/auth/google');
  const q = new URL(resp.location).searchParams;
  assert.equal(q.get('scope'), 'openid email profile');
  assert.ok(!resp.location.includes('calendar'));
  assert.deepEqual([q.get('client_id'), q.get('response_type'), q.get('code_challenge_method'), q.get('access_type')], [CLIENT_ID, 'code', 'S256', null]);
  assert.equal(q.get('redirect_uri'), `${server.base}/auth/google/callback`);
  for (const k of ['state', 'nonce', 'code_challenge']) assert.ok(q.get(k).length >= 32, k);
  const [c] = [...b.jar.values()];
  assert.ok(c.attrs.httponly && c.attrs.samesite === 'Lax' && c.path === '/auth');
  assert.ok(!resp.location.includes(c.value), 'o segredo do navegador não vai na URL');
});

test('cliente entra, volta para onde estava, continua logado e sai', async () => {
  const b = server.browser();
  const resp = await googleLogin(google, b, { email: 'Cliente@Exemplo.com', name: 'Cliente Real', next: '#/agendar/horario' });
  assert.equal(resp.location, `${server.base}/?google=ok#/agendar/horario`);
  const { me } = (await b.get('/api/catalog')).data;
  assert.deepEqual([me.name, me.email, me.demo, me.calendar.status], ['Cliente Real', 'cliente@exemplo.com', false, 'none']);
  assert.ok(![...b.jar.values()].some((c) => c.path === '/auth'), 'o cookie da tentativa foi apagado');
  const [start] = await laterSlots(b, r.rafa, r.curto);
  assert.equal((await bookOnSite(b, r.rafa, r.curto, start)).status, 'confirmed', 'agenda sem conectar o calendário');
  assert.equal(google.count('POST', /calendar/), 0);
  await server.restart();
  assert.ok(await loggedIn(b), 'a sessão sobrevive ao reinício do servidor');
  assert.equal((await b.post('/api/auth/logout')).status, 200);
  assert.equal(await loggedIn(b), false);
  // Entrar de novo leva à mesma conta
  await googleLogin(google, b, { email: 'cliente@exemplo.com', sub: 'sub-Cliente@Exemplo.com', name: 'Cliente Real' });
  assert.equal((await b.get('/api/bookings')).data.bookings.length, 1);
});

test('destino depois do login: só telas do próprio aplicativo', async () => {
  for (const next of ['https://evil.example', '//evil.example', '/\\evil', '#/x?y=<script>', 'javascript:alert(1)', '#//evil.example/%0d%0aX: 1', `#/${'a'.repeat(300)}`]) {
    const resp = await googleLogin(google, server.browser(), { email: 'destino@exemplo.com', next });
    assert.ok(resp.location.startsWith(`${server.base}/?google=ok`) && !/script|javascript|\r|\n/.test(resp.location), next);
    assert.equal(new URL(resp.location).host, `localhost:${server.port}`);
  }
});

test('equipe: todos entram na mesma Gestão, cada um com as suas permissões; quem não é da equipe não entra', async () => {
  assert.equal((await owner.get('/api/staff/me')).data.role, 'owner');
  const again = await googleLogin(google, server.browser(), { email: OWNER_EMAIL, area: 'staff', next: '#/crm' });
  assert.equal(again.location, `${server.base}/admin/?google=ok#/crm`);
  const rafa = server.browser();
  assert.equal((await googleLogin(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' })).location, `${server.base}/admin/?google=ok`);
  const me = (await rafa.get('/api/staff/me')).data;
  assert.deepEqual([me.role, me.perms, me.proId, me.name], ['professional', ['agenda.manage'], r.rafa, 'Rafa']);
  await owner.post('/api/staff/access', { email: 'recepcao@exemplo.com', role: 'receptionist' });
  assert.equal((await googleLogin(google, server.browser(), { email: 'recepcao@exemplo.com', area: 'staff' })).location, `${server.base}/admin/?google=ok`);

  const stranger = server.browser(), resp = await googleLogin(google, stranger, { email: 'curioso@exemplo.com', area: 'staff' });
  assert.equal(resp.location, `${server.base}/admin/?google=sem_acesso`);
  assert.ok(!stranger.cookie('ag_staff'));
  assert.equal(await signedIn(stranger), false);
  assert.ok((await owner.get('/api/staff/audit')).data.items.some((i) => i.action === 'login.denied' && i.target === 'curioso@exemplo.com'));
  // Entrar no site com o e-mail da dona não abre a gestão
  const site = await enter(server, google, OWNER_EMAIL);
  assert.equal(await signedIn(site), false);
});

test('acesso da equipe fica preso à conta Google do primeiro login', async () => {
  await owner.post('/api/staff/access', { email: 'gerente@exemplo.com', role: 'manager' });
  await enter(server, google, 'gerente@exemplo.com', 'staff');
  const other = server.browser(), resp = await googleLogin(google, other, { email: 'gerente@exemplo.com', sub: 'outra-pessoa', area: 'staff' });
  await denied(other, resp, 'conflito');
  // A mesma conta que trocou de e-mail no Google continua sendo a mesma pessoa
  const renamed = server.browser();
  assert.equal(outcome(await googleLogin(google, renamed, { email: 'gerente.novo@exemplo.com', sub: 'sub-gerente@exemplo.com', area: 'staff' })), 'ok');
  assert.equal((await renamed.get('/api/staff/me')).data.role, 'manager');
});

test('tirar ou trocar o e-mail do colaborador encerra o acesso antigo na hora', async () => {
  const leo = await enter(server, google, 'leo@exemplo.com', 'staff');
  assert.equal((await owner.patch(`/api/staff/pros/${r.leo}`, { email: 'leo.novo@exemplo.com' })).status, 200);
  assert.equal(await signedIn(leo), false);
  assert.equal(outcome(await googleLogin(google, server.browser(), { email: 'leo@exemplo.com', area: 'staff' })), 'sem_acesso');
  assert.equal((await (await enter(server, google, 'leo.novo@exemplo.com', 'staff')).get('/api/staff/me')).data.proId, r.leo);
  await owner.patch(`/api/staff/pros/${r.leo}`, { email: 'leo@exemplo.com' });
});

test('a pessoa desiste na tela do Google: volta sem entrar', async () => {
  const b = server.browser();
  await denied(b, await googleLogin(google, b, { email: 'x@exemplo.com', cancel: true, next: '#/agendar' }), 'cancelado');
});

test('falhas do Google têm motivo próprio e nunca viram login', async () => {
  for (const [code, want] of [['invalid_client', 'config'], ['redirect_uri_mismatch', 'config'], ['unauthorized_client', 'config'], ['invalid_grant', 'falhou'], ['server_error', 'falhou']]) {
    google.fail = { token: code };
    const b = server.browser();
    await denied(b, await googleLogin(google, b, { email: 'x@exemplo.com' }), want);
  }
  assert.equal(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'x@exemplo.com'").get().n), 0);
});

test('id_token adulterado é recusado: assinatura, emissor, destinatário, validade, nonce e algoritmo', async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [{ signature: 'errada' }, { iss: 'https://accounts.google.com.evil.example' }, { aud: 'outro-aplicativo' }, { aud: [CLIENT_ID] }, { exp: now - 3600 }, { exp: null }, { iat: now + 3600 }, { nonce: 'de-outro-login' }, { nonce: undefined }, { alg: 'none' }, { alg: 'HS256' }, { sub: '' }, { email: null }]) {
    google.fail = { claims };
    const b = server.browser();
    await denied(b, await googleLogin(google, b, { email: 'falso@exemplo.com' }), 'falhou');
  }
  google.reset();
  const b = server.browser();
  await denied(b, await googleLogin(google, b, { email: 'falso@exemplo.com', verified: false }), 'email_nao_verificado');
  assert.equal(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'falso@exemplo.com'").get().n), 0);
});

test('Google sem resposta: a pessoa recebe o aviso em vez de esperar para sempre', async () => {
  google.fail = { delay: 9000 };
  const b = server.browser(), t = performance.now();
  await denied(b, await googleLogin(google, b, { email: 'lento@exemplo.com' }), 'sem_resposta');
  assert.ok(performance.now() - t < 12_000);
});

test('state: vale uma vez, expira e só serve no navegador que começou', async () => {
  const b = server.browser(), start = await b.get('/auth/google'), { path } = google.approve(start.location, { email: 'state@exemplo.com' });
  const thief = server.browser();
  await denied(thief, await thief.get(path), 'expirado');
  await denied(b, await b.get(path), 'expirado'); // a tentativa do outro navegador queimou o state

  const c = server.browser(), s2 = await c.get('/auth/google'), back = google.approve(s2.location, { email: 'state@exemplo.com' }).path;
  const saved = [...c.jar.values()].find((x) => x.path === '/auth');
  assert.equal(outcome(await c.get(back)), 'ok');
  c.jar.set('replay', saved);
  assert.equal(outcome(await c.get(back)), 'expirado', 'repetir o endereço de volta não entra de novo');

  const d = server.browser(), s3 = await d.get('/auth/google');
  server.db((x) => x.exec('UPDATE oauth_states SET expires_at = 1'));
  await denied(d, await d.get(google.approve(s3.location, { email: 'state@exemplo.com' }).path), 'expirado');
  for (const q of ['', '?state=', '?code=x', '?state=inventado&code=x', '?error=access_denied']) { const e = server.browser(); await denied(e, await e.get(`/auth/google/callback${q}`), 'expirado'); }
});

test('código de autorização trocado ou de outro login não funciona', async () => {
  const a = server.browser(), v = server.browser();
  const sa = await a.get('/auth/google'), sv = await v.get('/auth/google');
  const stolen = new URL(`http://x${google.approve(sa.location, { email: 'vitima@exemplo.com' }).path}`).searchParams.get('code');
  const mine = new URL(sv.location).searchParams.get('state');
  await denied(v, await v.get(`/auth/google/callback?state=${mine}&code=${stolen}`), 'falhou'); // PKCE
  const e = server.browser(), se = await e.get('/auth/google');
  await denied(e, await e.get(`/auth/google/callback?state=${new URL(se.location).searchParams.get('state')}&code=inventado`), 'falhou');
});

test('duas abas abertas no login: as duas funcionam', async () => {
  const b = server.browser(), first = await b.get('/auth/google'), second = await b.get('/auth/google?next=%23%2Fperfil');
  assert.equal(outcome(await b.get(google.approve(first.location, { email: 'abas@exemplo.com' }).path)), 'ok');
  assert.equal((await b.get(google.approve(second.location, { email: 'abas@exemplo.com' }).path)).location, `${server.base}/?google=ok#/perfil`);
  assert.ok(await loggedIn(b));
  assert.ok(![...b.jar.values()].some((c) => c.path === '/auth'));
});

test('servidor reiniciado enquanto a pessoa está na tela do Google: o login termina normalmente', async () => {
  const b = server.browser(), start = await b.get('/auth/google?area=staff');
  const { path } = google.approve(start.location, { email: OWNER_EMAIL });
  await server.restart();
  assert.equal((await b.get(path)).location, `${server.base}/admin/?google=ok`);
  assert.equal((await b.get('/api/staff/me')).data.role, 'owner');
});

test('aberto por 127.0.0.1 ou pelo IP da rede: o login começa no endereço oficial, senão o cookie se perde', async () => {
  for (const host of [`127.0.0.1:${server.port}`, `192.168.0.7:${server.port}`]) {
    const alias = server.browser({ host });
    const resp = await alias.get('/auth/google?area=staff&next=%23%2Fagenda');
    assert.equal(resp.location, `${server.base}/auth/google?area=staff&next=%23%2Fagenda`);
    assert.equal(alias.jar.size, 0);
    const b = server.browser();
    assert.equal((await googleLogin(google, b, { start: await b.get(resp.location.replace(server.base, '')), email: OWNER_EMAIL })).location, `${server.base}/admin/?google=ok#/agenda`);
  }
});

test('site e gestão em domínios diferentes: cada login volta para o próprio domínio', async () => {
  const s = await startServer((port) => ({ ...google.env, OWNER_EMAILS: OWNER_EMAIL, PUBLIC_URL: `http://site.test:${port}`, ADMIN_URL: `http://gestao.test:${port}` }));
  try {
    const admin = s.browser({ host: `gestao.test:${s.port}` }), site = s.browser({ host: `site.test:${s.port}` });
    const start = await admin.get('/auth/google');
    assert.equal(new URL(start.location).searchParams.get('redirect_uri'), `http://gestao.test:${s.port}/auth/google/callback`);
    assert.equal((await googleLogin(google, admin, { start, email: OWNER_EMAIL })).location, `http://gestao.test:${s.port}/admin/?google=ok`);
    assert.equal((await admin.get('/api/staff/me')).data.role, 'owner');
    assert.equal((await googleLogin(google, site, { email: 'cli@exemplo.com' })).location, `http://site.test:${s.port}/?google=ok`);
    assert.equal((await site.get('/auth/google?area=staff')).location, `http://gestao.test:${s.port}/auth/google?area=staff&next=`);
  } finally { await s.stop(); }
});

test('cadastro feito pela equipe: o e-mail verificado liga a conta; o telefone digitado, não', async () => {
  const tel = phone();
  const byMail = (await owner.post('/api/staff/clients', { name: 'Fiel da Casa', email: 'fiel@exemplo.com', phone: phone() })).data.id;
  const byPhone = (await owner.post('/api/staff/clients', { name: 'Dona do Número', phone: tel, email: 'numero@exemplo.com' })).data.id;
  const userOf = (id) => server.db((d) => d.prepare('SELECT user_id AS u FROM clients WHERE id = ?').get(id).u);
  const b = await enter(server, google, 'fiel@exemplo.com');
  assert.equal(userOf(byMail), (await b.get('/api/catalog')).data.me.id);
  const other = await enter(server, google, 'esperto@exemplo.com'), [start] = await laterSlots(other, r.rafa, r.curto, 3);
  await bookOnSite(other, r.rafa, r.curto, start, { phone: tel });
  assert.equal(userOf(byPhone), null, 'digitar o telefone de alguém não assume o cadastro');
});

test('com Google configurado e sem demonstração, o login fictício continua desligado', async () => {
  const b = server.browser();
  assert.deepEqual((await b.get('/api/catalog')).data.auth, { google: true, local: false, demo: false, demoUsers: [] });
  assert.equal((await b.post('/api/auth/demo', { name: 'X da Silva' })).status, 404);
  assert.equal((await b.post('/api/staff/auth/demo', { userId: 'x' })).status, 404);
  assert.ok(CALENDAR);
});
