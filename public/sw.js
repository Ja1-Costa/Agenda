// Service worker único dos três ambientes. Guarda SÓ arquivos estáticos (sempre conferindo a rede primeiro);
// respostas da API, imagens e dados de clientes nunca vão para o cache. Sem conexão, mostra um aviso.
const CACHE = 'teuritmo-v1';
const OFFLINE = new Response('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Sem conexão</title><style>:root{--b:#fff;--i:#141012;--s:#4f474b}@media(prefers-color-scheme:dark){:root{--b:#141012;--i:#fff;--s:#cfc6ca}}body{margin:0;display:grid;place-content:center;justify-items:center;min-height:100vh;padding:24px;box-sizing:border-box;background:var(--b);color:var(--s);font:16px/1.5 Inter,system-ui,sans-serif;text-align:center}h1{margin:20px 0 4px;color:var(--i);font:600 22px Sora,Inter,system-ui}p{margin:0 0 24px;max-width:32ch}a{display:inline-flex;align-items:center;min-height:48px;padding:0 24px;border-radius:8px;background:#b91c3c;color:#fff;font-weight:600;text-decoration:none}</style><svg width="56" viewBox="0 0 77 63" aria-hidden="true"><path fill="#b91c3c" d="M0 63A39.5 43.5 0 0 1 39.5 19.5V39A19.7 24 0 0 0 19.8 63ZM39.5 38H58.8A19.3 19.5 0 0 1 39.5 57.5Z"/><path fill="#e33c58" d="M39.5 0A37.5 38 0 0 1 77 38H58.8A19.3 18.7 0 0 0 39.5 19.3Z"/></svg><h1>Sem conexão</h1><p>É preciso internet para mostrar horários atualizados.</p><a href="">Tentar de novo</a>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') { if (!url.pathname.startsWith('/auth/')) e.respondWith(fetch(e.request).catch(() => OFFLINE.clone())); return; }
  if (!/^\/(shared|site|admin|icons)\/.+\.(js|css|woff2|png|svg)$/.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((r) => r || Response.error())));
});
