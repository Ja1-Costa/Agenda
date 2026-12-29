// Categorias de serviços ou de produtos.
import { esc } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { fail, field, onSubmit, sheet, toast, toggle } from '../../shared/ui.js';
import { api } from '../../shared/staff/session.js';

export async function categoriesSheet(kind, onDone) {
  let list;
  try { list = (await api(`categories?kind=${kind}`)).categories; } catch (err) { fail(err); return; }
  const s = sheet({
    title: kind === 'product' ? 'Categorias de produtos' : 'Categorias de serviços', sub: kind === 'service' ? 'Uma categoria inativa esconde todos os serviços dela.' : 'Uma categoria inativa esconde todos os produtos dela.',
    body: list.length ? `<div class="card"><ul>${list.map((c) => `<li><button class="row ${c.active ? '' : 'off'}" data-c="${esc(c.id)}"><span class="grow"><span class="title">${esc(c.name)}</span></span>${c.active ? '' : '<span class="tag">Inativa</span>'}${icon('right')}</button></li>`).join('')}</ul></div>` : '<p class="soft">Nenhuma categoria ainda.</p>',
    foot: `<button class="btn primary" data-c="">${icon('plus')} Nova categoria</button>`, onClose: onDone,
  });
  s.el.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) form(kind, list.find((c) => c.id === b.dataset.c), onDone); });
}
export function form(kind, c, onDone) {
  const s = sheet({
    title: c ? 'Editar categoria' : 'Nova categoria', form: true,
    body: `${field('name', 'Nome', { value: c?.name, attrs: 'maxlength="40" autocomplete="off"' })}${kind === 'service' ? toggle('asksDetails', 'Pedir local do corpo e tamanho', c?.asksDetails, 'Útil para tatuagem e piercing.') : ''}${c ? toggle('active', 'Ativa', c.active) : ''}`,
    foot: '<button class="btn primary" type="submit">Salvar</button>', onClose: () => categoriesSheet(kind, onDone),
  });
  onSubmit(s.el, async (f) => {
    await api(c ? `categories/${c.id}` : 'categories', { method: c ? 'PATCH' : 'POST', body: { ...(c ? { active: f.active.checked } : { kind }), name: f.name.value, ...(f.asksDetails ? { asksDetails: f.asksDetails.checked } : {}) } });
    s.close(true); toast('Categoria salva.'); categoriesSheet(kind, onDone);
  });
}
