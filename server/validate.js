// Validação dos dados recebidos pela API. Regras estritas: nada é convertido "por sorte"
// (null, "", [] ou "12abc" não viram número). Erros de campo voltam juntos em `fields`.
import { HttpError } from './http-error.js';

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function object(v) {
  if (!isObject(v)) throw new HttpError(400, 'Envie um objeto JSON', { code: 'invalid_body' });
  return v;
}

const fail = (message) => ({ error: message });
const ok = (value) => ({ value });
const RE = {
  id: /^[A-Za-z0-9_-]{1,64}$/, email: /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/, date: /^\d{4}-\d{2}-\d{2}$/, time: /^([01]\d|2[0-3]):[0-5]\d$/, hex: /^#[0-9a-f]{6}$/i,
};
const realDate = (s) => { const [y, m, d] = s.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, d)); return x.getUTCMonth() === m - 1 && x.getUTCDate() === d; };
// Controles (exceto quebra de linha/tab) e marcas de direção não entram em textos
const clean = (s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();

/* Cada regra recebe o valor bruto e devolve { value } ou { error }. */
export const v = {
  text: (max, { min = 0, label } = {}) => (x) => {
    if (typeof x !== 'string') return fail('Texto inválido');
    const s = clean(x);
    if (s.length < min) return fail(min === 1 ? 'Campo obrigatório' : `Use ao menos ${min} caracteres`);
    if (s.length > max) return fail(`${label || 'Texto'} muito longo (máximo ${max} caracteres)`);
    return ok(s);
  },
  number: (min, max, { decimals = 2, message } = {}) => (x) => {
    if (typeof x !== 'number' || !Number.isFinite(x)) return fail(message || 'Informe um número');
    if (x < min || x > max) return fail(message || `Use um valor entre ${min} e ${max}`);
    return ok(Math.round(x * 10 ** decimals) / 10 ** decimals);
  },
  int: (min, max, message) => (x) => (typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? ok(x) : fail(message || `Use um número inteiro entre ${min} e ${max}`)),
  bool: () => (x) => (typeof x === 'boolean' ? ok(x) : fail('Valor deve ser verdadeiro ou falso')),
  oneOf: (list, message) => (x) => (list.includes(x) ? ok(x) : fail(message || 'Opção inválida')),
  id: () => (x) => (typeof x === 'string' && RE.id.test(x) ? ok(x) : fail('Identificador inválido')),
  email: () => (x) => { const s = typeof x === 'string' ? x.trim().toLowerCase() : ''; return RE.email.test(s) && s.length <= 160 ? ok(s) : fail('E-mail inválido'); },
  date: () => (x) => (typeof x === 'string' && RE.date.test(x) && realDate(x) ? ok(x) : fail('Data inválida')),
  time: () => (x) => (typeof x === 'string' && RE.time.test(x) ? ok(x) : fail('Horário inválido')),
  color: () => (x) => (typeof x === 'string' && RE.hex.test(x) ? ok(x.toLowerCase()) : fail('Cor inválida')),
  url: () => (x) => {
    const s = typeof x === 'string' ? x.trim() : '';
    try { const u = new URL(s); if (u.protocol === 'https:' && s.length <= 300) return ok(u.href); } catch { /* inválida */ }
    return fail('Use um endereço completo começando com https://');
  },
  list: (rule, maxItems) => (x) => {
    if (!Array.isArray(x) || x.length > maxItems) return fail(`Lista inválida (máximo ${maxItems})`);
    const out = [];
    for (const item of x) { const r = rule(item); if (r.error) return r; out.push(r.value); }
    return ok(out);
  },
  /** Aceita null (ou texto vazio) como "sem valor". */
  nullable: (rule) => (x) => (x === null || x === '' ? ok(null) : rule(x)),
};

/**
 * Lê só os campos do esquema. `required` exige presença; os demais só entram se enviados.
 * Campos desconhecidos são ignorados e nunca chegam ao banco.
 */
export function parse(body, schema, { required = [] } = {}) {
  object(body);
  const out = {}, fields = {};
  for (const [k, rule] of Object.entries(schema)) {
    if (!Object.hasOwn(body, k) || body[k] === undefined) {
      if (required.includes(k)) fields[k] = 'Campo obrigatório';
      continue;
    }
    const r = rule(body[k]);
    if (r.error) fields[k] = r.error; else out[k] = r.value;
  }
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { code: 'validation', fields });
  return out;
}
