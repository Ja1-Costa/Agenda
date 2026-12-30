// node:path, node:url, node:http, node:async_hooks, node:child_process
export const join = (...p) => p.join('/').replace(/\/+/g, '/'), normalize = (p) => p, resolve = (...p) => join(...p);
export const dirname = (p) => p.replace(/\/[^/]*$/, '') || '/', basename = (p) => p.split('/').pop(), extname = (p) => (p.match(/\.[^./]+$/) || [''])[0];
export const fileURLToPath = (u) => new URL(u).pathname, pathToFileURL = (p) => new URL(`file://${p}`);
export const createServer = (handler) => ({ on() { return this; }, close() {}, listen(_p, cb) { globalThis.__SIM_HANDLER = handler; cb?.(); return this; } });
export class AsyncLocalStorage { run(_s, fn) { return fn(); } getStore() { return undefined; } }
export const execFile = (_f, _a, _o, cb) => cb(new Error('sem processos na simulação'), '', '');
