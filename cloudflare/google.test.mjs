// Login com Google e Google Agenda no ambiente do Cloudflare, com um Google simulado: assinatura, PKCE, eventos e convivência com a senha.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeGoogle } from '../test/fake-google.js';
import { Browser, googleLogin, linkCalendar, until } from '../test/helpers.js';

const HOST = 'barber-shop.jaovitorccosta.workers.dev', PORT = 9100 + Math.floor(Math.random() * 90), CODE = 'codigo-de-teste-google-1', S = '/api/staff/';
let google, proc; const open = () => new Browser({ port: PORT }, { host: HOST }), ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
before(async () => {
  google = await startFakeGoogle();
  const vars = { ...google.env, NODE_ENV: 'test', TOKEN_ENCRYPTION_KEY: 'k'.repeat(40), FIRST_ACCESS_CODE: CODE };
  proc = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--inspector-port', String(PORT + 100), '--ip', '127.0.0.1', '--persist-to', mkdtempSync(join(tmpdir(), 'cfg-')), ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]), '--show-interactive-dev-session=false'], { cwd: import.meta.dirname, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', TZ: 'UTC' }, detached: true, stdio: 'ignore' });
  await until(() => fetch(`http://127.0.0.1:${PORT}/shared/tokens.css`).then((r) => r.ok, () => false), { ms: 30_000, what: 'wrangler' });
});
after(async () => { process.kill(-proc.pid, 'SIGTERM'); await google.stop(); });

test('Google e senha convivem; assinatura falsa é recusada; o agendamento aparece no Google Agenda do colaborador', async () => {
  const owner = open(); ok(await owner.post(`${S}auth/password`, { code: CODE, password: 'senha do dono' }));
  assert.equal(ok(await owner.get(`${S}integrations`)).google.enabled, true);
  assert.deepEqual((({ google: g, local }) => [g, local])(ok(await owner.get('/api/catalog')).auth), [true, true]);
  const cat = ok(await owner.post(`${S}categories`, { kind: 'service', name: 'Geral' })).id, svc = ok(await owner.post(`${S}services`, { name: 'Corte', categoryId: cat, price: 50, duration: 30 })).id;
  const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, ['09:00', '19:00']])), pro = ok(await owner.post(`${S}pros`, { name: 'Rafa', email: 'rafa@exemplo.com', hours, breaks: [], services: [svc] })).id;
  const rafa = open(); assert.match((await googleLogin(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' })).location, /google=ok/); assert.equal(ok(await rafa.get(`${S}me`)).role, 'professional');
  await linkCalendar(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' }); assert.equal(ok(await rafa.get(`${S}me`)).calendar.status, 'linked');
  assert.match((await googleLogin(google, open(), { email: 'estranho@exemplo.com', area: 'staff' })).location, /google=sem_acesso/);
  google.fail = { claims: { signature: 'errada' } }; assert.match((await googleLogin(google, open(), { email: 'ana@exemplo.com' })).location, /google=falhou/); google.reset();
  const ana = open(); assert.match((await googleLogin(google, ana, { email: 'ana@exemplo.com' })).location, /google=ok/);
  const start = ok(await ana.get(`/api/availability?pro=${pro}&service=${svc}`)).days[4].slots.find((x) => x.status === 'free').start, hold = ok(await ana.post('/api/holds', { proId: pro, serviceId: svc, start })), b = ok(await ana.post('/api/bookings', { holdId: hold.holdId, phone: '11988887777' }));
  const [ev] = await until(() => { const l = google.events('rafa@exemplo.com'); return l.length && l; }, { what: 'evento no Google' });
  assert.equal(Date.parse(ev.start.dateTime), start);
  ok(await ana.del(`/api/bookings/${b.id}`)); await until(() => google.events('rafa@exemplo.com').length === 0, { what: 'evento apagado' });
  const bia = open(); ok(await bia.post('/api/auth/register', { name: 'Bia', email: 'bia@exemplo.com', password: 'senha da bia' })); assert.equal(ok(await bia.get('/api/catalog')).me.name, 'Bia', 'a senha continua valendo');
});
