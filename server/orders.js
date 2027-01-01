// Pedido junto com o horário: o que a pessoa quer encontrar quando chegar. Só informa a equipe. Não soma no faturamento nem na
// comissão, não controla estoque e é pago no local.
import { db, EST } from './db.js';
import { HttpError } from './http-error.js';
import { v } from './validate.js';

const MAX_QTY = 10, one = { id: v.id(), qty: v.int(1, MAX_QTY, `Use de 1 a ${MAX_QTY} unidades`), price: v.number(0, 1e6) };
/** [{ id, qty, price }] — price é o que a pessoa viu na tela. */
export const orderRule = () => (x) => {
  if (!Array.isArray(x) || x.length > 20) return { error: 'Pedido inválido' };
  const out = new Map();
  for (const i of x) {
    const r = {};
    for (const k of Object.keys(one)) { const got = one[k](i?.[k]); if (got.error) return got; r[k] = got.value; }
    if (out.has(r.id)) return { error: 'Produto repetido no pedido' };
    out.set(r.id, r);
  }
  return { value: [...out.values()] };
};
export const orderOf = (bookingId) => db.prepare('SELECT product_id AS id, name, price, qty FROM booking_items WHERE booking_id = ? ORDER BY rowid').all(bookingId).map((x) => ({ ...x }));
export const orderText = (items) => items.map((i) => `${i.qty} ${i.name}`).join(', ');

/** Grava o pedido inteiro, dentro da transação de quem chama. O que já estava pedido mantém o preço combinado, mesmo fora do cardápio. */
export function saveOrder(bookingId, items) {
  const before = new Map(orderOf(bookingId).map((x) => [x.id, x]));
  const find = db.prepare(`SELECT p.* FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ? AND p.establishment_id = ? AND p.active = 1 AND p.with_booking = 1 AND COALESCE(c.active, 1) = 1`);
  const rows = items.map((i) => {
    const old = before.get(i.id);
    if (old) return { ...old, qty: i.qty };
    const p = find.get(i.id, EST);
    if (!p || p.price !== i.price) throw new HttpError(409, p ? `O preço de ${p.name} mudou. Confira o pedido.` : 'Um produto do pedido não está mais disponível. Confira o pedido.', { code: 'order_changed' });
    return { id: p.id, name: p.name, price: p.price, qty: i.qty };
  });
  db.prepare('DELETE FROM booking_items WHERE booking_id = ?').run(bookingId);
  for (const r of rows) db.prepare('INSERT INTO booking_items (booking_id, product_id, name, price, qty) VALUES (?,?,?,?,?)').run(bookingId, r.id, r.name, r.price, r.qty);
}
