// Componentes de interface compartilhados pelo site e pelo painel.
// O "sheet" vira modal centralizado no desktop e bottom sheet no celular.
import { icon } from './icons.js';
import { esc, initials } from './utils.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(message, type = 'ok') {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  el.innerHTML = `${icon(type === 'ok' ? 'check' : type === 'err' ? 'x' : 'info')}<span>${esc(message)}</span>`;
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, type === 'err' ? 6000 : 4200);
}

let sheetClose = null;
let lastFocus = null;
let sheetSeq = 0;
export function openSheet(html, { onClose, wide = false, label = 'Detalhes' } = {}) {
  const root = $('#modal-root');
  if (root.innerHTML) closeSheet({ silent: true });
  sheetClose = onClose || null;
  lastFocus = document.activeElement;
  sheetSeq += 1;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-modal"></div>
    <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(label)}">
      <div class="sheet-handle" aria-hidden="true"></div>
      <button class="icon-btn modal-close" data-action="close-modal" aria-label="Fechar">${icon('x')}</button>
      <div class="modal-body">${html}</div>
    </div>`;
  document.documentElement.classList.add('sheet-open');
  requestAnimationFrame(() => root.classList.add('open'));
  setTimeout(() => $('.modal [autofocus]', root)?.focus({ preventScroll: true }), 80);
  swipeToClose($('.modal', root));
  return $('.modal-body', root);
}

export function closeSheet({ silent = false } = {}) {
  const root = $('#modal-root');
  if (!root.innerHTML) return;
  root.classList.remove('open');
  document.documentElement.classList.remove('sheet-open');
  const cb = sheetClose;
  sheetClose = null;
  const seq = sheetSeq;
  setTimeout(() => { if (seq === sheetSeq && !root.classList.contains('open')) root.innerHTML = ''; }, 220);
  lastFocus?.focus?.({ preventScroll: true });
  if (!silent) cb?.();
}
export const sheetBody = () => $('#modal-root .modal-body');
export const isSheetOpen = () => Boolean($('#modal-root').innerHTML);

/** Arrastar a alça do bottom sheet para baixo fecha (o botão X continua disponível). */
function swipeToClose(modal) {
  const handle = $('.sheet-handle', modal);
  let y0 = null, dy = 0;
  handle.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; handle.setPointerCapture(e.pointerId); modal.style.transition = 'none'; });
  handle.addEventListener('pointermove', (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); modal.style.transform = `translateY(${dy}px)`; });
  const end = () => {
    if (y0 === null) return;
    modal.style.transition = '';
    modal.style.transform = '';
    if (dy > 90) closeSheet();
    y0 = null;
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

export function confirmSheet({ title, text = '', confirm = 'Confirmar', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const body = openSheet(`
      <div class="modal-head"><div><h2>${esc(title)}</h2>${text ? `<p class="muted">${esc(text)}</p>` : ''}</div></div>
      <div class="modal-actions sticky-foot">
        <button class="btn btn--ghost" data-role="no">Voltar</button>
        <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-role="yes" autofocus>${esc(confirm)}</button>
      </div>`, { onClose: () => finish(false), label: title });
    body.querySelector('[data-role="no"]').onclick = () => { closeSheet({ silent: true }); finish(false); };
    body.querySelector('[data-role="yes"]').onclick = () => { closeSheet({ silent: true }); finish(true); };
  });
}

/** Desabilita o botão e mostra carregamento enquanto a promessa roda. */
export async function busy(btn, fn) {
  if (!btn || btn.dataset.busy === '1') return undefined;
  btn.dataset.busy = '1';
  const html = btn.innerHTML;
  const w = btn.offsetWidth;
  btn.disabled = true;
  btn.style.minWidth = `${w}px`;
  btn.innerHTML = '<span class="spinner" aria-hidden="true"></span><span class="sr-only">Carregando</span>';
  try { return await fn(); } finally {
    if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; btn.style.minWidth = ''; }
    delete btn.dataset.busy;
  }
}

export const avatar = (person, size = '') => {
  if (person?.picture) return `<img class="avatar ${size}" src="${esc(person.picture)}" alt="" referrerpolicy="no-referrer" />`;
  return `<span class="avatar ${size}" style="--h:${Number(person?.hue ?? 30) || 30}" aria-hidden="true">${initials(person?.name || '?')}</span>`;
};

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export const pct = (v, digits = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits).replace('.', ',')}%`);
export const delta = (v) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="delta flat">sem base</span>';
  const cls = v > 0.005 ? 'up' : v < -0.005 ? 'down' : 'flat';
  return `<span class="delta ${cls}">${icon(cls === 'down' ? 'trend-down' : 'trend-up')}${v > 0 ? '+' : ''}${(v * 100).toFixed(0)}%</span>`;
};

export const skeletonCards = (n = 3) => Array.from({ length: n }, () => '<div class="card sk-card"><span class="sk sk-line w60"></span><span class="sk sk-line"></span></div>').join('');

/** Gesto horizontal (troca de dia na agenda). Ignora rolagem vertical e campos. */
export function onSwipe(el, { left, right }) {
  let x0 = null, y0 = null, t0 = 0;
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('input, textarea, select, .no-swipe')) { x0 = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Date.now() - t0 > 600 || Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
    (dx < 0 ? left : right)?.();
  }, { passive: true });
}

/** Registra o service worker (instalação opcional como app). */
export function registerSW(url, scope) {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  window.addEventListener('load', () => navigator.serviceWorker.register(url, { scope }).catch(() => {}));
}

/** Botão "Instalar app" quando o navegador oferece (nunca obrigatório). */
export function setupInstall(button) {
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; if (button) button.hidden = false; });
  button?.addEventListener('click', async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; button.hidden = true; });
}
