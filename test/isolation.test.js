// Isolamento entre estabelecimentos: cada um é uma instância com o próprio banco. Aqui, dois no ar ao mesmo tempo, com o MESMO
// Google, os mesmos e-mails e identificadores válidos de um sendo usados contra o outro.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, phone, realServer } from './helpers.js';

let google, A, B, idsA;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const steal = (from, to) => { const thief = to.browser(); for (const [k, v] of from.jar) thief.jar.set(k, v); return thief; };
before(async () => {
  google = await startFakeGoogle();
  [A, B] = await Promise.all([realServer(google), realServer(google)]);
  const ana = await enter(A.server, google, 'ana@exemplo.com'), [s] = await laterSlots(ana, A.rafa, A.curto, 3);
  const bk = await bookOnSite(ana, A.rafa, A.curto, s);
  const client = ok(await A.owner.post('/api/staff/clients', { name: 'Só do A', phone: phone(), consent: 'granted' })).id;
  const contact = ok(await A.owner.post('/api/staff/crm/contacts', { clientId: client })).interactionId;
  idsA = { ana, bk, client, contact, slot: s };
});
after(async () => { await A.server.stop(); await B.server.stop(); await google.stop(); });

test('sessão de um estabelecimento não vale em outro: consumidor, proprietário e equipe', async () => {
  for (const [who, path] of [[A.owner, '/api/staff/finance'], [A.owner, '/api/staff/stream'], [idsA.ana, '/api/bookings']]) {
    assert.equal((await steal(who, B.server).get(path)).status, 401, path);
  }
  assert.deepEqual((await steal(A.owner, B.server).get('/api/staff/me')).data, { pending: 'login' });
  assert.equal((await steal(idsA.ana, B.server).get('/api/catalog')).data.me, null);
});

test('identificadores válidos do A não existem para o proprietário do B, em nenhuma área', async () => {
  const o = B.owner, { client, contact, bk } = idsA;
  const tries = [
    ['get', `/api/staff/clients/${client}`], ['patch', `/api/staff/clients/${client}`, { name: 'Invadido' }], ['post', `/api/staff/clients/${client}/merge`, { otherId: client }],
    ['post', '/api/staff/crm/contacts', { clientId: client }], ['patch', `/api/staff/crm/contacts/${contact}`, { status: 'contacted' }], ['post', `/api/staff/crm/contacts/${contact}/open`, { message: 'Oi' }],
    ['patch', `/api/staff/bookings/${bk.id}`, { status: 'completed' }], ['post', `/api/staff/bookings/${bk.id}/cancel`, {}], ['post', `/api/staff/bookings/${bk.id}/reschedule`, { start: idsA.slot }],
    ['patch', `/api/staff/pros/${A.rafa}`, { commission: 90 }], ['patch', `/api/staff/services/${A.curto}`, { price: 1 }],
    ['post', '/api/staff/waitlist', { clientId: client, serviceId: B.curto, dateFrom: '2030-01-01', dateTo: '2030-01-02' }],
  ];
  for (const [m, path, body] of tries) assert.equal((await o[m](path, body)).status, 404, `${m} ${path}`);
  for (const path of ['clients', 'crm/returns?cls=overdue', 'agenda', 'waitlist', 'audit', 'access', 'finance', 'dashboard', 'pros']) assert.ok(!JSON.stringify(ok(await o.get(`/api/staff/${path}`))).includes('Só do A') , path);
  assert.equal((ok(await A.owner.get(`/api/staff/clients/${client}`))).name, 'Só do A', 'nada mudou no A');
});

test('parâmetros extras com o nome do estabelecimento não mudam nada; os dois agendam o mesmo instante sem se afetar', async () => {
  for (const q of ['est=outro', 'establishment_id=est_default', 'tenant=a']) assert.equal(ok(await B.owner.get(`/api/staff/clients?${q}`)).total, 0);
  const made = ok(await B.owner.post('/api/staff/clients', { name: 'Do B', establishment_id: 'outro', establishmentId: 'outro' }));
  assert.equal(B.server.db((d) => d.prepare('SELECT establishment_id AS e FROM clients WHERE id = ?').get(made.id).e), B.server.db((d) => d.prepare('SELECT id FROM establishments').get().id));
  const ana = await enter(B.server, google, 'ana@exemplo.com');
  assert.equal(ok(await ana.get('/api/bookings')).bookings.length, 0, 'a mesma conta Google não leva histórico de um para o outro');
  assert.equal((await bookOnSite(ana, B.rafa, B.curto, idsA.slot)).status, 'confirmed');
});

test('quem perde o acesso em um continua no outro, e só perde onde foi retirado', async () => {
  for (const s of [A, B]) ok(await s.owner.post('/api/staff/access', { email: 'gerente@exemplo.com', role: 'manager' }));
  const [ga, gb] = [await enter(A.server, google, 'gerente@exemplo.com', 'staff'), await enter(B.server, google, 'gerente@exemplo.com', 'staff')];
  const entry = ok(await A.owner.get('/api/staff/access')).access?.find((x) => x.email === 'gerente@exemplo.com') || ok(await A.owner.get('/api/staff/access')).items?.find((x) => x.email === 'gerente@exemplo.com');
  ok(await A.owner.patch(`/api/staff/access/${entry.id}`, { active: false }));
  assert.equal((await ga.get('/api/staff/clients')).status, 401);
  assert.equal((await gb.get('/api/staff/clients')).status, 200);
});

test('limite de requisições atrás da Cloudflare: por visitante, não pelo endereço do proxy', async () => {
  const { startServer } = await import('./helpers.js');
  const s = await startServer({ TRUST_PROXY: 'cloudflare' });
  try {
    const hit = (ip) => new Promise((done) => { import('node:http').then(({ request }) => { const r = request({ port: s.port, path: '/api/catalog', headers: { host: `localhost:${s.port}`, 'cf-connecting-ip': ip, 'x-forwarded-for': `${ip}, 172.70.0.1` } }, (x) => { x.resume(); x.on('end', () => done(x.statusCode)); }); r.end(); }); });
    const many = await Promise.all(Array.from({ length: 920 }, () => hit('203.0.113.7')));
    assert.ok(many.includes(429));
    assert.equal(await hit('203.0.113.8'), 200, 'outro visitante não paga pelo excesso do primeiro');
  } finally { await s.stop(); }
});
