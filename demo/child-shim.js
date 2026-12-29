// Ponte no lado do app (site/admin/equipe): as chamadas a /api e /auth vão para o servidor que roda na página-mãe.
(() => {
  const parentWin = window.parent;
  let seq = 0;
  const pending = new Map();
  const streams = new Map();
  const post = (m) => parentWin.postMessage({ __nt: 1, ...m }, '*');

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.__nt !== 1 || e.source !== parentWin) return;
    if (m.type === 'res') {
      const p = pending.get(m.id);
      pending.delete(m.id);
      p?.(new Response(m.body, { status: m.status, headers: m.headers }));
    }
    if (m.type === 'sse') streams.get(m.id)?.(m.chunk);
  });

  window.__area = (to) => post({ type: 'switch', to });
  const routed = (url) => url.origin === location.origin && /^\/(api|auth|media)\//.test(url.pathname);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (!routed(url)) return nativeFetch(input, init);
    const id = ++seq;
    const headers = {};
    new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
    const body = init.body instanceof Blob ? await init.body.arrayBuffer() : typeof init.body === 'string' ? init.body : null;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      post({ type: 'req', id, method: (init.method || 'GET').toUpperCase(), path: url.pathname + url.search, headers, body });
    });
  };

  // EventSource (avisos em tempo real) pela mesma ponte
  window.EventSource = class {
    constructor(u) {
      this.id = ++seq;
      let buf = '';
      streams.set(this.id, (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          if (data) this.onmessage?.({ data });
        }
      });
      post({ type: 'sse-open', id: this.id, path: new URL(u, location.href).pathname });
    }
    close() { streams.delete(this.id); post({ type: 'sse-close', id: this.id }); }
  };

  // Links: WhatsApp vira prévia (números da demonstração são fictícios); site ↔ painel troca de aba.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    const href = a.getAttribute('href');
    if (/^https:\/\/(wa\.me|api\.whatsapp\.com)\//.test(href)) { e.preventDefault(); post({ type: 'wa', url: a.href }); return; }
    if (href === '/' || href.startsWith('/?') || href.startsWith('https://agenda.demo')) {
      e.preventDefault();
      const u = new URL(href, 'https://agenda.demo');
      post({ type: 'switch', to: 'site', hash: u.hash, search: u.search });
      return;
    }
    const area = /^\/(admin|equipe)\//.exec(href);
    if (area) { e.preventDefault(); window.__area(area[1]); }
  }, true);

  // Fotos ficam no banco da simulação: o build troca src="/media/…" por data-photo, preenchido aqui pela ponte
  const photos = new Map();
  const load = (img) => {
    const src = img.dataset.photo;
    if (!src) return;
    if (!photos.has(src)) photos.set(src, window.fetch(src).then((r) => (r.ok ? r.blob() : null)).then((b) => b && URL.createObjectURL(b)));
    photos.get(src).then((url) => { if (url) img.src = url; });
  };
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.tagName === 'IMG') load(n); n.querySelectorAll('img').forEach(load); }
  }).observe(document, { childList: true, subtree: true });

  // Navegador sem service worker na simulação
  try { Object.defineProperty(navigator, 'serviceWorker', { value: undefined }); } catch { /* ignore */ }
})();
