// O mínimo do ambiente Node que o servidor espera encontrar.
export { Buffer } from './buffer.js';
export const process = {
  pid: 1, version: 'navegador', execPath: 'node', argv: ['node', 'simulacao'], platform: 'browser', exitCode: 0,
  env: { NODE_ENV: 'development', DEMO_MODE: 'true', PUBLIC_URL: 'https://empresa.example', NT_IGNORE_DOTENV: '1', LOG_LEVEL: 'warn', DB_FILE: '/dados/demo.db', TIMEZONE: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo' },
  on() { return this; }, once() { return this; }, exit() {}, cwd: () => '/', stdout: { write() {} }, stderr: { write() {} },
};
Number.prototype.unref = function unref() { return +this; }; // timers do navegador são números
