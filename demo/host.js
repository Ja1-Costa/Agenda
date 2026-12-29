// Página-mãe da simulação: roda o SERVIDOR REAL (server/*.js) no navegador, com SQLite em WebAssembly,
// e atende as chamadas das três áreas (em iframe) por postMessage. O banco fica salvo neste aparelho.
const $ = (s) => document.querySelector(s);
const status = (t) => { const el = $('#boot-msg'); if (el) el.textContent = t; };
const DB_KEY = 'agenda-demo-db-v4', COOKIES = 'cookies-v4';

/* ── Persistência local (IndexedDB; se indisponível, só memória) ── */
function idb() {
  return new Promise((res, rej) => {
    try {
      const r = indexedDB.open('agenda-demo', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
}
async function kv(op, key, value) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction('kv', op === 'get' ? 'readonly' : 'readwrite');
    const s = t.objectStore('kv');
    const r = op === 'get' ? s.get(key) : op === 'del' ? s.delete(key) : s.put(value, key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

/* ── Ambiente Node mínimo ── */
function nodeGlobals(Buffer) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo';
  globalThis.process = {
    env: { NODE_ENV: 'development', DEMO_MODE: 'true', PUBLIC_URL: 'https://agenda.demo', TIMEZONE: tz, PORT: '443', NT_IGNORE_DOTENV: '1' },
    exitCode: 0, on() {},
  };
  globalThis.Buffer = Buffer;
  const si = setInterval, ci = clearInterval;
  globalThis.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); return { id, unref() { return this; } }; };
  globalThis.clearInterval = (h) => ci(h && typeof h === 'object' ? h.id : h);
}

/* ── Cookies (por caminho, como o navegador faria) ── */
const jar = new Map();
function storeCookies(list) {
  for (const raw of [].concat(list || [])) {
    const [pair, ...attrs] = String(raw).split(';').map((s) => s.trim());
    const i = pair.indexOf('=');
    const name = pair.slice(0, i), value = decodeURIComponent(pair.slice(i + 1));
    const a = Object.fromEntries(attrs.map((x) => { const [k, ...r] = x.split('='); return [k.toLowerCase(), r.join('=') || true]; }));
    const key = `${name}|${a.path || '/'}`;
    if (a['max-age'] === '0' || !value) jar.delete(key); else jar.set(key, { name, value, path: a.path || '/' });
  }
  kv('put', COOKIES, [...jar.values()]).catch(() => {});
}
const cookieHeader = (path) => [...jar.values()].filter((c) => path.startsWith(c.path)).map((c) => `${c.name}=${encodeURIComponent(c.value)}`).join('; ');

/* ── Requisição falsa → handler do servidor ── */
function call({ method, path, headers = {}, body }, { onChunk } = {}) {
  return new Promise((resolve) => {
    const closers = [];
    const req = {
      method, url: path,
      headers: { host: 'agenda.demo', 'user-agent': navigator.userAgent, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), cookie: cookieHeader(path) },
      complete: true,
      socket: { remoteAddress: '127.0.0.1' },
      on(ev, fn) { if (ev === 'close') closers.push(fn); },
      async *[Symbol.asyncIterator]() { if (body) yield globalThis.Buffer.from(typeof body === 'string' ? body : new Uint8Array(body)); },
    };
    const out = { status: 200, headers: {}, chunks: [] };
    const res = {
      headersSent: false, statusCode: 200,
      on() { return this; }, destroy() {},
      setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
      getHeader(k) { return out.headers[k.toLowerCase()]; },
      writeHead(st, h = {}) { out.status = st; for (const [k, v] of Object.entries(h)) out.headers[k.toLowerCase()] = v; this.headersSent = true; return this; },
      write(c) { if (onChunk) onChunk(String(c)); else out.chunks.push(String(c)); return true; },
      end(c) {
        if (/^image\//.test(out.headers['content-type'] || '')) return resolve({ status: out.status, headers: { 'content-type': out.headers['content-type'] }, body: Uint8Array.from(c).buffer });
        if (c !== undefined && c !== null) out.chunks.push(typeof c === 'string' ? c : new TextDecoder().decode(c));
        storeCookies(out.headers['set-cookie']);
        const headersOut = {};
        for (const [k, v] of Object.entries(out.headers)) if (k !== 'set-cookie') headersOut[k] = String(v);
        resolve({ status: out.status, headers: headersOut, body: out.chunks.join(''), location: out.headers.location });
      },
    };
    Promise.resolve(globalThis.__NT_HANDLER(req, res)).catch((e) => { console.error(e); res.writeHead(500).end('{"error":"erro na simulação"}'); });
    if (onChunk) resolve({ close: () => closers.forEach((f) => f()) });
  });
}

/* ── Interface da página-mãe ── */
const SRC = { site: 'app/site.html', admin: 'app/admin.html', equipe: 'app/equipe.html' };
const streams = new Map(); // avisos em tempo real da aba aberta
function show(which, hash = '', search = '') {
  streams.forEach((h) => h.close?.()); streams.clear();
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === which));
  const f = $('#app');
  f.src = `${SRC[which]}${search || ''}${hash || ''}`;
}

