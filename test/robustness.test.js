// Nenhuma requisição, por pior que seja, derruba o processo ou vira erro 500.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { demoServer, laterSlots, OWNER, RAFAEL, staffLogin, visitor } from './helpers.js';

let server, owner, client;
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); client = await visitor(server); });
after(() => server.stop()); // stop() falha se o servidor registrou qualquer erro interno

const is4xx = (r, what) => assert.ok(r.status >= 400 && r.status < 500, `${what}: esperava 4xx, veio ${r.status} ${JSON.stringify(r.data ?? r.text).slice(0, 200)}`);
const http = (path, { method = 'GET', headers = '', body = '', host = `localhost:${server.port}` } = {}) => server.raw(`${method} ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n${headers}\r\n${body}`);
const healthy = async (what) => { assert.ok(server.alive(), `o processo caiu depois de: ${what}`); assert.equal((await client.get('/healthz')).status, 200, what); };

test('endereços malformados recebem 400 e o processo continua no ar', async () => {
  for (const path of ['http://[', 'http://', '*', 'lixo', '/%', '/%E0%A4%A', '/%00', '/api/%', '/api/staff/clients/%ff', '/auth/google/callback/%c3%28']) {
    const r = await http(path);
    assert.equal(r.status, 400, path);
    await healthy(path);
  }
  for (const path of ['//', '///', '//evil.example/x', '/..%2f..%2fserver%2findex.js', '/\\..\\', '/?%', '/auth/google/callback?state=%', '/api/ref?r=%', '/media/', '/media/..%2f..%2fdata', `/${'a'.repeat(7000)}`, '/api/availability', '/api/availability?pro=%&service[]=1']) {
    const r = await http(path);
    assert.ok(r.status && r.status < 500, `${path} → ${r.status}`);
    await healthy(path);
  }
});

test('protocolo quebrado: 4xx ou conexão encerrada, nunca queda', async () => {
  for (const text of ['\r\n\r\n', 'LIXO\r\n\r\n', 'GET / HTTP/9.9\r\n\r\n', 'GET /\r\n\r\n', '\x16\x03\x01\x02\x00', `GET / HTTP/1.1\r\nHost: a\r\nX: ${'a'.repeat(40_000)}\r\n\r\n`, 'POST /api/holds HTTP/1.1\r\nHost: a\r\nContent-Length: abc\r\n\r\n']) {
    const r = await server.raw(text, { wait: 700 });
    assert.ok(r.status === null || (r.status >= 400 && r.status < 500), `${JSON.stringify(text.slice(0, 40))} → ${r.status}`);
    await healthy(text.slice(0, 40));
  }
  // Cliente que desiste no meio do envio
  await server.raw(`POST /api/auth/demo HTTP/1.1\r\nHost: localhost:${server.port}\r\nContent-Length: 1000\r\n\r\n{"name":`, { wait: 200 });
  await healthy('corpo interrompido');
});

test('o código do servidor não é servido como arquivo', async () => {
  for (const path of ['/shared/%2e%2e/%2e%2e/server/index.js', '/shared/..%2f..%2fserver/config.js', '/icons/..%2f..%2fpackage.json', '/site/..%2f..%2f.env.example', '/admin/..%2f..%2fserver/db.js', '/shared/../../package.json']) {
    const r = await http(path);
    assert.ok(r.status !== 200 || !/import |"scripts"|PUBLIC_URL|GOOGLE_CLIENT/.test(r.text), path);
    assert.notEqual(r.status, 500, path);
  }
});

test('cookies inválidos são ignorados', async () => {
  for (const cookie of ['x=%', 'ag_site=%', 'ag_staff=%E0%A4%A', '=;;;=', 'ag_site', `ag_site=${'a'.repeat(6000)}`, '__proto__=x; constructor=y']) {
    assert.equal((await http('/api/catalog', { headers: `Cookie: ${cookie}\r\n` })).status, 200, cookie.slice(0, 40));
    assert.equal((await http('/api/bookings', { headers: `Cookie: ${cookie}\r\n` })).status, 401, cookie.slice(0, 40));
    assert.equal((await http('/api/staff/sessions', { headers: `Cookie: ${cookie}\r\n` })).status, 401, cookie.slice(0, 40));
  }
  await healthy('cookies');
});

