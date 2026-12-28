// Server-Sent Events: avisa os navegadores abertos quando a agenda muda,
// para que um horário reservado por outra pessoa suma da tela na hora.
const clients = new Set();

export function stream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
}

/** Só tipos e IDs públicos — nunca dados de clientes. */
export function broadcast(event) {
  const msg = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of clients) res.write(msg);
}
