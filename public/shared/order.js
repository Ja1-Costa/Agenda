// Pedido junto com o horário: escolha de quantidades e texto curto. Igual para o cliente e para a equipe.
import { esc, money } from './core.js';
import { icon } from './icons.js';
import { $ } from './ui.js';

export const orderText = (items = []) => items.map((i) => `${i.qty} ${i.name}`).join(', ');
export const orderTotal = (items = []) => items.reduce((t, i) => t + Math.round(i.price * 100) * i.qty, 0) / 100;
/** Selo para listas e agenda. Vazio quando não há pedido. */
export const orderTag = (items) => (items?.length ? `<span class="order">${icon('box')}<span><span class="sr">Pedido: </span>${esc(orderText(items))}</span></span>` : '');

/** Cardápio de agora mais o que já estava pedido, mesmo que tenha saído dele. */
export const menuFor = (products, items = []) => [...items.filter((i) => !products.some((p) => p.id === i.id)), ...products.map((p) => ({ ...p, price: items.find((i) => i.id === p.id)?.price ?? p.price }))];
export const orderPicker = (menu, items = []) => `<ul class="order-list">${menu.map((p) => {
  const n = items.find((i) => i.id === p.id)?.qty || 0;
  return `<li data-item="${esc(p.id)}"><span class="grow"><span class="title">${esc(p.name)}</span><span class="small muted">${p.price ? money(p.price) : 'Grátis'}</span></span>
    <span class="stepper"><button type="button" class="icon-btn" data-step="-1" aria-label="Tirar ${esc(p.name)}" ${n ? '' : 'hidden'}>${icon('minus')}</button><output aria-label="Quantidade de ${esc(p.name)}" ${n ? '' : 'hidden'}>${n}</output><button type="button" class="icon-btn" data-step="1" aria-label="Adicionar ${esc(p.name)}" ${n >= 10 ? 'disabled' : ''}>${icon('plus')}</button></span></li>`;
}).join('')}</ul>`;
/** Liga os botões. `change` recebe [{ id, name, price, qty }] a cada toque. */
export function bindOrder(root, menu, items, change) {
  const qty = new Map(items.map((i) => [i.id, i.qty]));
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const li = b.closest('[data-item]'), id = li.dataset.item, n = Math.max(0, Math.min(10, (qty.get(id) || 0) + Number(b.dataset.step)));
    qty.set(id, n);
    const [less, more] = [$('[data-step="-1"]', li), $('[data-step="1"]', li)], out = $('output', li);
    out.textContent = n; out.hidden = less.hidden = !n; more.disabled = n >= 10;
    if (!n) more.focus({ preventScroll: true });
    change(menu.filter((p) => qty.get(p.id)).map((p) => ({ id: p.id, name: p.name, price: p.price, qty: qty.get(p.id) })));
  });
}
export const orderBody = (items) => items.map(({ id, qty, price }) => ({ id, qty, price }));
