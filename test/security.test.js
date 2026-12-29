// Autenticação, sessões separadas, permissões, isolamento entre estabelecimentos e auditoria.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
import { hotp, stepOf } from '../server/totp.js';
import { siteLogin, staffLogin, startServer } from './helpers.js';

let server;
before(async () => { server = await startServer(); });
after(() => server.stop());

const cookieOf = (b, name) => [...b.jar.values()].find((c) => c.name === name);

test('cookies: HttpOnly, SameSite e restritos por caminho; sessões do site e do painel são independentes', async () => {
  const consumer = await siteLogin(server, 'Ana Ribeiro');
  const site = cookieOf(consumer, 'nt_site');
  assert.ok(site.attrs.httponly && site.attrs.samesite === 'Lax' && site.path === '/');
  assert.ok(!('domain' in site.attrs), 'cookie só do host');

  const owner = await staffLogin(server, 'Marina Prado');
  const st = cookieOf(owner, 'nt_staff');
  assert.ok(st.attrs.httponly && st.attrs.samesite === 'Strict' && st.path === '/api/painel');
  assert.ok(!('domain' in st.attrs));

  // Sessão do site não abre o painel e vice-versa
  assert.equal((await consumer.get('/api/painel/me')).status, 401);
  const asSite = server.browser();
  asSite.jar.set('x', { name: 'nt_site', value: st.value, path: '/' });
  assert.equal((await asSite.get('/api/bookings/mine')).status, 401, 'token de equipe não vale como sessão pública');
});

test('consumidor comum não consegue entrar no painel', async () => {
  const b = server.browser();
  const cat = await b.get('/api/catalog');
  const ana = cat.data.auth.demoUsers.find((u) => u.name === 'Ana Ribeiro');
  const r = await b.post('/api/painel/auth/demo', { userId: ana.id });
  assert.equal(r.status, 403, 'conta sem vínculo com estabelecimento não ganha sessão de equipe');
  assert.ok(!cookieOf(b, 'nt_staff'));
});

test('logout e revogação encerram a sessão; token adulterado é recusado', async () => {
  const b = await staffLogin(server, 'Paulo Mendes');
  assert.equal((await b.get('/api/painel/me')).status, 200);
  const forged = server.browser();
  forged.jar.set('x', { name: 'nt_staff', value: cookieOf(b, 'nt_staff').value.slice(0, -2) + 'xx', path: '/api/painel' });
  assert.equal((await forged.get('/api/painel/me')).status, 401);

  const other = await staffLogin(server, 'Paulo Mendes');
  const r = await b.post('/api/painel/sessions/revoke-others');
  assert.ok(r.data.count >= 1);
  assert.equal((await other.get('/api/painel/me')).status, 401, 'outra sessão revogada');
  await b.post('/api/painel/auth/logout');
  assert.equal((await b.get('/api/painel/me')).status, 401);
});

test('sessão expira por inatividade', async () => {
  const b = await staffLogin(server, 'Júlia Reis');
  const db = new DatabaseSync(server.dbFile);
  db.prepare("UPDATE sessions SET last_seen = last_seen - idle_ms - 1000 WHERE kind = 'staff' AND user_id = (SELECT id FROM users WHERE name = 'Júlia Reis')").run();
  db.close();
  assert.equal((await b.get('/api/painel/me')).status, 401);
});

