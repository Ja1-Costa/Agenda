// Server-Sent Events. O site só recebe avisos de horários e de catálogo; a equipe recebe também os da
// agenda. Nunca há dados pessoais nos eventos: eles só dizem "atualize".
const clients = new Set(); // { res, surface }
const SITE_TYPES = new Set(['slots', 'catalog']);

/** `alive`: reconfere a sessão a cada ping; quem perdeu o acesso deixa de receber. */
export function stream(req, res, surface, alive = () => true) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  const c = { res, surface };
  clients.add(c);
  const ping = setInterval(() => { if (alive()) res.write(': ping\n\n'); else res.end(); }, 25_000);
  req.on('close', () => { clearInterval(ping); clients.delete(c); });
}

export function broadcast(event) {
  const msg = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of clients) if (c.surface === 'staff' || SITE_TYPES.has(event.type)) c.res.write(msg);
}
