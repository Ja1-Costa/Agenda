// Categorias de serviços e de produtos, definidas pelo estabelecimento.
import { esc } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, fail, field, loading, onSubmit, sheet, toast, toggle } from '../../shared/ui.js';
import { api, loadCatalog } from '../session.js';

const KINDS = [['service', 'Serviços'], ['product', 'Produtos e adicionais']];
export async function render(el) {
  el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Categorias</h1></div><div id="cats">${loading(3)}</div></div>`;
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const lists = await Promise.all(KINDS.map(([k]) => api(`categories?kind=${k}`))), box = $('#cats');
  if (!box) return;
  box.innerHTML = `<div class="page">${KINDS.map(([kind, label], i) => { const list = lists[i].categories; return `<section><div class="sec-head"><h2>${label}</h2><button class="btn" data-k="${kind}">${icon('plus')} Nova</button></div>${list.length ? `<ul class="card">${list.map((c) => `<li><button class="row slim ${c.active ? '' : 'off'}" data-k="${kind}" data-c="${esc(c.id)}"><span class="grow title">${esc(c.name)}</span>${c.active ? '' : '<span class="tag">Inativa</span>'}${icon('right')}</button></li>`).join('')}</ul>` : '<p class="small muted">Nenhuma categoria ainda.</p>'}</section>`; }).join('')}</div>`;
  box.onclick = (e) => { const b = e.target.closest('[data-k]'); if (b) form(b.dataset.k, lists[KINDS.findIndex(([k]) => k === b.dataset.k)].categories.find((c) => c.id === b.dataset.c)); };
}
function form(kind, c) {
  const what = kind === 'product' ? 'produtos e adicionais' : 'serviços';
  const s = sheet({
    title: c ? 'Editar categoria' : `Nova categoria de ${what}`, form: true,
    body: `${field('name', 'Nome', { value: c?.name, attrs: 'maxlength="40" autocomplete="off"' })}${c ? toggle('active', 'Ativa', c.active, `Inativa esconde do site todos os ${what} dela.`) : ''}`,
    foot: '<button class="btn primary" type="submit">Salvar</button>',
  });
  onSubmit(s.el, async (f) => {
    await api(c ? `categories/${c.id}` : 'categories', { method: c ? 'PATCH' : 'POST', body: { ...(c ? { active: f.active.checked } : { kind }), name: f.name.value } });
    s.close(true); toast('Categoria salva.'); await loadCatalog(); await load().catch(fail);
  });
}