test('mutação de outra origem é recusada (CSRF)', async () => {
  const b = await staffLogin(server, 'Marina Prado');
  const r = await b.put('/api/painel/settings', { studioName: 'Hackeado' }, { origin: false, headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
});

test('host desconhecido é recusado', async () => {
  const status = (host) => new Promise((res, rej) => {
    request({ host: 'localhost', port: server.port, path: '/api/catalog', headers: { Host: host } }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej).end();
  });
  assert.equal(await status('evil.example'), 404);
  assert.equal(await status('inexistente.localhost'), 404, 'subdomínio de estabelecimento inexistente');
  assert.equal(await status('barbearia-sul.localhost'), 200, 'subdomínio de estabelecimento existente');
});

test('isolamento: equipe de um estabelecimento não acessa dados de outro', async () => {
  const sul = await staffLogin(server, 'Otávio Lins');
  const marina = await staffLogin(server, 'Marina Prado');
  const navClient = (await marina.get('/api/painel/clients?limit=1')).data.clients[0];
  const navBooking = (await marina.get('/api/painel/agenda?date=' + new Date().toISOString().slice(0, 10) + '&days=7')).data.bookings[0];
  assert.equal((await sul.get(`/api/painel/clients/${navClient.id}`)).status, 404);
  assert.equal((await sul.patch(`/api/painel/clients/${navClient.id}`, { notes: 'x' })).status, 404);
  assert.equal((await sul.post('/api/painel/crm/contacts', { clientId: navClient.id })).status, 404);
  if (navBooking) assert.equal((await sul.post(`/api/painel/bookings/${navBooking.id}/cancel`, {})).status, 404);
  assert.equal((await sul.put('/api/painel/services/corte', { price: 1 })).status, 404);
  assert.equal((await sul.put('/api/painel/commissions', { rules: [{ proId: 'rafael', serviceId: '*', percent: 99 }] })).status, 400);
  const list = (await sul.get('/api/painel/clients?limit=200')).data.clients;
  assert.ok(list.every((c) => !c.name.includes('Ana Ribeiro')), 'lista não vaza clientes do outro estabelecimento');
  // Trocar de estabelecimento na sessão exige vínculo
  assert.equal((await sul.post('/api/painel/session/establishment', { establishmentId: 'est_demo' })).status, 403);
});

test('permissões: recepção sem financeiro, profissional só a própria agenda', async () => {
  const rec = await staffLogin(server, 'Júlia Reis');
  const d = await rec.get('/api/painel/dashboard?pro=all');
  assert.equal(d.status, 200);
  assert.equal(d.data.finance, false);
  assert.equal(d.data.totals.revenue, null);
  assert.equal((await rec.put('/api/painel/commissions', { rules: [] })).status, 403);
  assert.equal((await rec.get('/api/painel/team')).status, 403);
  assert.equal((await rec.put('/api/painel/settings', { theme: 'light' })).status, 403);

  const rafa = await staffLogin(server, 'Rafael Duarte');
  const ag = await rafa.get('/api/painel/agenda?pro=leo');
  assert.ok(ag.data.pros.every((p) => p.id === 'rafael'), 'profissional não vê agenda dos colegas');
  const dash = await rafa.get('/api/painel/dashboard?pro=leo');
  assert.equal(dash.data.scope, 'rafael');
  const clients = (await rafa.get('/api/painel/clients?limit=200')).data.clients;
  const owner = await staffLogin(server, 'Marina Prado');
  const all = (await owner.get('/api/painel/clients?limit=200')).data.total;
  assert.ok(clients.length < all, 'profissional vê só clientes que atendeu');
  assert.equal((await rafa.get('/api/painel/crm/opportunities')).status, 403, 'CRM não faz parte do perfil padrão do profissional');
});

test('papéis: sem autoatribuição, sem conceder nível igual ou maior', async () => {
  const owner = await staffLogin(server, 'Marina Prado');
  const manager = await staffLogin(server, 'Paulo Mendes');
  const team = (await owner.get('/api/painel/team')).data;
  const me = team.members.find((m) => m.self);
  const paulo = team.members.find((m) => m.name === 'Paulo Mendes');
  const julia = team.members.find((m) => m.name === 'Júlia Reis');
  assert.equal((await owner.patch(`/api/painel/team/members/${me.userId}`, { role: 'manager' })).status, 403, 'não altera o próprio papel');
  assert.equal((await owner.patch(`/api/painel/team/members/${julia.userId}`, { role: 'owner' })).status, 403, 'não cria outro proprietário');
  assert.equal((await owner.patch(`/api/painel/team/members/${julia.userId}`, { permsAdd: ['staff.manage', 'finance.view'] })).status, 200);
  const j = (await owner.get('/api/painel/team')).data.members.find((m) => m.userId === julia.userId);
  assert.ok(j.perms.includes('finance.view') && !j.perms.includes('staff.manage'), 'staff.manage não é delegável');
  // Gerente não gerencia equipe nem se promove
  assert.equal((await manager.get('/api/painel/team')).status, 403);
  assert.equal((await manager.patch(`/api/painel/team/members/${paulo.userId}`, { role: 'owner' })).status, 403);
  assert.equal((await manager.post('/api/painel/team/invites', { email: 'x@y.com', role: 'manager' })).status, 403);
});

test('convite: link pessoal, uso único, preso ao e-mail', async () => {
  const owner = await staffLogin(server, 'Marina Prado');
  const inv = await owner.post('/api/painel/team/invites', { email: 'nova.recepcao@exemplo.com', role: 'receptionist' });
  assert.equal(inv.status, 200);
  const tok = inv.data.url.split('/convite/')[1];
  assert.equal((await owner.post('/api/painel/team/invites', { email: 'a@b.com', role: 'owner' })).status, 403, 'não convida outro proprietário');
  const preview = await server.browser().get(`/api/painel/invite/${tok}`);
  assert.equal(preview.status, 200);
  assert.ok(!preview.data.email.includes('nova.recepcao'), 'prévia não expõe o e-mail completo');
  const n = server.browser();
  assert.equal((await n.post('/api/painel/auth/demo-invite', { token: tok, name: 'Nova Recepção' })).status, 200);
  const me = await n.get('/api/painel/me');
  assert.equal(me.data.role, 'receptionist');
  assert.equal((await server.browser().post('/api/painel/auth/demo-invite', { token: tok })).status, 404, 'convite não é reutilizável');
  // Remoção derruba a sessão na hora
  await owner.del(`/api/painel/team/members/${me.data.user.id}`);
  assert.equal((await n.get('/api/painel/me')).status, 401);
});

test('MFA: exige o código, impede reutilização do mesmo código', async () => {
  const b = await staffLogin(server, 'Paulo Mendes');
  const setup = await b.post('/api/painel/mfa/setup');
  assert.equal(setup.status, 200);
  assert.ok(setup.data.uri.startsWith('otpauth://totp/'));
  const code = hotp(setup.data.secret, stepOf());
  assert.equal((await b.post('/api/painel/mfa/enable', { code: '000000' })).status, 400);
  assert.equal((await b.post('/api/painel/mfa/enable', { code })).status, 200);

  const again = await staffLogin(server, 'Paulo Mendes');
  const blocked = await again.get('/api/painel/dashboard');
  assert.equal(blocked.status, 401);
  assert.equal(blocked.data.code, 'mfa_required');
  assert.equal((await again.post('/api/painel/mfa/verify', { code })).status, 400, 'mesmo código não vale duas vezes');
  const next = hotp(setup.data.secret, stepOf() + 1);
  assert.equal((await again.post('/api/painel/mfa/verify', { code: next })).status, 200);
  assert.equal((await again.get('/api/painel/dashboard')).status, 200);
});

test('plataforma: acesso separado das contas dos estabelecimentos', async () => {
  const owner = await staffLogin(server, 'Marina Prado');
  assert.equal((await owner.get('/api/plataforma/establishments')).status, 401, 'cookie de equipe não vale na plataforma');
  const p = server.browser();
  assert.equal((await p.post('/api/plataforma/auth/demo')).status, 200);
  const list = await p.get('/api/plataforma/establishments');
  assert.equal(list.status, 200);
  assert.ok(list.data.establishments.length >= 2);
  assert.equal((await p.get('/api/painel/clients')).status, 401, 'administrador da plataforma não lê dados dos clientes');
  const created = await p.post('/api/plataforma/establishments', { slug: 'studio-norte', name: 'Studio Norte', ownerEmail: 'dona@norte.com' });
  assert.equal(created.status, 200);
  assert.ok(created.data.inviteUrl.includes('/convite/'));
  assert.equal((await p.post('/api/plataforma/establishments', { slug: 'painel', name: 'X', ownerEmail: 'a@b.com' })).status, 400, 'subdomínio reservado');
});

test('auditoria registra operações importantes', async () => {
  const owner = await staffLogin(server, 'Marina Prado');
  await owner.put('/api/painel/services/corte', { price: 65 });
  const log = await owner.get('/api/painel/audit');
  assert.ok(log.data.items.some((i) => i.action === 'service.updated' && i.details.priceTo === 65));
  assert.ok(log.data.items.some((i) => i.action === 'login'));
  const rec = await staffLogin(server, 'Júlia Reis');
  assert.equal((await rec.get('/api/painel/audit')).status, 403);
});
