// Sobe o servidor de verdade (processo filho) com banco temporário e porta livre, e oferece "navegadores"
// com cookies próprios. Nada aqui depende da hora do dia: os horários vêm sempre da própria API.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

process.setMaxListeners(50);
process.env.TZ = 'America/Sao_Paulo'; // mesmo fuso do servidor
export const DAY = 86400_000, MIN = 60_000;
export const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
/** Meia-noite de hoje + n dias. */
export const day = (n = 0) => { const x = new Date(); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + n); return x; };
export const at = (n, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const x = day(n); x.setHours(h, m); return +x; };
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** null se demorar demais; o relógio não segura o processo aberto. */
const within = (p, ms) => Promise.race([p, new Promise((r) => { setTimeout(r, ms, null).unref(); })]);
export async function until(fn, { ms = 10_000, what = 'condição' } = {}) {
  const end = performance.now() + ms;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (performance.now() > end) throw new Error(`esperei demais por: ${what}`);
    await sleep(40);
  }
}

const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, () => { const { port } = s.address(); s.close(() => res(port)); }); });
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Executa o servidor até ele ficar pronto ou sair. */
function launch(env) {
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    // Ambiente mínimo: nada da máquina (nem um .env) influencia os testes
    env: { PATH: process.env.PATH, ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}), ...(process.env.TIME_SHIFT_MIN ? { TIME_SHIFT_MIN: process.env.TIME_SHIFT_MIN } : {}), NT_IGNORE_DOTENV: '1', NODE_ENV: 'test', LOG_LEVEL: 'error', ...env },
  });
  const run = { proc, out: '', err: '', exited: null };
  const orphan = () => proc.kill('SIGKILL'); // teste interrompido não deixa servidor rodando
  process.once('exit', orphan);
  run.exit = new Promise((r) => { proc.on('exit', (code) => { run.exited = { code }; process.off('exit', orphan); r(code); }); });
  proc.stderr.on('data', (d) => { run.err += d; });
  run.ready = new Promise((r) => { proc.stdout.on('data', (d) => { run.out += d; if (run.out.includes('Agenda no ar')) r(true); }); run.exit.then(() => r(false)); });
  return run;
}

/** Para testar configurações que devem impedir a subida: devolve { started, code, output }. */
export async function tryStart(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-cfg-'));
  const port = await freePort();
  const run = launch({ PORT: String(port), DB_FILE: join(dir, 'test.db'), ...env });
  const started = await within(run.ready, 20_000);
  run.proc.kill('SIGKILL');
  await run.exit;
  rmSync(dir, { recursive: true, force: true });
  return { started, code: run.exited.code, output: run.out + run.err };
}

/** `env` pode ser uma função da porta (para montar endereços). */
export async function startServer(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-test-'));
  const server = {
    dir, dbFile: join(dir, 'test.db'), log: '',
    async start(port) {
      for (let attempt = 0; ; attempt++) {
        server.port = port || await freePort();
        const extra = typeof env === 'function' ? env(server.port) : env;
        // TRUST_PROXY: cada "navegador" tem o próprio IP, para o limite por IP não misturar os testes
        server.run = launch({ PORT: String(server.port), DB_FILE: server.dbFile, TRUST_PROXY: 'true', ...extra });
        if (extra.DB_FILE) server.dbFile = extra.DB_FILE;
        const ok = await within(server.run.ready, 30_000);
        if (ok) break;
        const { err } = server.run;
        server.run.proc.kill('SIGKILL');
        await server.run.exit;
        if (attempt > 4 || !/EADDRINUSE/.test(err)) throw new Error(`o servidor não subiu:\n${err}`);
      }
      server.base = `http://localhost:${server.port}`;
    },
    async halt() {
      server.run.proc.kill('SIGTERM');
      await server.run.exit;
      server.log += server.run.err;
    },
    /** Mesmo banco, mesma porta. */
    async restart() { await server.halt(); await server.start(server.port); },
    alive: () => server.run.exited === null,
    /** Encerra e confere: nenhum erro interno (500, promessa perdida, tarefa quebrada) aconteceu durante os testes. */
    async stop() {
      if (server.alive()) await server.halt();
      rmSync(dir, { recursive: true, force: true });
      const errors = server.log.split('\n').filter((l) => / ERROR /.test(l) || /^\w*Error\b/.test(l));
      if (errors.length) throw new Error(`erros internos no servidor:\n${errors.join('\n')}`);
    },
    browser: (opts) => new Browser(server, opts),
    /** Acesso direto ao banco, para preparar ou conferir o que a API não mostra. */
    db(fn) {
      const db = new DatabaseSync(server.dbFile);
      try { db.exec('PRAGMA busy_timeout = 5000'); return fn(db); } finally { db.close(); }
    },
    raw: (text, opts) => raw(server.port, text, opts),
  };
  await server.start();
  return server;
}

