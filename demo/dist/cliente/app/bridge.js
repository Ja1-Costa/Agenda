// Dentro do aplicativo: tudo o que iria para a internet vai para o servidor que roda na página-mãe.
(() => {
  const up = window.parent, post = (m, t) => up.postMessage({ __sim: 1, ...m }, '*', t || []), wait = new Map(), streams = new Map();
  let seq = 0;
  addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== up || m?.__sim !== 1) return;
    if (m.type === 'res') { wait.get(m.id)?.(new Response(m.status === 204 ? null : m.body, { status: m.status, headers: m.headers })); wait.delete(m.id); }
    if (m.type === 'sse') streams.get(m.id)?.(m.chunk);
  });
  const ask = (path, { method = 'GET', headers = {}, body = null } = {}) => new Promise((ok) => { const id = ++seq; wait.set(id, ok); post({ type: 'req', id, path, method, headers, body }); });
  const native = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'https://empresa.example');
    if (url.origin !== 'https://empresa.example' || !/^\/(api|auth|media)\//.test(url.pathname)) return native(input, init);
    const body = init.body instanceof Blob ? await init.body.arrayBuffer() : init.body ?? null;
    return ask(url.pathname + url.search, { method: (init.method || 'GET').toUpperCase(), headers: { ...init.headers }, body });
  };
  window.EventSource = class {
    constructor(u) {
      this.id = ++seq; let buf = '';
      streams.set(this.id, (chunk) => { buf += chunk; let i; while ((i = buf.indexOf('\n\n')) >= 0) { const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n'); buf = buf.slice(i + 2); if (data) this.onmessage?.({ data }); } });
      post({ type: 'sse-open', id: this.id, path: u });
    }
    close() { streams.delete(this.id); post({ type: 'sse-close', id: this.id }); }
  };
  // Fotos enviadas ficam no banco da simulação
  const photos = new Map(), photo = (p) => { if (!photos.has(p)) photos.set(p, ask(p).then(async (r) => URL.createObjectURL(await r.blob()))); return photos.get(p); };
  const swap = (img) => { const s = img.getAttribute('src'); if (s?.startsWith('/media/')) { img.removeAttribute('src'); photo(s).then((u) => { img.src = u; }); } };
  new MutationObserver((l) => { for (const m of l) { if (m.type === 'attributes') swap(m.target); for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.matches('img')) swap(n); n.querySelectorAll('img').forEach(swap); } } }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  // WhatsApp: os números são fictícios, então a página mostra a mensagem em vez de abrir a conversa
  window.open = () => ({ opener: null, close() {}, location: { set href(u) { post({ type: 'wa', url: u }); } } });
  addEventListener('click', (e) => {
    const h = e.target.closest?.('a[href]')?.getAttribute('href') || '';
    if (/^https:\/\/wa\.me\//.test(h)) { e.preventDefault(); post({ type: 'wa', url: h }); }
    if (h.startsWith('https://empresa.example')) { e.preventDefault(); post({ type: 'other' }); }
  }, true);
})();
