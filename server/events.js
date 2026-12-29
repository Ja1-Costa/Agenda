// Server-Sent Events por estabelecimento. O site só recebe avisos de disponibilidade e de catálogo;
// o painel recebe também avisos de agenda e de lista de espera. Nunca há dados pessoais nos eventos.
const clients = new Set(); // { res, estId, surface }
const SITE_TYPES = new Set(['slots', 'catalog', 'settings']);

export function stream(req, res, { estId, surface }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const c = { res, estId, surface };
  clients.add(c);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); clients.delete(c); });
}

export function broadcast(event, estId) {
  const msg = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of clients) {
    if (c.estId !== estId) continue;
    if (c.surface === 'site' && !SITE_TYPES.has(event.type)) continue;
    c.res.write(msg);
  }
}
