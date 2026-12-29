// Service worker do PAINEL: só arquivos estáticos do próprio painel e compartilhados.
// Nenhuma resposta da API (dados de clientes, agenda, financeiro) é guardada em cache.
const VERSION = 'painel-v3-2';
const STATIC = ['/painel/', '/painel/painel.css', '/painel/app.js', '/painel/state.js', '/shared/base.css', '/shared/mobile.css', '/shared/api.js', '/shared/ui.js', '/shared/utils.js', '/shared/icons.js', '/shared/theme.js',
  '/painel/views/overview.js', '/painel/views/agenda.js', '/painel/views/clients.js', '/painel/views/crm.js', '/painel/views/finance.js', '/painel/views/commissions.js', '/painel/views/settings.js', '/painel/views/account.js'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(STATIC)).catch(() => {}).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('painel-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') { e.respondWith(fetch(e.request).catch(() => caches.match('/painel/'))); return; }
  if (/^\/(painel|shared|icons)\//.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});
