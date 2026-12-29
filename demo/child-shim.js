// Ponte no lado do app (site/painel): as chamadas a /api e /auth vão para o servidor que roda na página-mãe.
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

  const routed = (url) => url.origin === location.origin && /^\/(api|auth)\//.test(url.pathname);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (!routed(url)) return nativeFetch(input, init);
    const id = ++seq;
    const headers = {};
    new Headers(init.headers || {}).forEach((v, k) => { headers[k] = v; });
    return new Promise((resolve) => {
      pending.set(id, resolve);
      post({ type: 'req', id, method: (init.method || 'GET').toUpperCase(), path: url.pathname + url.search, headers, body: typeof init.body === 'string' ? init.body : null });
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
    if (href.startsWith('/painel')) { e.preventDefault(); post({ type: 'switch', to: 'painel' }); }
  }, true);

  // Navegador sem service worker na simulação
  try { Object.defineProperty(navigator, 'serviceWorker', { value: undefined }); } catch { /* ignore */ }
})();
