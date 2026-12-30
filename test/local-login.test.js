// Entrada com senha (LOCAL_LOGIN): cada pessoa define a sua, por um link de uso único; cliente e equipe nunca se misturam.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { demoServer, startServer, tryStart } from './helpers.js';

const CODE = 'codigo-de-primeiro-acesso-1234', ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
let server, owner;
const post = (b, path, body) => b.post(`/api/staff/${path}`, body), site = (b, path, body) => b.post(`/api/${path}`, body);
let code = CODE;
before(async () => { server = await startServer(() => ({ LOCAL_LOGIN: 'true', OWNER_EMAILS: 'Ja1', FIRST_ACCESS_CODE: code, ESTABLISHMENT_NAME: 'Barber Shop' })); });
after(() => server.stop());

test('banco novo: só o nome da empresa e o proprietário; nenhum serviço, produto, preço ou colaborador', async () => {
  const c = ok(await server.browser().get('/api/catalog'));
  assert.deepEqual([c.settings.name, c.services, c.pros, c.products, c.categories, c.auth.google, c.auth.local, c.auth.demo], ['Barber Shop', [], [], [], [], false, true, false]);
  assert.equal(server.db((d) => d.prepare('SELECT (SELECT COUNT(*) FROM services) + (SELECT COUNT(*) FROM products) + (SELECT COUNT(*) FROM professionals) + (SELECT COUNT(*) FROM bookings) + (SELECT COUNT(*) FROM clients) AS n').get().n), 0);
});

test('proprietário define a senha no primeiro acesso; sem o código ninguém toma a conta', async () => {
  const x = server.browser();
  assert.equal((await post(x, 'auth/login', { login: 'Ja1', password: 'qualquer1' })).status, 400, 'sem senha definida não há como entrar');
  for (const code of ['', 'errado', null, 'x'.repeat(500)]) assert.equal((await post(x, 'auth/password', { code, password: 'invasor123' })).status, 400);
  assert.deepEqual(ok(await post(x, 'auth/first', { code: CODE })), { login: 'ja1', name: 'Ja1' });
  assert.equal((await post(x, 'auth/password', { code: CODE, password: 'curta' })).data.fields.password, 'Use pelo menos 8 caracteres');
  owner = server.browser();
  ok(await post(owner, 'auth/password', { code: CODE, password: 'minha senha 1' }));
  const me = ok(await owner.get('/api/staff/me'));
  assert.deepEqual([me.name, me.email, me.role], ['Ja1', 'ja1', 'owner']);
  assert.equal((await post(x, 'auth/password', { code: CODE, password: 'outra senha' })).status, 400, 'o código vale uma vez');
  await server.restart();
  assert.equal((await post(x, 'auth/first', { code: CODE })).status, 400, 'nem depois de reiniciar');
  ok(await post(x, 'auth/login', { login: 'JA1', password: 'minha senha 1' }));
  assert.equal(server.db((d) => JSON.stringify([d.prepare('SELECT * FROM credentials').all(), d.prepare('SELECT * FROM audit_log').all()])).includes('minha senha'), false, 'a senha nunca é gravada');
});

test('equipe: link gerado pelo proprietário, senha própria, perfil certo; link novo troca a senha e derruba as sessões', async () => {
  ok(await post(owner, 'access', { email: 'julia@exemplo.com', role: 'receptionist' }));
  const { id } = ok(await owner.get('/api/staff/access')).access.find((a) => a.email === 'julia@exemplo.com');
  const old = ok(await post(owner, `access/${id}/invite`)).url, url = ok(await post(owner, `access/${id}/invite`)).url, code = (u) => new URL(u).searchParams.get('acesso');
  const julia = server.browser();
  assert.equal((await post(julia, 'auth/first', { code: code(old) })).status, 400, 'só o último link vale');
  ok(await post(julia, 'auth/password', { code: code(url), password: 'senha da julia' }));
  assert.equal(ok(await julia.get('/api/staff/me')).role, 'receptionist');
  assert.deepEqual([(await julia.get('/api/staff/finance')).status, (await post(julia, `access/${id}/invite`)).status], [403, 403]);
  assert.deepEqual([(await post(julia, 'password', { current: 'errada', password: 'nova senha 2' })).status, (await post(julia, 'password', { current: 'senha da julia', password: 'nova senha 2' })).status], [400, 200]);
  const again = ok(await post(owner, `access/${id}/invite`)).url, other = server.browser();
  ok(await post(other, 'auth/password', { code: code(again), password: 'terceira senha' }));
  assert.equal((await julia.get('/api/staff/catalog')).status, 401);
  assert.equal((await post(server.browser(), 'auth/login', { login: 'julia@exemplo.com', password: 'nova senha 2' })).status, 400);
  ok(await owner.patch(`/api/staff/access/${id}`, { active: false }));
  assert.equal((await post(server.browser(), 'auth/login', { login: 'julia@exemplo.com', password: 'terceira senha' })).status, 403);
  assert.equal((await post(owner, `access/${id}/invite`)).status, 400, 'sem acesso não recebe link');
});