function waPreview(url) {
  const u = new URL(url);
  const text = u.searchParams.get('text') || '';
  const phone = u.pathname.replace('/', '');
  $('#wa-phone').textContent = phone ? `+${phone}` : '';
  $('#wa-text').textContent = text;
  $('#wa').hidden = false;
}

async function boot() {
  status('Carregando banco de dados (SQLite)…');
  globalThis.__SQL = await window.initSqlJs({ locateFile: (f) => `vendor/${f}` });
  const { Buffer } = await import('./shims/buffer.js');
  nodeGlobals(Buffer);
  try {
    const saved = await kv('get', DB_KEY);
    if (saved) globalThis.__NT_DB_BYTES = saved;
    for (const c of (await kv('get', COOKIES)) || []) jar.set(`${c.name}|${c.path}`, c);
  } catch { $('#persist-note').hidden = false; }

  status(globalThis.__NT_DB_BYTES ? 'Abrindo sua simulação…' : 'Criando estabelecimento de demonstração… (só na primeira vez)');
  let dirty = false;
  globalThis.__NT_DIRTY = () => { dirty = true; };
  await import('./server/index.js');

  // Salva o banco a cada poucos segundos quando há mudanças
  const save = async () => {
    if (!dirty) return;
    dirty = false;
    try {
      const bytes = globalThis.__NT_DB.export();
      globalThis.__NT_CLEAR_CACHE?.();
      await kv('put', DB_KEY, bytes);
    } catch { /* sem persistência */ }
  };
  setInterval(save, 4000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });

  window.addEventListener('message', async (e) => {
    const m = e.data;
    if (!m || m.__nt !== 1 || e.source !== $('#app').contentWindow) return;
    const reply = (x) => e.source?.postMessage({ __nt: 1, ...x }, '*');
    if (m.type === 'req') {
      const r = await call(m);
      reply({ type: 'res', id: m.id, status: r.status, headers: r.headers, body: r.status === 302 ? '' : r.body });
    }
    if (m.type === 'sse-open') {
      const h = await call({ method: 'GET', path: m.path, headers: {} }, { onChunk: (chunk) => reply({ type: 'sse', id: m.id, chunk }) });
      streams.set(m.id, h);
    }
    if (m.type === 'sse-close') { streams.get(m.id)?.close?.(); streams.delete(m.id); }
    if (m.type === 'wa') waPreview(m.url);
    if (m.type === 'switch' && SRC[m.to]) show(m.to, m.hash, m.search);
  });

  $('#boot').hidden = true;
  $('#bar').hidden = false;
  show('site');
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-tab]');
  if (t) show(t.dataset.tab);
  if (e.target.closest('#wa-close')) $('#wa').hidden = true;
  if (e.target.closest('#reset')) {
    if (!$('#reset').dataset.confirm) { $('#reset').dataset.confirm = '1'; $('#reset').textContent = 'Toque de novo'; return; }
    try { await kv('del', DB_KEY); await kv('del', COOKIES); } catch { /* ignore */ }
    location.reload();
  }
});

// O sql.js precisa de "exportar" sem invalidar as consultas preparadas que o adaptador mantém
globalThis.__NT_CLEAR_CACHE = () => {};
boot().catch((err) => { console.error(err); status(`Não foi possível iniciar a simulação: ${err.message}`); });