let ips = 0;
export class Browser {
  constructor(server, { host = null } = {}) { this.server = server; this.jar = new Map(); this.host = host; ips++; this.ip = `10.${(ips >> 16) & 255}.${(ips >> 8) & 255}.${ips & 255}`; }
  get origin() { return `http://${this.host || `localhost:${this.server.port}`}`; }
  cookie(name) { return [...this.jar.values()].find((c) => c.name === name); }
  cookieHeader(path) { return [...this.jar.values()].filter((c) => path.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join('; '); }
  store(list = []) {
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const i = pair.indexOf('='), name = pair.slice(0, i);
      const a = Object.fromEntries(attrs.map((x) => { const [k, ...r] = x.split('='); return [k.toLowerCase(), r.join('=') || true]; }));
      const c = { name, value: pair.slice(i + 1), path: a.path || '/', raw, attrs: a };
      if (a['max-age'] === '0') this.jar.delete(`${name}|${c.path}`); else this.jar.set(`${name}|${c.path}`, c);
    }
  }
  /** `body`: objeto vira JSON; string e Buffer vão como estão. `origin: false` não envia o cabeçalho Origin. */
  req(path, { method = 'GET', body, headers = {}, origin = true } = {}) {
    const bytes = body === undefined ? null : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const cookies = this.cookieHeader(path);
    return new Promise((res, rej) => {
      const r = request({
        host: '127.0.0.1', port: this.server.port, path, method, agent: false,
        headers: {
          Host: this.host || `localhost:${this.server.port}`, 'X-Forwarded-For': this.ip, ...(cookies ? { Cookie: cookies } : {}), ...(origin && method !== 'GET' ? { Origin: this.origin } : {}),
          ...(bytes === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(bytes) }), ...headers,
        },
      }, (resp) => {
        this.store(resp.headers['set-cookie']);
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('error', rej);
        resp.on('end', () => {
          const buffer = Buffer.concat(chunks), text = buffer.toString('utf8');
          let data; try { data = JSON.parse(text); } catch { data = text; }
          res({ status: resp.statusCode, data, buffer, headers: resp.headers, location: resp.headers.location });
        });
      });
      r.on('error', rej);
      r.end(bytes ?? undefined);
    });
  }
  get(p, o) { return this.req(p, o); }
  post(p, body = {}, o) { return this.req(p, { method: 'POST', body, ...o }); }
  put(p, body = {}, o) { return this.req(p, { method: 'PUT', body, ...o }); }
  patch(p, body = {}, o) { return this.req(p, { method: 'PATCH', body, ...o }); }
  del(p, o) { return this.req(p, { method: 'DELETE', ...o }); }
  /** Só o status de uma resposta que não termina (SSE). */
  open(path) {
    return new Promise((res, rej) => {
      const cookies = this.cookieHeader(path);
      const r = request({ host: '127.0.0.1', port: this.server.port, path, agent: false, headers: { Host: this.host || `localhost:${this.server.port}`, ...(cookies ? { Cookie: cookies } : {}) } }, (resp) => {
        let text = '';
        resp.on('error', () => {});
        resp.on('data', (d) => { text += d; });
        res({ status: resp.statusCode, headers: resp.headers, text: () => text, close: () => r.destroy() });
      });
      r.on('error', rej);
      r.end();
    });
  }
}

/** Requisição crua por socket: devolve { status, text } (status null se a conexão caiu sem resposta). */
export function raw(port, text, { wait = 5000 } = {}) {
  return new Promise((res) => {
    const s = connect(port, '127.0.0.1');
    let out = '';
    const done = () => { clearTimeout(t); s.destroy(); const m = /^HTTP\/1\.1 (\d+)/.exec(out); res({ status: m ? Number(m[1]) : null, text: out }); };
    const t = setTimeout(done, wait);
    s.on('data', (d) => { out += d; });
    s.on('error', done);
    s.on('close', done);
    s.on('connect', () => s.write(text));
  });
}

/* ───────────── Demonstração ───────────── */
export const demoServer = (env = {}) => startServer({ DEMO_MODE: 'true', ...env });

/** Entra na área da equipe com a conta de demonstração `name`. */
export async function staffLogin(server, name) {
  const b = server.browser();
  const u = (await b.get('/api/staff/auth/options')).data.demoUsers.find((x) => x.name === name);
  if (!u) throw new Error(`conta de demonstração "${name}" não existe`);
  const r = await b.post('/api/staff/auth/demo', { userId: u.id });
  if (r.status !== 200) throw new Error(`login falhou: ${JSON.stringify(r.data)}`);
  return b;
}
export const OWNER = 'Marina Prado', RECEPTION = 'Júlia Reis', RAFAEL = 'Rafael Duarte', LEO = 'Léo Nogueira';

export async function siteLogin(server, name) {
  const b = server.browser();
  const u = (await b.get('/api/catalog')).data.auth.demoUsers.find((x) => x.name === name);
  const r = await b.post('/api/auth/demo', { userId: u.id });
  if (r.status !== 200) throw new Error(`login no site falhou: ${JSON.stringify(r.data)}`);
  return b;
}
export async function visitor(server, name = 'Cliente Teste') {
  const b = server.browser();
  const r = await b.post('/api/auth/demo', { name });
  if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  return b;
}
export const visitors = (server, n) => Promise.all(Array.from({ length: n }, (_, i) => visitor(server, `Cliente ${i + 1}`)));

