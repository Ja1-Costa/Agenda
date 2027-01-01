// Produtos: vitrine simples (sem estoque nem venda).
import { bindCategory, categoryError, categoryField, saveCategory } from '../category-field.js';
import { esc, money } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, bindPhotos, empty, field, invalid, loading, onSubmit, parseMoney, photoField, sheet, toast, toggle } from '../../shared/ui.js';
import { api, loadCatalog } from '../session.js';

const L = { q: '', cat: '', off: false };
let D = null;
export async function render(el) {
  el.innerHTML = `<div class="page"><div class="page-head"><h1>Produtos e adicionais</h1><button class="btn primary" id="new">${icon('plus')} <span>Novo<span class="hide-sm"> item</span></span></button></div>
    <div class="search">${icon('search')}<input class="input" type="search" id="q" value="${esc(L.q)}" placeholder="Buscar item" aria-label="Buscar item" /></div><div class="chips" id="chips"></div><div id="list">${loading(4)}</div></div>`;
  $('#new', el).onclick = () => form(null);
  $('#q', el).oninput = (e) => { L.q = e.target.value; draw(); };
  $('#chips', el).onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; if (b.dataset.c === 'off') L.off = !L.off; else L.cat = L.cat === b.dataset.c ? '' : b.dataset.c; draw(); };
  $('#list', el).onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) form(D.products.find((s) => s.id === b.dataset.id)); };
  await load();
}
async function load() { D = await api('products'); draw(); }
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const thumb = (p) => (p.photo ? `<img class="avatar sq" src="/media/${esc(p.photo)}" alt="" />` : `<span class="avatar sq">${icon('box')}</span>`);
function draw() {
  const box = $('#list');
  if (!box || !D) return;
  const off = D.products.filter((p) => !p.active).length;
  $('#chips').innerHTML = `${D.categories.map((c) => `<button class="chip" data-c="${esc(c.id)}" aria-pressed="${L.cat === c.id}">${esc(c.name)}</button>`).join('')}${off || L.off ? `<button class="chip" data-c="off" aria-pressed="${L.off}">Inativos <span class="muted">${off}</span></button>` : ''}`;
  const list = D.products.filter((p) => (L.off ? !p.active : p.active) && (!L.cat || p.categoryId === L.cat) && fold(p.name).includes(fold(L.q)));
  box.innerHTML = list.length ? `<div class="card"><ul>${list.map((p) => `<li><button class="row ${p.active ? '' : 'off'}" data-id="${esc(p.id)}">${thumb(p)}<span class="grow"><span class="title">${esc(p.name)}</span><span class="small muted">${esc(D.categories.find((c) => c.id === p.categoryId)?.name || 'Sem categoria')}</span></span><span class="strong num">${money(p.price)}</span>${icon('right')}</button></li>`).join('')}</ul></div>` : `<div class="card">${empty('box', D.products.length ? 'Nenhum item encontrado.' : 'O que você cadastrar aparece na página do estabelecimento, e o cliente pode pedir junto com o horário.')}</div>`;
}
function form(x) {
  const s = sheet({
    title: x ? 'Editar item' : 'Novo item', size: 'full', form: true,
    body: `${photoField('photo', 'Foto', { name: x?.name || 'P', photo: x?.photo }, { shape: 'sq' })}${field('name', 'Nome', { value: x?.name, attrs: 'maxlength="80" autocomplete="off"' })}
      <div class="cols" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,140px),1fr))">${field('price', 'Preço', { type: 'money', value: x ? x.price : '', attrs: 'placeholder="0,00"' })}${categoryField(D.categories, { value: x?.categoryId || L.cat, none: 'Sem categoria' })}</div>
      ${field('description', 'Descrição', { type: 'textarea', value: x?.description, optional: true, attrs: 'maxlength="400"' })}${toggle('withBooking', 'Pode ser pedido com o horário', x ? x.withBooking : true, 'O cliente escolhe ao confirmar, e a equipe vê na agenda.')}${x ? toggle('active', 'Ativo', x.active, 'Inativo some do site.') : ''}`,
    foot: '<button class="btn primary" type="submit">Salvar</button>',
  });
  bindPhotos(s.el, 'photo', { max: 1000 });
  bindCategory(s.el);
  onSubmit(s.el, async (f) => {
    const price = parseMoney(f.price.value), bad = {};
    if (f.name.value.trim().length < 2) bad.name = 'Informe o nome';
    if (price === null) bad.price = 'Informe o preço, ex.: 49,90';
    if (categoryError(f)) bad.category = categoryError(f);
    if (Object.keys(bad).length) throw invalid(bad);
    const categoryId = await saveCategory(f, 'product');
    await api(x ? `products/${x.id}` : 'products', { method: x ? 'PATCH' : 'POST', body: { name: f.name.value, price, categoryId, description: f.description.value, photo: f.photo.value || null, withBooking: f.withBooking.checked, ...(x ? { active: f.active.checked } : {}) } });
    s.close(true); toast('Item salvo.'); await loadCatalog(); await load();
  });
}
