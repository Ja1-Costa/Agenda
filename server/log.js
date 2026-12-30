// Log em uma linha por evento: horário, nível, evento e campos. Nunca registra tokens, cookies ou corpos.
import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.js';

/** Identificador da requisição em curso: aparece em toda linha de log que ela gerar, na resposta (X-Request-Id) e no código de erro. */
export const request = new AsyncLocalStorage();

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const max = LEVELS[config.logLevel] ?? 2;
const fmt = (v) => (typeof v === 'string' ? (/[\s"=]/.test(v) ? JSON.stringify(v.slice(0, 500)) : v) : JSON.stringify(v));

function write(level, event, fields = {}) {
  if (LEVELS[level] > max) return;
  const extra = Object.entries({ req: request.getStore()?.id, ...fields }).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${fmt(v)}`).join(' ');
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`${new Date().toISOString()} ${level.toUpperCase()} ${event}${extra ? ` ${extra}` : ''}`);
}
export const log = {
  error: (e, f) => write('error', e, f), warn: (e, f) => write('warn', e, f),
  info: (e, f) => write('info', e, f), debug: (e, f) => write('debug', e, f),
};
