// Service worker do SITE. Só guarda arquivos estáticos; NUNCA respostas da API
// (agendar, cancelar e ver horários exigem conexão). O painel tem o próprio worker.
const VERSION = 'site-v3-1';
const STATIC = ['/shared/base.css', '/shared/mobile.css', '/site/site.css', '/site/app.js', '/site/state.js', '/site/views/booking.js', '/site/views/home.js',
  '/site/views/mine.js', '/site/views/profile.js', '/shared/api.js', '/shared/ui.js', '/shared/utils.js', '/shared/icons.js', '/shared/theme.js', '/icons/site-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(STATIC)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('site-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/painel') || url.pathname.startsWith('/plataforma')) return;
  // Página: rede primeiro (conteúdo sempre atual); sem rede, a casca em cache
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put('/', copy)); return r; }).catch(() => caches.match('/')));
    return;
  }
  if (/^\/(shared|site|icons)\//.test(url.pathname)) {
    // Estáticos: cache e atualização em segundo plano
    e.respondWith(caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); } return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});
