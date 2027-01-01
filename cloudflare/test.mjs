// O mesmo uso, passo a passo, no servidor original (Node) e no ambiente do Cloudflare: as respostas precisam ser iguais.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Browser, startServer, until } from '../test/helpers.js';

const HOST = 'barber-shop.jaovitorccosta.workers.dev', CODE = 'codigo-de-teste-0123456789', KEY = 'k'.repeat(40);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const dir = mkdtempSync(join(tmpdir(), 'cf-')), PORT = 8800 + Math.floor(Math.random() * 90);
let node, cf, proc;
async function wrangler() {
  proc = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', dir, '--var', `TOKEN_ENCRYPTION_KEY:${KEY}`, '--var', `FIRST_ACCESS_CODE:${CODE}`, '--show-interactive-dev-session=false'], { cwd: import.meta.dirname, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', TZ: 'UTC' }, detached: true });
  let out = ''; proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/shared/tokens.css`)).ok) return () => out; } catch { /* ainda subindo */ } await new Promise((k) => { setTimeout(k, 200); }); }
  throw new Error(`o wrangler não subiu:\n${out.slice(-2000)}`);
}
const halt = () => new Promise((ok) => { proc.once('exit', ok); process.kill(-proc.pid, 'SIGTERM'); });
let log = () => '';
before(async () => {
  log = await wrangler();
  cf = { name: 'Cloudflare', browser: () => new Browser({ port: PORT }, { host: HOST }) };
  const s = await startServer({ NODE_ENV: 'production', PLATFORM: 'cloudflare', LOCAL_LOGIN: 'true', OWNER_EMAILS: 'Ja1', FIRST_ACCESS_CODE: CODE, ESTABLISHMENT_NAME: 'Barber Shop', PUBLIC_URL: `https://${HOST}`, TOKEN_ENCRYPTION_KEY: KEY, TRUST_PROXY: 'cloudflare', TIMEZONE: 'America/Sao_Paulo' });
  node = { name: 'Node', browser: () => s.browser({ host: HOST }), stop: () => s.stop() };
});
after(async () => { await halt(); await node?.stop(); });

