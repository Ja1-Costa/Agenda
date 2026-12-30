// O que liga o servidor ao objeto durável: armazenamento atual, variáveis de ambiente e tarefas periódicas.
let ctx = null;
const jobs = [], native = globalThis.setInterval.bind(globalThis);
let booting = true;

export const env = {};
export const storage = () => ctx.storage;
export function use(current, vars) { ctx = current; Object.assign(env, vars); }
export const started = () => { booting = false; };

/**
 * As tarefas do servidor (varrer reservas vencidas, imagens sem uso...) são registradas ao iniciar. Um relógio ligado o dia todo
 * manteria o objeto acordado sem necessidade; elas rodam quando chega um pedido e já passou o intervalo delas.
 */
export function setInterval(fn, ms, ...args) {
  if (!booting) return native(fn, ms, ...args);
  jobs.push({ fn, ms, last: 0 });
  return { unref() { return this; } };
}
export function due() {
  const now = Date.now(), list = jobs.filter((j) => now - j.last >= j.ms);
  for (const j of list) j.last = now;
  return list.map((j) => j.fn);
}
