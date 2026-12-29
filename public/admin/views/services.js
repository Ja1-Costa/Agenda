// Serviços: lista de leitura, busca e filtro; a edição abre em formulário próprio.
import { duration, esc, priceLabel } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, checkbox, empty, field, invalid, loading, onSubmit, parseMoney, parseNumber, sheet, toast, toggle } from '../../shared/ui.js';
import { api, loadCatalog, T } from '../../shared/staff/session.js';
import { categoriesSheet } from './categories.js';

const L = { q: '', cat: '', off: false };
export async function render(el) {
  el.innerHTML = `<div class="page" style="gap:16px"><div class="page-head" style="margin:0"><h1>Serviços</h1><div class="cluster"><button class="btn" id="cats">Categorias</button><button class="btn primary" id="new">${icon('plus')} <span>Novo<span class="hide-sm"> serviço</span></span></button></div></div>
    <div class="search">${icon('search')}<input class="input" type="search" id="q" value="${esc(L.q)}" placeholder="Buscar serviço" aria-label="Buscar serviço" /></div><div class="chips" id="chips"></div><div id="list">${loading(4)}</div></div>`;
  $('#new', el).onclick = () => form(null);
  $('#cats', el).onclick = () => categoriesSheet('service', reload);
  $('#q', el).oninput = (e) => { L.q = e.target.value; draw(); };
  $('#chips', el).onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; if (b.dataset.c === 'off') L.off = !L.off; else L.cat = L.cat === b.dataset.c ? '' : b.dataset.c; draw(); };
  $('#list', el).onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) form(T.cat.services.find((s) => s.id === b.dataset.id)); };
  draw();
}
const reload = async () => { await loadCatalog(); draw(); };
export const refresh = () => draw();
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

function draw() {
  const box = $('#list');
  if (!box || !$('#chips')) return;
  const { services, categories, pros } = T.cat, off = services.filter((s) => !s.active).length;
  $('#chips').innerHTML = `${categories.map((c) => `<button class="chip" data-c="${esc(c.id)}" aria-pressed="${L.cat === c.id}">${esc(c.name)}</button>`).join('')}${off ? `<button class="chip" data-c="off" aria-pressed="${L.off}">Inativos <span class="muted">${off}</span></button>` : ''}`;
  const list = services.filter((s) => (L.off ? !s.active : s.active) && (!L.cat || s.category_id === L.cat) && fold(s.name).includes(fold(L.q)));
  const groups = categories.map((c) => [c, list.filter((s) => s.category_id === c.id)]).filter(([, l]) => l.length);
  box.innerHTML = groups.length ? `<div class="stack">${groups.map(([c, l]) => `<section class="card"><div class="head"><h2>${esc(c.name)}</h2>${c.active ? '' : '<span class="tag">Categoria inativa</span>'}</div><ul>${l.map((s) => { const n = pros.filter((p) => p.active && p.services.includes(s.id)); return `<li><button class="row ${s.active ? '' : 'off'}" data-id="${esc(s.id)}"><span class="grow"><span class="title">${esc(s.name)}</span><span class="small muted">${duration(s.duration)}${s.expected_days ? ` · volta em ${s.expected_days} dias` : ''}</span>${s.active && !n.length ? '<span class="small" style="color:var(--warn)">Ninguém realiza: não aparece no site</span>' : ''}</span><span class="strong num">${priceLabel(s.price)}</span>${icon('right')}</button></li>`; }).join('')}</ul></section>`).join('')}</div>`
    : `<div class="card">${empty('tag', services.length ? 'Nenhum serviço encontrado.' : 'Cadastre o primeiro serviço para abrir a agenda aos clientes.')}</div>`;
}

function form(x) {
  const firstOne = !T.cat.categories.length;
  const lens = []; for (let m = 15; m <= 600; m += 15) lens.push([m, duration(m)]);
  const s = sheet({
    title: x ? 'Editar serviço' : 'Novo serviço', size: 'full', form: true,
    body: `${field('name', 'Nome', { value: x?.name, attrs: 'maxlength="80" autocomplete="off"' })}${firstOne ? field('category', 'Categoria', { attrs: 'maxlength="40" autocomplete="off" placeholder="Ex.: Cabelo"', hint: 'Agrupa os serviços na página do cliente.' }) : field('categoryId', 'Categoria', { type: 'select', options: T.cat.categories.map((c) => [c.id, c.name]), value: x?.category_id || L.cat })}
      <div class="cols" style="grid-template-columns:1fr 1fr">${field('price', 'Preço', { type: 'money', value: x ? x.price : '', attrs: 'placeholder="0,00"' })}${field('duration', 'Duração', { type: 'select', options: lens, value: x?.duration || 30 })}</div>
      ${field('description', 'Descrição', { type: 'textarea', value: x?.description, optional: true, attrs: 'maxlength="300" rows="2" style="min-height:72px"' })}
      ${field('expectedDays', 'Cliente costuma voltar em', { value: x?.expected_days ?? '', optional: true, suffix: 'dias', attrs: 'inputmode="numeric" autocomplete="off"', hint: 'Usado no CRM. Deixe em branco se não tem retorno periódico, como tatuagem.' })}
      <div class="field" data-field="pros"><span class="label">Quem realiza</span><div>${T.cat.pros.filter((p) => p.active || p.services.includes(x?.id)).map((p) => checkbox('pro', `<span style="display:flex;align-items:center;gap:10px">${avatar(p, 'sm')} ${esc(p.name)}</span>`, x ? p.services.includes(x.id) : true, { value: p.id })).join('') || '<p class="small muted">Nenhum colaborador cadastrado.</p>'}</div></div>
      ${x ? toggle('active', 'Ativo', x.active, 'Inativo some do site. O histórico é mantido.') : ''}`,
    foot: '<button class="btn primary" type="submit">Salvar</button>',
  });
  onSubmit(s.el, async (f, el) => {
    const price = parseMoney(f.price.value), days = parseNumber(f.expectedDays.value), bad = {};
    if (f.name.value.trim().length < 2) bad.name = 'Informe o nome';
    if (price === null) bad.price = 'Informe o preço, ex.: 60,00';
    if (firstOne && f.category.value.trim().length < 2) bad.category = 'Dê um nome à categoria';
    if (days !== null && !Number.isInteger(days)) bad.expectedDays = 'Use um número de dias';
    if (Object.keys(bad).length) throw invalid(bad);
    if (firstOne && !T.cat.categories.length) { await api('categories', { method: 'POST', body: { kind: 'service', name: f.category.value } }); await loadCatalog(); }
    await api(x ? `services/${x.id}` : 'services', { method: x ? 'PATCH' : 'POST', body: { name: f.name.value, categoryId: firstOne ? T.cat.categories[0].id : f.categoryId.value, price, duration: Number(f.duration.value), description: f.description.value, expectedDays: days, pros: [...el.querySelectorAll('[name=pro]:checked')].map((i) => i.value), ...(x ? { active: f.active.checked } : {}) } });
    s.close(true); toast('Serviço salvo.'); await reload();
  });
}