/** Troca o que é sorteado ou depende do relógio (ids, links, momentos) por nomes estáveis. */
function plain() {
  const seen = new Map();
  const id = (s) => { if (!seen.has(s)) seen.set(s, `#${seen.size + 1}`); return seen.get(s); };
  // A ordem dos serviços de um colaborador segue os ids, que são sorteados
  const walk = (x, k) => (Array.isArray(x) ? (k === 'services' && typeof x[0] === 'string' ? x.map((y) => walk(y, k)).sort() : x.map((y) => walk(y, k))) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([a, b]) => [a, walk(b, a)]))
    : typeof x === 'string' && /^[a-z]{1,3}_[\w-]{12}$|^[0-9a-f]{12}$/.test(x) ? id(x) : typeof x === 'string' && /acesso=|\?r=/.test(x) ? x.replace(/(acesso=|r=)[\w%-]+/, '$1*')
      : typeof x === 'string' && /^\/media\//.test(x) ? '/media/*' : ['expiresAt', 'lastSeen', 'lastLoginAt', 'createdAt', 'created_at', 'at', 'lastContact', 'until', 'userAgent', 'ip', 'signature'].includes(k) ? (x === null ? null : '*') : x);
  return walk;
}
async function story(where) {
  const steps = [], walk = plain(), note = (name, r) => { steps.push([name, r.status, walk(r.data)]); return r.data; };
  const owner = where.browser(), ana = where.browser(), rafa = where.browser(), S = '/api/staff/';
  note('catálogo vazio', await ana.get('/api/catalog'));
  note('senha curta', await owner.post(`${S}auth/password`, { code: CODE, password: 'abc' }));
  note('primeiro acesso', await owner.post(`${S}auth/first`, { code: CODE }));
  note('define a senha', await owner.post(`${S}auth/password`, { code: CODE, password: 'senha do dono' }));
  note('código gasto', await where.browser().post(`${S}auth/first`, { code: CODE }));
  note('eu', await owner.get(`${S}me`)); note('início', await owner.get(`${S}dashboard`));
  const cat = note('categoria', await owner.post(`${S}categories`, { kind: 'service', name: 'Cortes' })).id;
  const corte = note('serviço', await owner.post(`${S}services`, { name: 'Corte ç ã 💈', categoryId: cat, price: 49.9, duration: 45, expectedDays: 21 })).id;
  const longo = note('serviço longo', await owner.post(`${S}services`, { name: 'Completo', categoryId: cat, price: 100, duration: 90 })).id;
  note('preço inválido', await owner.post(`${S}services`, { name: 'X', categoryId: cat, price: -1, duration: 45 }));
  note('produto', await owner.post(`${S}products`, { name: 'Pomada', price: 35 }));
  const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((w) => [w, ['09:00', '19:00']]));
  const pro = note('colaborador', await owner.post(`${S}pros`, { name: 'Rafa', email: 'rafa@exemplo.com', hours, breaks: [['12:00', '13:00']], services: [corte, longo], commission: 40 })).id;
  const leo = note('outro', await owner.post(`${S}pros`, { name: 'Léo', hours, breaks: [], services: [corte] })).id;
  const up = await owner.req(`${S}media`, { method: 'POST', body: png, headers: { 'Content-Type': 'image/png' } }); note('foto', up);
  note('identidade', await owner.put(`${S}settings`, { logo: up.data.id, brandColor: '#1d6b4f', headline: 'Bem-vindo' }));
  const img = await ana.get(`/media/${up.data.id}`); steps.push(['imagem', img.status, img.headers['content-type'], img.buffer.equals(png)]);
  const css = await ana.get('/brand.css'); steps.push(['cor', css.status, css.data.includes('#1d6b4f')]); note('instalação', await ana.get('/manifest-site.webmanifest'));
  note('cliente vê tudo', await ana.get('/api/catalog'));
  note('conta', await ana.post('/api/auth/register', { name: 'Ana Lima', email: 'ana@exemplo.com', password: 'senha da ana' }));
  const days = note('horários', await ana.get(`/api/availability?pro=${pro}&service=${corte}`)).days, free = (n, k = 0) => days[n].slots.filter((s) => s.status === 'free')[k].start;
  const hold = note('reserva', await ana.post('/api/holds', { proId: pro, serviceId: corte, start: free(2) }));
  const bk = note('confirma', await ana.post('/api/bookings', { holdId: hold.holdId, phone: '(11) 98888-7777', consent: true, notes: 'olá' }));
  const h2 = note('remarcar', await ana.post('/api/holds', { proId: pro, serviceId: corte, start: free(3, 2), rescheduleOf: bk.id })); note('troca', await ana.post('/api/bookings', { holdId: h2.holdId, phone: '(11) 98888-7777' }));
  note('meus horários', await ana.get('/api/bookings')); note('agenda', await owner.get(`${S}agenda?days=7`)); note('próximos', await owner.get(`${S}dashboard`));
  note('balcão', await owner.post(`${S}bookings`, { proId: leo, serviceId: corte, start: free(4), name: 'Bruno', phone: '11977776666', channel: 'presencial' }));
  note('bloqueio', await owner.post(`${S}blocks`, { proId: leo, start: free(5), end: free(5) + 3600_000, reason: 'Curso' }));
  // Passado: baixa, comissão, financeiro, CRM e a ocupação por horário (é onde o fuso aparece)
  const past = days[0].date, d = new Date(`${past}T10:00:00-03:00`).getTime() - 2 * 86400_000;
  const done = note('ontem', await owner.post(`${S}bookings`, { proId: pro, serviceId: longo, start: d, name: 'Caio Souza', phone: '11966665555', channel: 'telefone' }));
  note('baixa', await owner.patch(`${S}bookings/${done.id}`, { status: 'completed' }));
  for (const p of ['finance?period=month', 'finance?period=week', `finance/hours?period=week&date=${new Date(d).toISOString().slice(0, 10)}`, 'finance/hours?period=month', 'clients', 'crm/returns?cls=overdue', 'crm/returns?cls=due_soon', 'crm/templates', 'waitlist', 'alerts', 'access', 'pros', 'products', 'categories', 'integrations', 'clients/duplicates']) note(p, await owner.get(S + p));
  const clients = (await owner.get(`${S}clients?q=caio`)).data.clients; note('busca', { status: 200, data: clients }); note('ficha', await owner.get(`${S}clients/${clients[0].id}`));
  note('autoriza', await owner.patch(`${S}clients/${clients[0].id}`, { consent: 'granted', notes: 'x'.repeat(500) }));
  const c = note('contato', await owner.post(`${S}crm/contacts`, { clientId: clients[0].id })); note('abre', await owner.post(`${S}crm/contacts/${c.interactionId}/open`, { message: 'Olá!' })); note('resultado', await owner.patch(`${S}crm/contacts/${c.interactionId}`, { status: 'contacted' }));
  note('carência', await owner.post(`${S}crm/contacts`, { clientId: clients[0].id }));
  note('espera', await ana.post('/api/waitlist', { proId: pro, serviceId: corte, dateFrom: days[3].date, dateTo: days[6].date, phone: '11988887777' }));
  const inv = note('link do colaborador', await owner.post(`${S}pros/${pro}/invite`)); note('senha do colaborador', await rafa.post(`${S}auth/password`, { code: new URL(inv.url).searchParams.get('acesso'), password: 'senha do rafa' }));
  note('dia dele', await rafa.get(`${S}my/day`)); note('comissões dele', await rafa.get(`${S}my/commissions`)); note('proibido', await rafa.get(`${S}finance`));
  note('cancela', await ana.del(`/api/bookings/${bk.id}`)); note('livre de novo', await ana.get(`/api/availability?pro=${pro}&service=${corte}`)); note('vaga avisada', await owner.get(`${S}waitlist`));
  note('duas etapas', { status: (await owner.post(`${S}mfa/setup`)).status, data: null }); note('código errado', await owner.post(`${S}mfa/enable`, { code: '000000' }));
  note('atividades', { status: 200, data: (await owner.get(`${S}audit`)).data.items.map((i) => [i.action, i.actor_name]) });
  note('rota inexistente', await owner.get('/api/nada')); note('corpo inválido', await owner.post(`${S}services`, '{ruim')); note('origem', await owner.post(`${S}categories`, {}, { headers: { Origin: 'https://outro.com' } }));
  note('saúde', await ana.get('/healthz')); note('sai', await owner.post(`${S}auth/logout`)); note('fora', await owner.get(`${S}me`));
  return steps;
}

