// O mesmo servidor do TeuRitmo, dentro do Cloudflare. As telas saem dos arquivos estáticos; todo o resto vai para UM objeto
// durável, que guarda o banco SQLite. Um objeto atende um pedido por vez: é o que mantém a trava contra dois agendamentos no mesmo horário.
import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { boot, due, use } from './dist/server.js';

export class Estabelecimento extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Se o objeto renasce no mesmo processo, o servidor já está carregado e só passa a usar o armazenamento atual
    use(ctx, Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string')));
    ctx.blockConcurrencyWhile(async () => { this.handler = boot(); });
  }

  async fetch(request) {
    for (const job of due()) this.ctx.waitUntil(Promise.resolve().then(job)); // tarefas periódicas: em dia sempre que há movimento
    const url = new URL(request.url), headers = Object.fromEntries(request.headers), body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
    headers.host = url.host;
    return new Promise((resolve) => {
      const closers = [], out = new Headers();
      let status = 200, stream = null, sent = false;
      const close = () => { closers.splice(0).forEach((f) => f()); };
      const req = {
        method: request.method, url: url.pathname + url.search, headers, complete: true, socket: { remoteAddress: '' },
        on(ev, fn) { if (ev === 'close') closers.push(fn); return this; },
        async* [Symbol.asyncIterator]() { if (body) yield body; },
      };
      const res = {
        statusCode: 200, headersSent: false, on() { return this; },
        setHeader(k, v) { out.delete(k); for (const x of [].concat(v)) out.append(k, x); },
        getHeader: (k) => (k.toLowerCase() === 'set-cookie' ? out.getSetCookie() : out.get(k) ?? undefined),
        writeHead(st, h = {}) { status = this.statusCode = st; this.headersSent = true; for (const [k, v] of Object.entries(h)) if (!/^(connection|content-length)$/i.test(k)) this.setHeader(k, v); return this; },
        /** Só os avisos em tempo real escrevem aos poucos: a resposta começa aqui e continua aberta. */
        write(chunk) {
          if (!sent) {
            sent = true;
            resolve(new Response(new ReadableStream({ start: (c) => { stream = c; }, cancel: () => { stream = null; close(); } }), { status, headers: out }));
          }
          try { stream?.enqueue(Buffer.from(String(chunk))); } catch { stream = null; close(); }
          return Boolean(stream);
        },
        end(chunk) {
          if (stream) { try { stream.close(); } catch { /* já fechado */ } stream = null; close(); return; }
          if (!sent) { sent = true; resolve(new Response(chunk === undefined || request.method === 'HEAD' || [204, 304].includes(status) ? null : chunk, { status, headers: out })); }
        },
        destroy() { this.end(); },
      };
      this.handler(req, res);
    });
  }
}

const SERVER = /^\/(api|auth|media|painel|equipe)(\/|$)|^\/(brand\.css|healthz|admin)$|^\/manifest-(site|admin)\.webmanifest$/;
const server = (env) => env.SERVIDOR.get(env.SERVIDOR.idFromName('principal'), { locationHint: 'sam' });
export default {
  async fetch(request, env) {
    if (!SERVER.test(new URL(request.url).pathname)) return env.ASSETS.fetch(request);
    return server(env).fetch(request);
  },
  async scheduled(_event, env) { await server(env).fetch(new URL('/healthz', env.PUBLIC_URL).href); },
};
