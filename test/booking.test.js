// Testes de ponta a ponta da trava de horários: sobe o servidor com um banco temporário
// e dispara requisições simultâneas de vários clientes para o mesmo horário.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const port = 5300 + Math.floor(Math.random() * 500);
const base = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'agenda-test-'));
let proc;

before(async () => {
  proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: { ...process.env, PORT: String(port), DB_FILE: join(dir, 'test.db'), DEMO_LOGIN: 'true', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((res) => proc.stdout.on('data', (d) => d.toString().includes('Navalha') && res()));
});
after(() => { proc.kill(); rmSync(dir, { recursive: true, force: true }); });

async function api(path, { method = 'GET', body, cookie } = {}) {
  const r = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, data: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
}

async function loginAll() {
  const { data } = await api('/api/catalog');
  const clients = data.auth.demoUsers;
  return Promise.all(clients.map(async (u) => ({ ...u, cookie: (await api('/api/auth/demo', { method: 'POST', body: { userId: u.id } })).cookie })));
}

async function firstFree(pro, service) {
  const { data } = await api(`/api/availability?pro=${pro}&service=${service}`);
  for (const d of data.days) for (const s of d.slots) if (s.status === 'free') return s;
  throw new Error('sem horário livre');
}

test('visitante anônimo vê preços mas não consegue reservar', async () => {
  const cat = await api('/api/catalog');
  assert.equal(cat.status, 200);
  assert.ok(cat.data.services.every((s) => typeof s.price === 'number'));
  const slot = await firstFree('rafael', 'corte');
  const r = await api('/api/holds', { method: 'POST', body: { proId: 'rafael', serviceId: 'corte', start: slot.start } });
  assert.equal(r.status, 401);
  assert.equal(r.data.code, 'login_required');
});

test('requisições simultâneas: só uma pessoa leva o horário', async () => {
  const users = await loginAll();
  const slot = await firstFree('rafael', 'combo');
  const results = await Promise.all(users.map((u) =>
    api('/api/holds', { method: 'POST', cookie: u.cookie, body: { proId: 'rafael', serviceId: 'combo', start: slot.start } })));
  const ok = results.filter((r) => r.status === 200);
  assert.equal(ok.length, 1, `esperava 1 vencedor, veio ${ok.length}`);
  assert.ok(results.filter((r) => r.status === 409).length === users.length - 1);

  // Quem perdeu vê o horário como "held"
  const loser = users[results.findIndex((r) => r.status !== 200)];
  const after = await api(`/api/availability?pro=rafael&service=combo`, { cookie: loser.cookie });
  const s = after.data.days.flatMap((d) => d.slots).find((x) => x.start === slot.start);
  assert.equal(s.status, 'held');
});

test('serviço sobreposto (duração diferente) também é bloqueado', async () => {
  const [a, b] = await loginAll();
  const slot = await firstFree('leo', 'combo'); // 75 min
  const r1 = await api('/api/holds', { method: 'POST', cookie: a.cookie, body: { proId: 'leo', serviceId: 'combo', start: slot.start } });
  assert.equal(r1.status, 200);
  // 30 min depois cai dentro dos 75 min do combo
  const r2 = await api('/api/holds', { method: 'POST', cookie: b.cookie, body: { proId: 'leo', serviceId: 'barba', start: slot.start + 30 * 60000 } });
  assert.equal(r2.status, 409);
});

test('confirmação converte a reserva e bloqueia o horário para sempre', async () => {
  const [a, b] = await loginAll();
  const slot = await firstFree('bia', 'flash');
  const hold = await api('/api/holds', { method: 'POST', cookie: a.cookie, body: { proId: 'bia', serviceId: 'flash', start: slot.start } });
  assert.equal(hold.status, 200);
  const [c1, c2] = await Promise.all([
    api('/api/bookings', { method: 'POST', cookie: a.cookie, body: { holdId: hold.data.holdId, phone: '(11) 91234-5678', name: 'Teste' } }),
    api('/api/bookings', { method: 'POST', cookie: a.cookie, body: { holdId: hold.data.holdId, phone: '(11) 91234-5678', name: 'Teste' } }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 410], 'a mesma reserva não pode virar dois agendamentos');
  const steal = await api('/api/holds', { method: 'POST', cookie: b.cookie, body: { proId: 'bia', serviceId: 'flash', start: slot.start } });
  assert.equal(steal.status, 409);
  // Cliente não pode confirmar reserva de outra pessoa
  const other = await api('/api/bookings', { method: 'POST', cookie: b.cookie, body: { holdId: hold.data.holdId, phone: '(11) 91234-5678' } });
  assert.equal(other.status, 410);
});

test('cancelar libera o horário', async () => {
  const [a, b] = await loginAll();
  const slot = await firstFree('caio', 'consulta');
  const hold = await api('/api/holds', { method: 'POST', cookie: a.cookie, body: { proId: 'caio', serviceId: 'consulta', start: slot.start } });
  const bk = await api('/api/bookings', { method: 'POST', cookie: a.cookie, body: { holdId: hold.data.holdId, phone: '(11) 91234-5678' } });
  assert.equal(bk.status, 200);
  assert.equal((await api(`/api/bookings/${bk.data.id}`, { method: 'DELETE', cookie: b.cookie })).status, 403);
  assert.equal((await api(`/api/bookings/${bk.data.id}`, { method: 'DELETE', cookie: a.cookie })).status, 200);
  const again = await api('/api/holds', { method: 'POST', cookie: b.cookie, body: { proId: 'caio', serviceId: 'consulta', start: slot.start } });
  assert.equal(again.status, 200);
});

test('painel: cliente bloqueado, admin vê projeção e comissões', async () => {
  const users = await loginAll();
  const client = users.find((u) => u.role === 'client');
  const admin = users.find((u) => u.role === 'admin');
  assert.equal((await api('/api/dashboard', { cookie: client.cookie })).status, 403);
  assert.equal((await api('/api/admin', { cookie: client.cookie })).status, 403);
  const d = await api('/api/dashboard?pro=all', { cookie: admin.cookie });
  assert.equal(d.status, 200);
  assert.equal(d.data.days.length, 7);
  assert.ok(d.data.totals.projected >= d.data.totals.revenue);
  assert.equal(d.data.commissions.length, 4);

  // Comissão muda e o painel recalcula
  const before = d.data.commissions.find((c) => c.proId === 'leo');
  await api('/api/admin/commissions', { method: 'PUT', cookie: admin.cookie, body: { rules: [{ proId: 'leo', serviceId: '*', percent: 10 }] } });
  const d2 = await api('/api/dashboard?pro=all', { cookie: admin.cookie });
  const now = d2.data.commissions.find((c) => c.proId === 'leo');
  if (before.revenue > 0) assert.ok(now.commission < before.commission);
});