test('as mesmas respostas do servidor original, do banco vazio ao cancelamento', async () => {
  const [a, b] = await Promise.all([story(node), story(cf)]);
  assert.equal(b.length, a.length);
  for (const list of [a, b]) for (const x of list) if (x[2] && typeof x[2] === 'object' && 'backup' in x[2]) delete x[2].backup; // lá o backup é do próprio Cloudflare
  const wrong = a.map((x, i) => [x, b[i]]).filter(([x, y]) => { try { assert.deepEqual(y, x); return false; } catch { return true; } });
  if (process.env.SHOW) for (const [x, y] of wrong.slice(0, 8)) console.log('≠', x[0], '\n  node', JSON.stringify(x.slice(1)).slice(0, 500), '\n  cf  ', JSON.stringify(y.slice(1)).slice(0, 500));
  assert.deepEqual(wrong.map(([x]) => x[0]), []);
  assert.ok(a.length > 60); assert.ok(a.filter((x) => x[1] >= 500).length === 0);
});

test('doze pessoas no mesmo horário ao mesmo tempo: só uma consegue', async () => {
  const cat = (await cf.browser().get('/api/catalog')).data, svc = cat.services[0].id, pro = cat.pros[0].id, days = (await cf.browser().get(`/api/availability?pro=${pro}&service=${svc}`)).data.days, start = days[8].slots.find((s) => s.status === 'free').start;
  const people = []; for (let i = 0; i < 12; i++) { const b = cf.browser(); assert.equal((await b.post('/api/auth/register', { name: `P ${i}`, email: `p${i}@exemplo.com`, password: 'senha 12345' })).status, 200); people.push(b); }
  const r = await Promise.all(people.map((b) => b.post('/api/holds', { proId: pro, serviceId: svc, start })));
  assert.equal(r.filter((x) => x.status === 200).length, 1); assert.ok(r.every((x) => x.status === 200 || x.data.code === 'slot_taken'), JSON.stringify(r.map((x) => x.data)));
});

