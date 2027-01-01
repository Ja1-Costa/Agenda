// Quem pode o quê, rota a rota. A tabela é conferida contra o próprio servidor: rota nova sem regra aqui quebra o teste.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { at, dayKey, demoServer, LEO, laterSlots, MIN, OWNER, phone, RAFAEL, RECEPTION, siteLogin, staffLogin, signedIn } from './helpers.js';

let server, owner, manager, reception, pro, consumer, anon;
before(async () => {
  server = await demoServer();
  owner = await staffLogin(server, OWNER); reception = await staffLogin(server, RECEPTION); pro = await staffLogin(server, RAFAEL); consumer = await siteLogin(server, 'Ana Ribeiro'); anon = server.browser();
  // A demonstração não traz gerente: cria a conta fictícia e libera o acesso pela própria API
  server.db((d) => d.prepare("INSERT INTO users (id, email, name, role, demo, created_at) VALUES ('u_gerente', 'gerente@demo.example', 'Gerente Teste', 'client', 1, 1)").run());
  assert.equal((await owner.post('/api/staff/access', { email: 'gerente@demo.example', role: 'manager' })).status, 200);
  manager = server.browser();
  assert.equal((await manager.post('/api/staff/auth/demo', { userId: 'u_gerente' })).status, 200);
});
after(() => server.stop());

const ALL = 'owner manager reception pro', ADMIN = 'owner manager', FRONT = 'owner manager reception', OWNER_ONLY = 'owner';
const RULES = {
  'POST mfa/verify': ALL, 'POST mfa/setup': ALL, 'POST mfa/enable': ALL, 'POST mfa/disable': ALL, 'GET sessions': ALL, 'POST password': ALL, 'POST access/:id/invite': OWNER_ONLY, 'POST pros/:id/invite': OWNER_ONLY, 'POST sessions/revoke-others': ALL,
  'POST calendar/connect': ALL, 'POST calendar/disconnect': ALL, 'GET stream': ALL, 'GET catalog': ALL,
  'GET dashboard': FRONT, 'GET finance': ADMIN, 'GET finance/hours': ADMIN, 'GET my/day': ALL, 'GET my/history': ALL, 'GET my/commissions': ALL,
  'GET agenda': ALL, 'GET slots': ALL, 'POST bookings': FRONT, 'GET bookings/pending': FRONT, 'POST bookings/close-all': ALL, 'PATCH bookings/:id': ALL, 'GET bookings/:id/sync': ALL, 'POST bookings/:id/sync': ALL, 'GET backup': ADMIN, 'POST backup': ADMIN, 'POST restore/ack': ADMIN, 'POST alerts/restore': FRONT, 'GET alerts': FRONT, 'POST alerts/ack': FRONT, 'POST bookings/:id/reschedule': ALL, 'POST bookings/:id/cancel': ALL, 'PUT bookings/:id/order': ALL, 'POST blocks': ALL, 'DELETE blocks/:id': ALL,
  'GET clients': FRONT, 'POST clients': FRONT, 'GET clients/:id': FRONT, 'PATCH clients/:id': FRONT, 'POST clients/:id/block': FRONT, 'POST clients/:id/reset': FRONT, 'POST clients/:id/erase': ADMIN, 'GET clients/duplicates': ADMIN, 'POST clients/:id/merge': ADMIN, 'POST clients/:id/distinct': ADMIN,
  'GET crm/returns': FRONT, 'POST crm/contacts': FRONT, 'POST crm/contacts/register': FRONT, 'POST crm/contacts/:id/open': FRONT, 'PATCH crm/contacts/:id': FRONT, 'GET crm/templates': ADMIN, 'PUT crm/templates/:id': ADMIN, 'PUT crm/rules': ADMIN,
  'GET waitlist': FRONT, 'POST waitlist': FRONT, 'DELETE waitlist/:id': FRONT,
  'GET categories': ADMIN, 'POST categories': ADMIN, 'PATCH categories/:id': ADMIN, 'POST services': ADMIN, 'PATCH services/:id': ADMIN, 'GET products': ADMIN, 'POST products': ADMIN, 'PATCH products/:id': ADMIN, 'GET pros': ADMIN, 'POST pros': ADMIN, 'PATCH pros/:id': ADMIN,
  'GET exports': OWNER_ONLY, 'PUT exports/plan': OWNER_ONLY, 'POST exports/now': OWNER_ONLY, 'GET exports/:id/file': OWNER_ONLY,
  'GET access': OWNER_ONLY, 'POST access': OWNER_ONLY, 'PATCH access/:id': OWNER_ONLY, 'PUT settings': ADMIN, 'GET integrations': ADMIN, 'POST media': ADMIN, 'GET audit': ADMIN,
};
const PUBLIC = ['GET me', 'GET auth/options', 'POST auth/demo', 'POST auth/logout', 'POST auth/login', 'POST auth/first', 'POST auth/password'];

