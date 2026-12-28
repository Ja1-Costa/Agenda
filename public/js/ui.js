// Estado compartilhado e utilitários de interface.
import { icon } from './icons.js';
import { esc, initials } from './utils.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const state = {
  catalog: null,       // { settings, professionals, services, auth, holdMinutes, bookingWindowDays }
  me: null,            // usuário logado (ou null = visitante)
  route: 'agendar',
  mode: 'barber',
};

/** Funções registradas pelo app.js (evita import circular). */
export const app = {
  render: () => {},
  openLogin: () => {},
  applyTheme: () => {},
};

export const proById = (id) => state.catalog.professionals.find((p) => p.id === id);
export const serviceById = (id) => state.catalog.services.find((s) => s.id === id);
export const isStaff = () => state.me && state.me.role !== 'client';
export const isAdmin = () => state.me?.role === 'admin';

export function toast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.innerHTML = `${icon(type === 'ok' ? 'check' : type === 'err' ? 'x' : 'info')}<span>${esc(message)}</span>`;
  $('#toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, 4200);
}

let onModalClose = null;
export function openModal(html, { wide = false, onClose } = {}) {
  const root = $('#modal-root');
  onModalClose = onClose || null;
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-modal"></div>
    <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true">
      <button class="icon-btn modal-close" data-action="close-modal" aria-label="Fechar">${icon('x')}</button>
      ${html}
    </div>`;
  requestAnimationFrame(() => root.classList.add('open'));
  setTimeout(() => $('.modal [autofocus], .modal button:not(.modal-close)', root)?.focus(), 50);
}
export function closeModal() {
  const root = $('#modal-root');
  if (!root.innerHTML) return;
  root.classList.remove('open');
  const cb = onModalClose;
  onModalClose = null;
  setTimeout(() => { root.innerHTML = ''; }, 200);
  cb?.();
}

export const avatar = (person, size = '') => {
  if (person.picture) return `<img class="avatar ${size}" src="${esc(person.picture)}" alt="" referrerpolicy="no-referrer" />`;
  return `<span class="avatar ${size}" style="--h:${person.hue ?? 30}">${initials(person.name || '?')}</span>`;
};

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export const pct = (v, digits = 0) => `${(v * 100).toFixed(digits).replace('.', ',')}%`;
export const delta = (v) => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '<span class="delta flat">sem base</span>';
  const cls = v > 0.005 ? 'up' : v < -0.005 ? 'down' : 'flat';
  const sign = v > 0 ? '+' : '';
  return `<span class="delta ${cls}">${icon(cls === 'down' ? 'trend-down' : 'trend-up')}${sign}${(v * 100).toFixed(0)}%</span>`;
};
