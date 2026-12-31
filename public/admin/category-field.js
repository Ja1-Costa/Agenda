// Escolha da categoria nos formulários de serviço e de produto, com "Nova categoria" ali mesmo.
import { $, field, invalid } from '../shared/ui.js';
import { api } from './session.js';

const NEW = '+nova';
/** `none`: texto da opção sem categoria (só produtos). Sem nenhuma categoria ainda e sem essa opção, já abre pedindo o nome. */
export const categoryField = (list, { value, none = '', hint = '' } = {}) => {
  const typing = !list.length && !none, options = [...(none ? [['', none]] : []), ...list.map((c) => [c.id, c.name]), [NEW, '+ Nova categoria']];
  return `<div class="stack tight" data-category>${typing ? '' : field('categoryId', 'Categoria', { type: 'select', options, value })}<div data-new-category ${typing ? '' : 'hidden'}>${field('category', typing ? 'Categoria' : 'Nome da nova categoria', { hint, attrs: 'maxlength="40" autocomplete="off"' })}</div></div>`;
};
export function bindCategory(root) {
  const select = $('[name=categoryId]', root), box = $('[data-new-category]', root);
  select?.addEventListener('change', () => { box.hidden = select.value !== NEW; if (!box.hidden) $('input', box).focus(); });
}
const typing = (f) => !f.categoryId || f.categoryId.value === NEW;
/** Erro do campo, para sair junto dos outros. */
export const categoryError = (f) => (typing(f) && f.category.value.trim().length < 2 ? 'Dê um nome à categoria' : null);
/** Devolve o id escolhido; se for uma nova, cria antes. Enviar de novo depois de outro erro não cria duas vezes. */
export async function saveCategory(f, kind) {
  if (!typing(f)) return f.categoryId.value || null;
  const name = f.category.value.trim(), box = f.category.closest('[data-category]');
  if (box.dataset.name !== name) {
    try { box.dataset.id = (await api('categories', { method: 'POST', body: { kind, name } })).id; box.dataset.name = name; } catch (err) { if (err.fields?.name) throw invalid({ category: err.fields.name }); throw err; }
  }
  return box.dataset.id;
}