test('a tabela cobre exatamente as rotas da equipe que existem no servidor', () => {
  const source = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const routes = [...source.matchAll(/^T\('(\w+)', '([^']+)'/gm)].map((m) => `${m[1]} ${m[2]}`);
  assert.ok(routes.length > 50);
  assert.deepEqual([...Object.keys(RULES), ...PUBLIC].sort(), routes.sort());
});

const call = async (b, key) => {
  const [method, path] = key.split(' '), url = `/api/staff/${path.replace(':id', 'inexistente')}`;
  if (path === 'stream') { const s = await b.open(url); s.close(); return s; }
  return b.req(url, { method, ...(method === 'GET' ? {} : { body: {} }) });
};

test('anônimo e consumidor: 401 em todas as rotas da equipe', async () => {
  // O consumidor tenta inclusive com o próprio token no lugar do cookie da equipe
  const forged = server.browser();
  forged.jar.set('x', { name: 'ag_staff', value: consumer.cookie('ag_site').value, path: '/' });
  for (const key of Object.keys(RULES)) for (const [who, b] of [['anônimo', anon], ['consumidor', consumer], ['token do site', forged]]) {
    const r = await call(b, key);
    assert.equal(r.status, 401, `${who} em ${key}`);
  }
  for (const b of [anon, consumer, forged]) assert.deepEqual((await b.get('/api/staff/me')).data, { pending: 'login' }, '"quem sou eu" não revela nada sem sessão');
});

test('cada papel só alcança o que é seu; o resto é 403', async () => {
  const who = { owner, manager, reception, pro };
  for (const [key, allowed] of Object.entries(RULES)) for (const [role, b] of Object.entries(who)) {
    const r = await call(b, key);
    if (allowed.split(' ').includes(role)) assert.ok(![401, 403].includes(r.status), `${role} deveria poder ${key} (veio ${r.status})`);
    else assert.equal(r.status, 403, `${role} não deveria poder ${key}`);
  }
});

test('recepção: agenda e clientes, sem nenhum valor do financeiro', async () => {
  const d = (await reception.get('/api/staff/dashboard')).data;
  assert.equal(d.finance, null);
  assert.ok((await owner.get('/api/staff/dashboard')).data.finance.realizedCount >= 0);
  const c = (await reception.get('/api/staff/clients?limit=5')).data.clients[0];
  assert.ok(!('revenue' in c) && !('ticket' in c));
  assert.ok('revenue' in (await owner.get('/api/staff/clients?limit=5')).data.clients[0]);
  const file = (await reception.get(`/api/staff/clients/${c.id}`)).data;
  assert.ok(!('revenue' in file) && file.history.every((h) => !('price' in h)));
});

test('colaborador: só a própria agenda, ficha e comissão', async () => {
  const agenda = (await pro.get('/api/staff/agenda?days=7&pro=leo')).data;
  assert.deepEqual([agenda.pros, agenda.bookings], [[], []], 'pedir a agenda do colega não devolve nada');
  const own = (await pro.get('/api/staff/agenda?days=7')).data;
  assert.ok(own.bookings.length && own.bookings.every((b) => b.proId === 'rafael') && own.pros.every((p) => p.id === 'rafael'));
  assert.equal((await pro.get('/api/staff/slots?pro=leo&service=padrao')).status, 403);
  assert.ok((await pro.get('/api/staff/my/history')).data.items.every((b) => b.proId === 'rafael'));

  const [start] = await laterSlots(anon, 'leo', 'padrao');
  const theirs = (await owner.post('/api/staff/bookings', { proId: 'leo', serviceId: 'padrao', start, name: 'Cliente do Léo', phone: phone() })).data;
  assert.equal((await pro.patch(`/api/staff/bookings/${theirs.id}`, { status: 'confirmed' })).status, 403);
  assert.equal((await pro.post(`/api/staff/bookings/${theirs.id}/cancel`)).status, 403, 'não cancela o do colega');
  assert.equal((await pro.get(`/api/staff/bookings/${theirs.id}/sync`)).status, 404);
  const [slot] = await laterSlots(anon, 'rafael', 'padrao'), own1 = (await owner.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start: slot, name: 'Cliente do Rafael', phone: phone() })).data;
  assert.equal((await pro.get(`/api/staff/bookings/${own1.id}/sync`)).status, 200, 'vê a situação no Google do que é dele');
  assert.equal((await pro.post(`/api/staff/bookings/${own1.id}/cancel`)).status, 200, 'cancela o da própria agenda');
  assert.ok((await laterSlots(anon, 'rafael', 'padrao')).includes(slot), 'e o horário volta a ficar livre');
  assert.equal((await pro.post('/api/staff/blocks', { proId: 'leo', start: start + 60 * MIN, end: start + 75 * MIN })).status, 403);
  const blk = (await owner.post('/api/staff/blocks', { proId: 'leo', start: at(20, '23:00'), end: at(20, '23:15') })).data.id;
  assert.equal((await pro.del(`/api/staff/blocks/${blk}`)).status, 403);
  // Na própria agenda pode bloquear e dar baixa
  const mine = await pro.post('/api/staff/blocks', { proId: 'rafael', start: at(20, '23:00'), end: at(20, '23:15'), reason: 'Dentista' });
  assert.equal(mine.status, 200);
  assert.equal((await pro.del(`/api/staff/blocks/${mine.data.id}`)).status, 200);
});

