// Imagens (logotipo, capa, fotos). Aceita só JPEG, PNG e WebP, conferindo o conteúdo — não a extensão.
// O navegador já reduz antes de enviar; o servidor confere de novo formato, tamanho e dimensões.
import { db, EST, uid } from './db.js';
import { HttpError } from './http-error.js';

export const MAX_BYTES = 2 * 1024 * 1024;
const MAX_SIDE = 4000;

function inspect(b) {
  if (b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && b.toString('latin1', 12, 16) === 'IHDR') return { mime: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return { mime: 'image/webp', width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { mime: 'image/webp', width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const n = b.readUInt32LE(21); return { mime: 'image/webp', width: 1 + (n & 0x3fff), height: 1 + ((n >>> 14) & 0x3fff) }; }
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) break;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { mime: 'image/jpeg', width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

export function saveImage(ctx, bytes) {
  if (!ctx.perms.has('catalog.manage') && !ctx.perms.has('settings.manage')) throw new HttpError(403, 'Seu perfil não tem permissão para enviar imagens');
  if (!bytes.length) throw new HttpError(400, 'Envie um arquivo de imagem');
  const info = inspect(bytes);
  if (!info) throw new HttpError(415, 'Formato não aceito. Envie uma imagem JPG, PNG ou WebP.', { code: 'image_format' });
  if (!info.width || !info.height || info.width > MAX_SIDE || info.height > MAX_SIDE) throw new HttpError(400, `Imagem muito grande (máximo ${MAX_SIDE} × ${MAX_SIDE} pixels)`, { code: 'image_size' });
  const id = uid('m_');
  db.prepare('INSERT INTO media (id, establishment_id, mime, bytes, width, height, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, EST, info.mime, bytes, info.width, info.height, ctx.user.id, Date.now());
  return { id, url: `/media/${id}`, width: info.width, height: info.height };
}

export const getImage = (id) => db.prepare('SELECT mime, bytes FROM media WHERE id = ? AND establishment_id = ?').get(id, EST);
export const imageExists = (id) => Boolean(db.prepare('SELECT 1 FROM media WHERE id = ? AND establishment_id = ?').get(id, EST));

/** Apaga imagens que ficaram sem uso (envios abandonados ou fotos trocadas) depois de um dia. */
export function sweepImages(inUse) {
  const used = new Set([...inUse, ...db.prepare('SELECT photo FROM professionals WHERE photo IS NOT NULL UNION SELECT photo FROM products WHERE photo IS NOT NULL').all().map((r) => r.photo)]);
  for (const m of db.prepare('SELECT id FROM media WHERE establishment_id = ? AND created_at < ?').all(EST, Date.now() - 86400_000)) if (!used.has(m.id)) db.prepare('DELETE FROM media WHERE id = ?').run(m.id);
}
