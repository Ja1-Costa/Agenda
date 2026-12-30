// Limite de tentativas em memória (janela fixa). Suficiente para um único processo.
import { config } from './config.js';
import { HttpError } from './http-error.js';

const buckets = new Map();
export function limit(key, max, windowMs) {
  const now = Date.now();
  if (buckets.size > 10_000) for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
  const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++b.n > max) throw new HttpError(429, 'Muitas tentativas. Aguarde um pouco e tente de novo.', { code: 'rate_limited', retryAfter: Math.ceil((b.reset - now) / 1000) });
}

/**
 * IP do cliente. Atrás de um proxy (TRUST_PROXY=true) vale o último X-Forwarded-For, que é o que o proxy acrescentou.
 * Com a Cloudflare na frente (TRUST_PROXY=cloudflare) esse último seria a própria Cloudflare, igual para todo mundo: vale o
 * CF-Connecting-IP. Só é confiável se ninguém alcançar o servidor sem passar por ela (docs/HOSPEDAGEM.md).
 */
export function clientIp(req) {
  if (config.cloudflare) {
    const ip = String(req.headers['cf-connecting-ip'] || '').trim();
    if (ip) return ip.slice(0, 64);
  }
  if (config.trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    if (fwd) return fwd.slice(0, 64);
  }
  return (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
}