test('cliente: cria a conta, agenda e cancela; o cadastro feito na Gestão aparece para ele na hora', async () => {
  const cat = ok(await post(owner, 'categories', { kind: 'service', name: 'Geral' })).id, svc = ok(await post(owner, 'services', { name: 'Corte', categoryId: cat, price: 50, duration: 30 })).id;
  const week = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, ['00:00', '23:45']]));
  const pro = ok(await post(owner, 'pros', { name: 'Rafa', email: 'rafa@exemplo.com', hours: week, breaks: [], services: [svc] })).id;
  const b = server.browser(), seen = ok(await b.get('/api/catalog'));
  assert.deepEqual([seen.services[0].name, seen.pros[0].name], ['Corte', 'Rafa']);
  assert.equal((await site(b, 'auth/register', { name: 'Ana', email: 'ruim', password: '12345678' })).data.fields.email, 'E-mail inválido');
  ok(await site(b, 'auth/register', { name: 'Ana', email: 'ana@exemplo.com', password: 'senha da ana' }));
  const start = ok(await b.get(`/api/availability?pro=${pro}&service=${svc}`)).days[3].slots.find((s) => s.status === 'free').start;
  const hold = ok(await site(b, 'holds', { proId: pro, serviceId: svc, start })), bk = ok(await site(b, 'bookings', { holdId: hold.holdId, phone: '11988887777' }));
  assert.equal(ok(await owner.get('/api/staff/dashboard')).next[0].clientName, 'Ana');
  ok(await b.del(`/api/bookings/${bk.id}`));
  assert.equal((await site(server.browser(), 'auth/register', { name: 'Outra', email: 'ANA@exemplo.com', password: 'tentativa 1' })).status, 409);
  const back = server.browser();
  assert.equal((await site(back, 'auth/login', { email: 'ana@exemplo.com', password: 'errada12' })).status, 400);
  assert.equal(ok(await site(back, 'auth/login', { email: 'ana@exemplo.com', password: 'senha da ana' })).me.name, 'Ana');
  assert.equal(ok(await back.get('/api/bookings')).bookings.length, 1);
  // Colaborador entra pelo link da ficha e vê só a própria agenda
  const rafa = server.browser(); ok(await post(rafa, 'auth/password', { code: new URL(ok(await post(owner, `pros/${pro}/invite`)).url).searchParams.get('acesso'), password: 'senha do rafa' }));
  assert.deepEqual([ok(await rafa.get('/api/staff/me')).name, ok(await rafa.get('/api/staff/me')).role], ['Rafa', 'professional']);
});

test('digitar o e-mail de outra pessoa não dá nada dela: nem acesso à equipe, nem cadastro de cliente', async () => {
  const id = ok(await post(owner, 'clients', { name: 'Bruno Real', email: 'bruno@exemplo.com', phone: '11977776666', notes: 'interno' })).id;
  for (const email of ['bruno@exemplo.com', 'rafa@exemplo.com']) {
    const x = server.browser(); ok(await site(x, 'auth/register', { name: 'Impostor', email, password: 'impostor 1' }));
    assert.deepEqual(ok(await x.get('/api/staff/me')), { pending: 'login' });
    assert.equal((await post(x, 'auth/login', { login: email, password: 'impostor 1' })).status, 400);
    ok(await x.put('/api/me/consent', { consent: 'granted' }));
  }
  assert.deepEqual([ok(await owner.get(`/api/staff/clients/${id}`)).name, server.db((d) => d.prepare('SELECT user_id FROM clients WHERE id = ?').get(id).user_id)], ['Bruno Real', null]);
});

test('muitas tentativas são barradas, e usuário inexistente responde igual a senha errada', async () => {
  const x = server.browser(), y = server.browser();
  const a = await post(x, 'auth/login', { login: 'ninguem', password: 'senha errada' }), b = await post(y, 'auth/login', { login: 'ja1', password: 'senha errada' });
  assert.deepEqual([a.status, a.data.error], [b.status, b.data.error]);
  let last; for (let i = 0; i < 11; i++) last = await post(server.browser(), 'auth/login', { login: 'alvo', password: 'senha errada' });
  assert.equal(last.status, 429);
});

test('esqueceu a senha: um código novo no servidor abre outro primeiro acesso, e a senha antiga cai', async () => {
  code = 'outro-codigo-do-servidor-5678'; await server.restart();
  const x = server.browser(); assert.equal((await post(x, 'auth/first', { code: CODE })).status, 400);
  ok(await post(x, 'auth/password', { code, password: 'senha nova do dono' }));
  assert.deepEqual([(await owner.get('/api/staff/catalog')).status, ok(await x.get('/api/staff/me')).role], [401, 'owner']);
  await server.restart(); assert.equal((await post(server.browser(), 'auth/first', { code })).status, 400, 'também vale uma vez');
});

test('desligado, não existe; em produção, basta uma das duas formas de entrar', async () => {
  const demo = await demoServer({ LOCAL_LOGIN: 'true' });
  try { for (const p of ['/api/auth/login', '/api/auth/register', '/api/staff/auth/login', '/api/staff/auth/first', '/api/staff/auth/password']) assert.equal((await demo.browser().post(p, { email: 'a@b.com', login: 'a', password: '12345678', name: 'Ana', code: 'x' })).status, 404, p); } finally { await demo.stop(); }
  const env = { NODE_ENV: 'production', PUBLIC_URL: 'https://a.exemplo.com', TOKEN_ENCRYPTION_KEY: 'k'.repeat(40) };
  assert.deepEqual([(await tryStart(env)).started, (await tryStart({ ...env, LOCAL_LOGIN: 'true' })).started], [false, true]);
});
