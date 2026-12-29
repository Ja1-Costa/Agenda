// Service worker único dos três ambientes. Guarda SÓ arquivos estáticos (sempre conferindo a rede primeiro);
// respostas da API, imagens e dados de clientes nunca vão para o cache. Sem conexão, mostra um aviso.
const CACHE = 'agenda-v5';
const OFFLINE = new Response('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Sem conexão</title><body style="font:16px system-ui;display:grid;place-content:center;min-height:90vh;text-align:center;padding:24px;"><h1 style="font-size:22px">Sem conexão</h1><p>A agenda precisa de internet para mostrar horários atualizados.</p><p><a href="" style="color:inherit;font-weight:600">Tentar de novo</a></p>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== CACHE).map((x) => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (e.request.mode === 'navigate') { if (!url.pathname.startsWith('/auth/')) e.respondWith(fetch(e.request).catch(() => OFFLINE.clone())); return; }
  if (!/^\/(shared|site|admin|icons)\/.+\.(js|css|woff2|png)$/.test(url.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return r; }).catch(() => caches.match(e.request).then((r) => r || Response.error())));
});