/* ───────────── Agenda ───────────── */
export async function freeSlots(b, pro, service) {
  const { status, data } = await b.get(`/api/availability?pro=${pro}&service=${service}`);
  if (status !== 200) throw new Error(JSON.stringify(data));
  return data.days.flatMap((d) => d.slots).filter((s) => s.status === 'free').map((s) => s.start);
}
export const slotStatus = async (b, pro, service, start) => (await b.get(`/api/availability?pro=${pro}&service=${service}`)).data.days.flatMap((d) => d.slots).find((s) => s.start === start)?.status;
/** Horários livres com folga: dias inteiros à frente, sem depender da hora em que o teste roda. */
export const laterSlots = async (b, pro, service, days = 2) => (await freeSlots(b, pro, service)).filter((s) => s >= +day(days));

let phones = 0;
export const phone = () => { phones++; return `(21) 9${pad(80 + (process.pid % 19))}${pad(phones % 100)}-${String(Math.floor(phones / 100)).padStart(2, '0')}${pad(process.pid % 100)}`; };

/** Reserva e confirma pelo site. */
export async function bookOnSite(b, proId, serviceId, start, body = {}) {
  const h = await b.post('/api/holds', { proId, serviceId, start });
  if (h.status !== 200) throw new Error(`reserva: ${JSON.stringify(h.data)}`);
  const r = await b.post('/api/bookings', { holdId: h.data.holdId, phone: phone(), ...body });
  if (r.status !== 200) throw new Error(`confirmação: ${JSON.stringify(r.data)}`);
  return r.data;
}

/* ───────────── Dados reais com o Google falso ───────────── */
export const OWNER_EMAIL = 'dona@exemplo.com';

/** Faz o caminho completo do login. Devolve a resposta do callback (a página de destino fica em `location`). */
export async function googleLogin(google, b, { area = 'site', next = '', start = null, ...account }) {
  const begin = start || await b.get(`/auth/google?area=${area}&next=${encodeURIComponent(next)}`);
  if (begin.status !== 302) throw new Error(`não redirecionou: ${begin.status} ${JSON.stringify(begin.data)}`);
  return b.get(google.approve(begin.location, account).path);
}
export async function enter(server, google, email, area = 'site', account = {}) {
  const b = server.browser();
  const r = await googleLogin(google, b, { email, area, ...account });
  if (!r.location?.includes('google=ok')) throw new Error(`login ${area} falhou: ${r.location}`);
  return b;
}
/** Conecta a agenda de quem já entrou. */
export async function linkCalendar(google, b, { area = 'site', next = '', ...account }) {
  const r = await b.post(area === 'staff' ? '/api/staff/calendar/connect' : '/api/me/calendar/connect', { next });
  if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  return b.get(google.approve(r.data.url, account).path);
}

export const ALL_DAY = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, ['00:00', '23:45']]));
const must = (r) => { if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.data)}`); return r.data; };

/** Estabelecimento real cadastrado pela API: dona, dois colaboradores que atendem todos os dias e dois serviços. */
export async function realServer(google, env = {}) {
  const server = await startServer((port) => ({ ...google.env, OWNER_EMAILS: OWNER_EMAIL, ...(typeof env === 'function' ? env(port) : env) }));
  const owner = await enter(server, google, OWNER_EMAIL, 'staff');
  const cat = must(await owner.post('/api/staff/categories', { kind: 'service', name: 'Cabelo' })).id;
  const corte = must(await owner.post('/api/staff/services', { name: 'Corte', categoryId: cat, price: 60, duration: 30, expectedDays: 30 })).id;
  const barba = must(await owner.post('/api/staff/services', { name: 'Barba', categoryId: cat, price: 40, duration: 60, expectedDays: 15 })).id;
  const pro = async (name, email) => must(await owner.post('/api/staff/pros', { name, email, hours: ALL_DAY, breaks: [], services: [corte, barba], commission: 50 })).id;
  const rafa = await pro('Rafa', 'rafa@exemplo.com'), leo = await pro('Leo', 'leo@exemplo.com');
  return { server, owner, cat, corte, barba, rafa, leo };
}

/** Sessão da equipe valendo? Confere numa rota protegida e em "quem sou eu", que sem sessão só diz { pending: 'login' }. */
export async function signedIn(b) {
  const guarded = await b.get('/api/staff/sessions'), me = await b.get('/api/staff/me');
  if (guarded.status === 200 && me.data.pending === null) return true;
  if (guarded.status !== 401 || JSON.stringify(me.data) !== '{"pending":"login"}') throw new Error(`respostas incoerentes: ${guarded.status} ${JSON.stringify(me.data)}`);
  return false;
}