test('avisos em tempo real chegam, e as telas saem com os cabeçalhos de segurança', async () => {
  const b = cf.browser(), s = await b.open('/api/stream'), owner = cf.browser(); assert.match(s.headers['content-type'], /event-stream/);
  assert.equal((await owner.post('/api/staff/auth/login', { login: 'ja1', password: 'senha do dono' })).status, 200);
  await owner.post('/api/staff/products', { name: 'Óleo', price: 20 }); for (let i = 0; i < 40 && !s.text().includes('catalog'); i++) await new Promise((k) => { setTimeout(k, 50); });
  assert.match(s.text(), /"type":"catalog"/); s.close();
  for (const p of ['/', '/admin/']) { const r = await b.get(p); assert.equal(r.status, 200); assert.match(r.headers['content-security-policy'], /default-src 'self'/); assert.equal(r.headers['x-frame-options'], 'DENY'); }
  for (const [p, st] of [['/admin/app.js', 200], ['/shared/inter.woff2', 200], ['/server/index.js', 404], ['/nada', 404], ['/api/staff/clients', 401]]) assert.equal((await b.get(p)).status, st, p);
});

test('backup em planilha: baixa na hora, e o programado sai pelo relógio do Cloudflare, sem ninguém no site', async () => {
  const owner = cf.browser(), ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }; ok(await owner.post('/api/staff/auth/login', { login: 'Ja1', password: 'senha do dono' }));
  const a = ok(await owner.get('/api/staff/exports')); assert.equal(a.plan.every, 'off');
  const x = await owner.post('/api/staff/exports/now'); assert.equal(x.status, 200); assert.equal(x.buffer.subarray(0, 2).toString(), 'PK');
  ok(await owner.put('/api/staff/exports/plan', { every: 'daily', hour: 6 })); await new Promise((r) => { setTimeout(r, 16_000); });
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/cdn-cgi/handler/scheduled`)).status, 200);
  const list = await until(async () => { const r = ok(await owner.get('/api/staff/exports')); return r.files.length && r; }, { what: 'cópia programada' });
  assert.ok(list.plan.nextAt > Date.now()); assert.equal(new Date(list.plan.nextAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }), '06:00');
  const f = await owner.get(`/api/staff/exports/${list.files[0].id}/file`); assert.deepEqual([f.status, f.buffer.length], [200, list.files[0].bytes]);
});

test('sem conta: marca só com nome e contato, guarda na agenda do celular, para no teto e vê o motivo do cancelamento', async () => {
  const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }, b = cf.browser(), owner = cf.browser(); ok(await owner.post('/api/staff/auth/login', { login: 'Ja1', password: 'senha do dono' }));
  ok(await b.post('/api/auth/guest', { name: 'Lia', contact: '11955554444' })); const { services, pros } = (await b.get('/api/catalog')).data, ids = [];
  const book = async () => { const s = ok(await b.get(`/api/availability?pro=${pros[0].id}&service=${services[0].id}`)).days[10].slots.find((x) => x.status === 'free').start, h = await b.post('/api/holds', { proId: pros[0].id, serviceId: services[0].id, start: s }); return h.status === 200 ? b.post('/api/bookings', { holdId: h.data.holdId }) : h; };
  const cafe = ok(await owner.post('/api/staff/products', { name: 'Cafezinho', price: 5 })).id; for (let i = 0; i < 3; i++) ids.push(ok(await book()).id);
  assert.deepEqual(ok(await b.put(`/api/bookings/${ids[0]}/order`, { items: [{ id: cafe, qty: 2, price: 5 }] })).items, [{ id: cafe, name: 'Cafezinho', price: 5, qty: 2 }]); assert.equal((await book()).data.code, 'too_many');
  assert.match((await b.get(`/api/bookings/${ids[0]}/agenda.ics`)).buffer.toString(), /TRIGGER:-PT2H/); ok(await owner.post(`/api/staff/bookings/${ids[0]}/cancel`, { reason: 'Imprevisto' }));
  assert.equal(ok(await b.get('/api/bookings')).bookings.find((x) => x.id === ids[0]).reason, 'Imprevisto'); ok(await b.del('/api/me')); assert.equal((await b.get('/api/bookings')).status, 401);
});

test('reiniciar não perde dados nem desconecta ninguém', async () => {
  const b = cf.browser(); await b.post('/api/staff/auth/login', { login: 'Ja1', password: 'senha do dono' });
  const before_ = (await b.get('/api/staff/clients')).data.total; await new Promise((k) => { setTimeout(k, 500); });
  await halt(); log = await wrangler();
  const r = await b.get('/api/staff/clients'); assert.deepEqual([r.status, r.data.total], [200, before_]);
  assert.equal((await cf.browser().post('/api/staff/auth/first', { code: CODE })).status, 400, 'o código inicial não volta a valer');
});