test('corpos que não são objeto JSON: 400 em todas as rotas de escrita', async () => {
  const site = [['POST', '/api/holds'], ['POST', '/api/bookings'], ['POST', '/api/waitlist'], ['PUT', '/api/me/consent'], ['POST', '/api/auth/demo'], ['POST', '/api/me/calendar/connect']];
  const staff = [['POST', '/api/staff/bookings'], ['PATCH', '/api/staff/bookings/x'], ['POST', '/api/staff/clients'], ['POST', '/api/staff/services'], ['PATCH', '/api/staff/pros/rafael'], ['PUT', '/api/staff/settings'], ['POST', '/api/staff/mfa/enable'], ['POST', '/api/staff/crm/contacts'], ['POST', '/api/staff/auth/demo']];
  for (const [b, list] of [[client, site], [owner, staff]]) for (const [method, path] of list) for (const body of ['null', '[]', '"x"', '1', 'true', '{', 'lixo', '\xff\xfe']) {
    const r = await b.req(path, { method, body });
    assert.equal(r.status, 400, `${method} ${path} com ${body} → ${r.status}`);
    assert.equal(r.data.code, 'invalid_body');
  }
  await healthy('corpos inválidos');
});

test('corpo acima de 64 KB: 413, com ou sem Content-Length honesto', async () => {
  const r = await client.post('/api/holds', { proId: 'a'.repeat(70_000) });
  assert.equal(r.status, 413);
  const chunk = 'a'.repeat(32_768);
  const chunked = await http('/api/auth/demo', { method: 'POST', headers: `Origin: http://localhost:${server.port}\r\nTransfer-Encoding: chunked\r\n`, body: `${`8000\r\n${chunk}\r\n`.repeat(4)}0\r\n\r\n` });
  assert.ok(chunked.status === 413 || chunked.status === null, `chunked → ${chunked.status}`);
  await healthy('corpo grande');
});

test('campos com tipos errados viram erro de validação, nunca 500', async () => {
  const junk = [null, '', [], {}, 'x', -1, 1e308, true, [[]], { a: 1 }, '\u0000', "'; DROP TABLE bookings; --"];
  const [slot] = await laterSlots(client, 'rafael', 'padrao');
  for (const j of junk) {
    for (const body of [{ proId: j, serviceId: 'padrao', start: slot }, { proId: 'rafael', serviceId: j, start: slot }, { proId: 'rafael', serviceId: 'padrao', start: j }]) is4xx(await client.post('/api/holds', body), JSON.stringify(body));
    is4xx(await client.post('/api/bookings', { holdId: j, phone: j }), `bookings ${JSON.stringify(j)}`);
    is4xx(await client.post('/api/waitlist', { serviceId: j, dateFrom: j, dateTo: j, phone: j }), `waitlist ${JSON.stringify(j)}`);
    is4xx(await owner.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start: slot, clientId: j, name: j, phone: j }), `equipe ${JSON.stringify(j)}`);
    is4xx(await owner.post('/api/staff/blocks', { proId: 'rafael', start: j, end: j }), `bloqueio ${JSON.stringify(j)}`);
    is4xx(await owner.patch('/api/staff/pros/rafael', { hours: j === null || typeof j !== 'object' || Array.isArray(j) ? j : { 1: j } }), `horário ${JSON.stringify(j)}`);
  }
  assert.ok((await owner.get('/api/staff/clients')).data.total > 0, 'dados intactos');
});

test('parâmetros de consulta absurdos não quebram as telas', async () => {
  const rafa = await staffLogin(server, RAFAEL);
  for (const q of ['1.5', '1e300', 'Infinity', '-1', 'NaN', '', '%00', '9999-99-99', '0000-00-00', '2026-02-31', '%27%22']) {
    for (const path of ['my/history?offset=', 'my/commissions?period=week&date=', 'agenda?days=7&date=']) assert.equal((await rafa.get(`/api/staff/${path}${q}`)).status, 200, path + q);
    for (const path of ['clients?q=', `clients?limit=${q}&offset=`, 'audit?before=', 'finance?date=', 'crm/returns?limit=', 'slots?pro=rafael&service=padrao&date=', 'agenda?pro=', 'categories?kind=']) assert.equal((await owner.get(`/api/staff/${path}${q}`)).status, 200, path + q);
  }
});

test('rota inexistente 404; método não permitido 405; imagem inexistente 404', async () => {
  assert.equal((await client.get('/api/nao-existe')).status, 404);
  assert.equal((await client.get('/api/painel/me')).status, 404, 'a API anterior não existe mais');
  assert.equal((await client.del('/api/catalog')).status, 404);
  assert.equal((await client.post('/qualquer')).status, 405);
  assert.equal((await client.get('/media/m_naoexiste')).status, 404);
});
