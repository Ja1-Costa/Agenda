// Busca rápida de cliente: do nome ou telefone direto para a ficha. Fica na barra superior no computador e no Início no celular.
import { debounce, esc } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { avatar, fail } from '../shared/ui.js';
import { api } from './session.js';

export function quickSearch(q, out) {
  if (!q) return;
  let seq = 0;
  const clear = () => { seq++; q.value = ''; out.innerHTML = ''; };
  q.addEventListener('input', debounce(async () => {
    const text = q.value.trim(), mine = ++seq;
    if (text.length < 2) { out.innerHTML = ''; return; }
    let list;
    try { list = (await api(`clients?${new URLSearchParams({ q: text, limit: 5 })}`, { app: true })).clients; } catch (err) { fail(err); return; }
    if (mine === seq) out.innerHTML = `<div class="card">${list.length ? list.map((c) => `<a class="row" href="#/clientes/${esc(c.id)}">${avatar(c, 'sm')}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${esc(c.phone || 'Sem WhatsApp')}</span></span>${icon('right')}</a>`).join('') : '<p class="row small muted">Nenhum cliente encontrado.</p>'}</div>`;
  }, 250));
  // Trocou de tela ou tocou fora: a lista não fica por cima do conteúdo
  const away = new AbortController(), on = (ev, fn) => window.addEventListener(ev, (e) => { if (!q.isConnected) away.abort(); else fn(e); }, { signal: away.signal });
  on('hashchange', clear); on('pointerdown', (e) => { if (out.innerHTML && !out.contains(e.target) && e.target !== q) { seq++; out.innerHTML = ''; } });
  q.addEventListener('keydown', (e) => { if (e.key === 'Escape') clear(); if (e.key === 'Enter') out.querySelector('a')?.click(); });
  out.addEventListener('click', (e) => { if (e.target.closest('a')) clear(); });
}
