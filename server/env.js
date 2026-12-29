// Lê o .env da raiz, sem sobrescrever o que já veio do ambiente. Usado pelo servidor e pelos comandos de backup.
import { existsSync, readFileSync } from 'node:fs';

const file = new URL('../.env', import.meta.url);
if (!process.env.NT_IGNORE_DOTENV && existsSync(file)) {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
