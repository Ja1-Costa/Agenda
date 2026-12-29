// Normalização de telefones para E.164 (foco no Brasil), usada para deduplicar clientes
// e para montar links oficiais do WhatsApp (wa.me exige só dígitos, com código do país).
const VALID_DDD = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/**
 * Devolve "+55DDNNNNNNNNN" ou null quando o número não é reconhecível.
 * - aceita máscara, espaços, +55, 0 de longa distância e código de operadora (0 XX DD …);
 * - celular antigo com 8 dígitos começando em 6–9 ganha o nono dígito;
 * - números internacionais (+ e outro código de país) são mantidos só com dígitos.
 */
export function normalizePhone(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;
  let d = raw.replace(/\D/g, '');
  if (!d) return null;

  if (raw.startsWith('+') && !d.startsWith('55')) {
    return d.length >= 8 && d.length <= 15 ? `+${d}` : null; // outro país: confia no formato informado
  }
  if (d.startsWith('00')) d = d.slice(2);                        // 00 55 …
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if ((d.length === 13 || d.length === 14) && d.startsWith('0')) d = d.slice(3); // 0 + operadora (2) + DDD + número
  if ((d.length === 11 || d.length === 12) && d.startsWith('0')) d = d.slice(1);

  if (d.length !== 10 && d.length !== 11) return null;
  const ddd = Number(d.slice(0, 2));
  if (!VALID_DDD.has(ddd)) return null;
  let local = d.slice(2);
  if (local.length === 8 && /^[6-9]/.test(local)) local = `9${local}`; // celular sem o nono dígito
  if (local.length === 9 && !local.startsWith('9')) return null;
  return `+55${ddd}${local}`;
}

export const isMobile = (e164) => /^\+55\d{2}9\d{8}$/.test(e164 || '') || (e164 && !e164.startsWith('+55'));

/** "+5511987654321" → "(11) 98765-4321" */
export function formatPhone(e164) {
  if (!e164) return '';
  const m = /^\+55(\d{2})(\d{4,5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
