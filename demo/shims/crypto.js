// node:crypto síncrono, sobre as bibliotecas auditadas @noble.
import { sha256 } from '@noble/hashes/sha256'; import { sha1 } from '@noble/hashes/sha1'; import { hmac } from '@noble/hashes/hmac'; import { gcm } from '@noble/ciphers/aes';
import { Buffer } from './buffer.js';
const ALG = { sha256, sha1 }, b = (d, e) => (typeof d === 'string' ? Buffer.from(d, e) : d), out = (x, e) => (e ? Buffer.from(x).toString(e) : Buffer.from(x));
export const randomBytes = (n) => { const x = Buffer.alloc(n); crypto.getRandomValues(x); return x; };
export const randomUUID = () => crypto.randomUUID();
export const createHash = (a) => { const h = ALG[a].create(); return { update(d, e) { h.update(b(d, e)); return this; }, digest: (e) => out(h.digest(), e) }; };
export const createHmac = (a, k) => { const h = hmac.create(ALG[a], b(k)); return { update(d, e) { h.update(b(d, e)); return this; }, digest: (e) => out(h.digest(), e) }; };
export function timingSafeEqual(x, y) { if (x.length !== y.length) throw new RangeError('tamanhos diferentes'); let r = 0; for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i]; return r === 0; }
export function createCipheriv(_a, key, iv) { const p = []; let aad, tag; return { setAAD(x) { aad = x; }, update(x) { p.push(b(x)); return Buffer.alloc(0); }, final() { const r = gcm(key, iv, aad).encrypt(Buffer.concat(p)); tag = Buffer.from(r.slice(-16)); return Buffer.from(r.slice(0, -16)); }, getAuthTag: () => tag }; }
export function createDecipheriv(_a, key, iv) { const p = []; let aad, tag; return { setAAD(x) { aad = x; }, setAuthTag(x) { tag = x; }, update(x) { p.push(b(x)); return Buffer.alloc(0); }, final: () => Buffer.from(gcm(key, iv, aad).decrypt(Buffer.concat([...p, tag]))) }; }
const none = () => { throw new Error('indisponível na simulação'); };
export { none as createPublicKey, none as verify, none as scryptSync, none as hkdfSync };
