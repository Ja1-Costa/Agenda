// Chaves e cifra autenticada (AES-256-GCM), sem depender da configuração: servem ao cofre do banco e aos backups.
// Cada chave tem um identificador (kid) derivado dela mesma. Ele fica junto do dado cifrado e permite trocar a chave aos poucos.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const splitKeys = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

/** Deriva a chave de um uso. O mesmo segredo nunca é usado diretamente, nem serve a dois usos. */
export function makeKey(secret, purpose) {
  const key = createHash('sha256').update(`${purpose}|${secret}`).digest();
  return { key, kid: createHash('sha256').update('kid|').update(key).digest('hex').slice(0, 8) };
}

/** O rótulo (aad) também é autenticado: trocar o kid ou o formato invalida o dado. */
export function encrypt({ key }, plain, aad = '') {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
/** Lança erro se a chave não for a certa ou se um único bit tiver mudado. */
export function decrypt({ key }, raw, aad = '') {
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
