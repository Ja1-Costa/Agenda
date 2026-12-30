// Página da simulação: sobe o servidor de verdade no navegador e entrega as respostas ao aplicativo, que fica no quadro abaixo.
const $ = (s) => document.querySelector(s), STORE = document.body.dataset.store;
const idb = () => new Promise((ok, no) => { const r = indexedDB.open(STORE, 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (mode, fn) => { const db = await idb(); return new Promise((ok, no) => { const t = db.transaction('kv', mode), r = fn(t.objectStore('kv')); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); };
const jar = new Map();
let dirty = false, wiped = false;
globalThis.__SIM_FILES = new Map(); globalThis.__SIM_DIRTY = () => { dirty = true; };
function keep(list) {
  for (const raw of [].concat(list || [])) {
    const [pair, ...rest] = raw.split(';').map((s) => s.trim()), i = pair.indexOf('='), a = Object.fromEntries(rest.map((x) => { const [k, v = ''] = x.split('='); return [k.toLowerCase(), v]; }));
    const c = { name: pair.slice(0, i), value: pair.slice(i + 1), path: a.path || '/' }, key = `${c.name}|${c.path}`;
    if (a['max-age'] === '0' || !c.value) jar.delete(key); else jar.set(key, c);
    dirty = true;
  }
}
/** Pedido do aplicativo → o mesmo tratador de requisições usado em produção. */
function call({ method = 'GET', path, headers = {}, body }, onChunk) {
  return new Promise((done) => {
    const closers = [], out = { status: 200, headers: {}, parts: [] }, bytes = body == null ? null : typeof body === 'string' ? new TextEncoder().encode(body) : new Uint8Array(body);
    const req = { method, url: path, complete: true, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'empresa.example', origin: 'https://empresa.example', 'user-agent': navigator.userAgent, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), cookie: [...jar.values()].filter((c) => path.startsWith(c.path)).map((c) => `${c.name}=${c.value}`).join('; ') },
      on(ev, fn) { if (ev === 'close') closers.push(fn); return this; }, async* [Symbol.asyncIterator]() { if (bytes) yield globalThis.__SIM_BUFFER.from(bytes); } };
    const res = { statusCode: 200, on() { return this; }, destroy() {}, setHeader(k, v) { const n = k.toLowerCase(); out.headers[n] = v; }, getHeader: (k) => out.headers[k.toLowerCase()],
      writeHead(st, h = {}) { out.status = this.statusCode = st; for (const [k, v] of Object.entries(h)) out.headers[k.toLowerCase()] = v; return this; },
      write(c) { if (onChunk) onChunk(String(c)); else out.parts.push(c); return true; },
      end(c) { if (c !== undefined) out.parts.push(c); const { 'set-cookie': set, ...h } = out.headers; keep(set); done({ status: out.status, headers: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, String(v)])), body: out.parts.length === 1 && typeof out.parts[0] !== 'string' ? new Uint8Array(out.parts[0]).slice().buffer : out.parts.join('') }); } };
    globalThis.__SIM_HANDLER(req, res);
    if (onChunk) done({ close: () => closers.forEach((f) => f()) });
  });
}
const NO_BACKUP = JSON.stringify({ error: 'Na simulação não há disco para guardar backups. No servidor, este botão gera e confere o arquivo.', code: 'simulation' });
async function boot() {
  const say = (t) => { $('#say').textContent = t; };
  say('Preparando o banco de dados');
  globalThis.__SQL = await initSqlJs({ locateFile: (f) => f });
  try {
    const s = await kv('readonly', (o) => o.get('estado'));
    if (s) { globalThis.__SIM_DB_BYTES = s.db; for (const [k, v] of s.files) globalThis.__SIM_FILES.set(k, v); for (const c of s.cookies) jar.set(`${c.name}|${c.path}`, c); }
  } catch { /* sem armazenamento: vale enquanto a página estiver aberta */ }
  say(globalThis.__SIM_DB_BYTES ? 'Abrindo de onde você parou' : 'Criando a empresa de exemplo');
  await new Promise((ok) => { setTimeout(ok, 30); });
  await import('./server.js');
  const save = async () => { if (!dirty || wiped) return; dirty = false; try { const state = { db: globalThis.__SIM_EXPORT(), files: [...globalThis.__SIM_FILES], cookies: [...jar.values()] }; await kv('readwrite', (o) => o.put(state, 'estado')); } catch { /* idem */ } };
  setInterval(save, 3000); addEventListener('pagehide', save); document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  const streams = new Map(), frame = $('#app');
  addEventListener('message', async (e) => {
    const m = e.data;
    if (m?.__sim !== 1 || e.source !== frame.contentWindow) return;
    const reply = (x) => e.source.postMessage({ __sim: 1, ...x }, '*');
    if (m.type === 'req') reply({ type: 'res', id: m.id, ...(m.method === 'POST' && m.path === '/api/staff/backup' ? { status: 409, headers: { 'content-type': 'application/json' }, body: NO_BACKUP } : await call(m)) });
    if (m.type === 'sse-open') streams.set(m.id, await call({ path: m.path }, (chunk) => reply({ type: 'sse', id: m.id, chunk })));
    if (m.type === 'sse-close') { streams.get(m.id)?.close(); streams.delete(m.id); }
    if (m.type === 'wa') { const u = new URL(m.url); $('#to').textContent = `+${u.pathname.slice(1)}`; $('#text').textContent = u.searchParams.get('text') || ''; $('#wa').showModal(); }
    if (m.type === 'other') $('#other').showModal();
  });
  frame.src = frame.dataset.src; frame.hidden = false; $('#boot').remove();
}
$('#again').onclick = async () => { const b = $('#again'); if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Toque de novo para apagar'; setTimeout(() => { delete b.dataset.sure; b.textContent = 'Recomeçar'; }, 4000); return; } wiped = true; try { await kv('readwrite', (o) => o.clear()); } catch { /* idem */ } location.reload(); };
document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) e.target.closest('dialog').close(); });
boot().catch((err) => { console.error(err); $('#say').textContent = `Não foi possível iniciar neste navegador: ${err.message}`; $('.spin').remove(); });
