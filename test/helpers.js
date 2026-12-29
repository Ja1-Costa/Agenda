// Sobe o servidor com um banco temporário e oferece "navegadores" com cookies próprios.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function startServer(extraEnv = {}) {
  const port = 5300 + Math.floor(Math.random() * 2500);
  const dir = mkdtempSync(join(tmpdir(), 'agenda-test-'));
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    env: {
      ...process.env, NT_IGNORE_DOTENV: '1', PORT: String(port), BASE_URL: `http://localhost:${port}`, DB_FILE: join(dir, 'test.db'),
      DEMO_MODE: 'true', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', ROOT_DOMAIN: '', NODE_ENV: 'test', ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  proc.stderr.on('data', (d) => { log += d; });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`servidor não subiu:\n${log}`)), 15000);
    proc.stdout.on('data', (d) => { if (d.toString().includes('Agenda em')) { clearTimeout(t); res(); } });
  });
  const base = `http://localhost:${port}`;
  return {
    base, port, dbFile: join(dir, 'test.db'),
    stop() { proc.kill(); rmSync(dir, { recursive: true, force: true }); },
    browser: () => new Browser(base),
  };
}

export class Browser {
  constructor(base) { this.base = base; this.jar = new Map(); }
  cookieHeader(path) {
    return [...this.jar.values()].filter((c) => path.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join('; ');
  }
  store(resp) {
    for (const raw of resp.headers.getSetCookie?.() || []) {
      const [pair, ...attrs] = raw.split(';').map((s) => s.trim());
      const [name, ...v] = pair.split('=');
      const a = Object.fromEntries(attrs.map((x) => { const [k, ...r] = x.split('='); return [k.toLowerCase(), r.join('=') || true]; }));
      const c = { name, value: v.join('='), path: a.path || '/', raw, attrs: a };
      if (a['max-age'] === '0') this.jar.delete(`${name}|${c.path}`); else this.jar.set(`${name}|${c.path}`, c);
    }
  }
  async req(path, { method = 'GET', body, headers = {}, origin = true, redirect = 'manual' } = {}) {
    const resp = await fetch(this.base + path, {
      method, redirect,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(origin && method !== 'GET' ? { Origin: this.base } : {}), Cookie: this.cookieHeader(path), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.store(resp);
    const text = await resp.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: resp.status, data, headers: resp.headers };
  }
  get(p, o) { return this.req(p, o); }
  post(p, body, o) { return this.req(p, { method: 'POST', body: body ?? {}, ...o }); }
  put(p, body, o) { return this.req(p, { method: 'PUT', body: body ?? {}, ...o }); }
  patch(p, body, o) { return this.req(p, { method: 'PATCH', body: body ?? {}, ...o }); }
  del(p, o) { return this.req(p, { method: 'DELETE', ...o }); }
}

/** Entra no painel com a conta de demonstração de nome `name`. */
export async function staffLogin(server, name) {
  const b = server.browser();
  const opts = await b.get('/api/painel/auth/options');
  const u = opts.data.demoUsers.find((x) => x.name === name);
  if (!u) throw new Error(`demo staff ${name} não existe`);
  const r = await b.post('/api/painel/auth/demo', { userId: u.id });
  if (r.status !== 200) throw new Error(`login falhou: ${JSON.stringify(r.data)}`);
  return b;
}

export async function siteLogin(server, name) {
  const b = server.browser();
  const cat = await b.get('/api/catalog');
  const u = cat.data.auth.demoUsers.find((x) => x.name === name);
  const r = await b.post('/api/auth/demo', { userId: u.id });
  if (r.status !== 200) throw new Error(`login site falhou: ${JSON.stringify(r.data)}`);
  return b;
}

export async function siteSignup(server, name) {
  const b = server.browser();
  const r = await b.post('/api/auth/demo-signup', { name });
  if (r.status !== 200) throw new Error(JSON.stringify(r.data));
  return b;
}

export async function firstFree(b, pro, service) {
  const { data } = await b.get(`/api/availability?pro=${pro}&service=${service}`);
  for (const d of data.days) for (const s of d.slots) if (s.status === 'free') return s;
  throw new Error('sem horário livre');
}