test('baixa em lote do colaborador não alcança os atendimentos dos colegas', async () => {
  const start = at(-1, '10:00');
  server.db((d) => { for (const p of ['rafael', 'leo']) d.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_name, start, end, price, created_at) VALUES (?, 'est', ?, 'padrao', 'Curto', 'X', ?, ?, 60, 1)`).run(`b_lote_${p}`, p, start, start + 45 * MIN); });
  const status = (p) => server.db((d) => d.prepare('SELECT status FROM bookings WHERE id = ?').get(`b_lote_${p}`).status);
  assert.ok((await pro.post('/api/staff/bookings/close-all')).data.count >= 1);
  assert.deepEqual([status('rafael'), status('leo')], ['completed', 'confirmed']);
});

test('acessos: só o proprietário libera; ninguém altera o próprio nem cria outro proprietário', async () => {
  const list = (await owner.get('/api/staff/access')).data.access;
  const me = list.find((a) => a.self), rec = list.find((a) => a.role === 'receptionist');
  assert.equal((await owner.patch(`/api/staff/access/${me.id}`, { role: 'manager' })).status, 403);
  for (const role of ['owner', 'professional', 'admin', null]) assert.equal((await owner.post('/api/staff/access', { email: 'x@exemplo.com', role })).status, 400, String(role));
  assert.equal((await owner.patch(`/api/staff/access/${rec.id}`, { role: 'owner' })).status, 400);
  assert.equal((await owner.post('/api/staff/access', { email: 'marina@demo.example', role: 'receptionist' })).status, 409, 'não rebaixa o proprietário');
  assert.equal((await manager.post('/api/staff/access', { email: 'amigo@exemplo.com', role: 'manager' })).status, 403);

  // Tirar o acesso derruba a sessão na hora; devolver exige novo login
  const session = await staffLogin(server, RECEPTION);
  assert.equal((await owner.patch(`/api/staff/access/${rec.id}`, { active: false })).status, 200);
  assert.equal(await signedIn(session), false);
  await assert.rejects(staffLogin(server, RECEPTION));
  assert.equal((await owner.patch(`/api/staff/access/${rec.id}`, { active: true })).status, 200);
  assert.equal(await signedIn(session), false);
  reception = await staffLogin(server, RECEPTION);
});

test('campo que não existe no esquema é ignorado: ninguém ganha permissão por parâmetro extra', async () => {
  const leo = await staffLogin(server, LEO);
  const before = (await leo.get('/api/staff/me')).data.perms;
  await owner.patch('/api/staff/pros/leo', { title: 'Atendente', role: 'owner', perms_add: ['finance.view'], establishment_id: 'outro', id: 'zzz' });
  assert.deepEqual((await leo.get('/api/staff/me')).data.perms, before);
  assert.ok((await owner.get('/api/staff/pros')).data.pros.some((p) => p.id === 'leo'));
  const b = await siteLogin(server, 'Bruno Almeida'), [start] = await laterSlots(b, 'rafael', 'padrao', 4);
  const h = (await b.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start, price: 1, user_id: 'x' })).data;
  assert.equal(h.price, 60, 'o preço vem do cadastro, não do navegador');
  assert.equal((await b.post('/api/bookings', { holdId: h.holdId, phone: phone(), price: 1, status: 'completed', client_id: 'x' })).data.price, 60);
  assert.ok(dayKey(start));
});
