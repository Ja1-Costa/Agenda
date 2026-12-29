// Limite de tentativas em memória (janela fixa). Suficiente para um único processo.
import { HttpError } from './http-error.js';

const buckets = new Map();
export function limit(key, max, windowMs) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > max) throw new HttpError(429, 'Muitas tentativas. Aguarde um pouco e tente de novo.', { code: 'rate_limited' });
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
}
