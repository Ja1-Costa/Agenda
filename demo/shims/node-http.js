// node:http — em vez de abrir uma porta, entrega o handler para a ponte de mensagens da página.
export function createServer(handler) {
  return { on() { return this; }, listen(_port, cb) { globalThis.__NT_HANDLER = handler; cb?.(); return this; } };
}
