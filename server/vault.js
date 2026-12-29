// Cofre: cifra (AES-256-GCM) os segredos guardados no banco — tokens do Google e chaves do MFA.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

const PREFIX = 'enc1:';
let cached = null;

function key() {
  if (cached) return cached;
  let secret = config.tokenKey;
  if (!secret) {
    // Desenvolvimento: chave gerada uma vez e guardada fora do banco, legível só pelo dono do processo
    const file = `${config.dbFile}.key`;
    if (existsSync(file)) secret = readFileSync(file, 'utf8').trim();
    else {
      secret = randomBytes(32).toString('hex');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    }
  }
  cached = createHash('sha256').update(`agenda-vault|${secret}`).digest();
  return cached;
}

export const isSealed = (s) => typeof s === 'string' && s.startsWith(PREFIX);

export function seal(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

/** Devolve null se o segredo não puder ser aberto (chave trocada ou dado adulterado). */
export function open(sealed) {
  if (!isSealed(sealed)) return null;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64url');
    const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}
