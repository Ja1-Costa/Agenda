// Casca da aplicação: sessão, rotas, cabeçalho, login e eventos em tempo real.
import { api, subscribe } from './api.js';
import { googleLogo, icon } from './icons.js';
import { applyTheme } from './theme.js';
import { $, $$, app, avatar, closeModal, isAdmin, isStaff, openModal, state, toast } from './ui.js';
import { esc, setTimezone } from './utils.js';
import * as adminView from './views/admin.js';
import * as bookingView from './views/booking.js';
import * as dashView from './views/dashboard.js';
import * as mineView from './views/mine.js';

const ROUTES = {
  agendar: { view: bookingView, label: 'Agendar' },
  meus: { view: mineView, label: 'Meus horários', need: 'user' },
  painel: { view: dashView, label: 'Painel', need: 'staff' },
  admin: { view: adminView, label: 'Administração', need: 'admin' },
};
const viewEl = $('#view');

const allowed = (r) => !ROUTES[r].need || (ROUTES[r].need === 'user' && state.me) || (ROUTES[r].need === 'staff' && isStaff()) || (ROUTES[r].need === 'admin' && isAdmin());

/* ───────────── Tema ───────────── */
app.applyTheme = () => applyTheme(state.catalog.settings, state.mode);

/* ───────────── Cabeçalho ───────────── */
function renderHeader() {
  const s = state.catalog.settings;
  $('#brand').innerHTML = `<span class="brand-mark">${esc(s.monogram)}</span><span class="brand-name">${esc(s.studioName)}</span>`;
  document.title = `${s.studioName} · Agenda`;
  $('#foot-name').textContent = s.studioName;

  const tabs = Object.entries(ROUTES).filter(([r]) => allowed(r));
  $('#tabs').innerHTML = `${tabs.map(([r, { label }]) => `<a class="tab ${state.route === r ? 'active' : ''}" href="#${r}" role="tab" aria-selected="${state.route === r}">${label}</a>`).join('')}<span class="tab-indicator" aria-hidden="true"></span>`;
  requestAnimationFrame(moveIndicator);

  const me = state.me;
  $('#account').innerHTML = me
    ? `<button class="user-btn" data-action="user-menu" aria-haspopup="true">${avatar(me, 'sm')}<span>${esc(me.name.split(' ')[0])}</span>${icon('down')}</button>`
    : `<button class="btn btn--primary sm" data-action="login">${icon('login')} Entrar</button>`;
}

function moveIndicator() {
  const active = $('#tabs .tab.active');
  const ind = $('#tabs .tab-indicator');
  if (!ind) return;
  ind.style.opacity = active ? 1 : 0;
  if (active) { ind.style.width = `${active.offsetWidth}px`; ind.style.transform = `translateX(${active.offsetLeft}px)`; }
}

function userMenu() {
  const me = state.me;
  const roleName = { admin: 'Administrador', professional: 'Profissional', client: 'Cliente' }[me.role];
  const g = state.catalog.auth.google;
  openModal(`
    <div class="modal-head">${avatar(me, 'lg')}<div><h2>${esc(me.name)}</h2><p class="muted">${esc(me.email)} · ${roleName}</p></div></div>
    <div class="link-status ${me.calendarLinked ? 'ok' : ''}">
      ${googleLogo}
      <span>${me.calendarLinked
        ? '<b>Google Agenda vinculado.</b> Seus horários entram e saem da agenda automaticamente.'
        : g ? '<b>Agenda não vinculada.</b> Entre de novo com o Google e permita o acesso à agenda.'
          : '<b>Modo demonstração.</b> Configure o Google no servidor para vincular agendas.'}</span>
      ${!me.calendarLinked && g ? `<a class="btn btn--google sm" href="/auth/google?next=${encodeURIComponent(`/#${state.route}`)}">Vincular</a>` : ''}
    </div>
    <div class="modal-actions">
      ${me.role === 'client' ? '<a class="btn btn--ghost" href="#meus" data-action="close-modal">Meus horários</a>' : '<a class="btn btn--ghost" href="#painel" data-action="close-modal">Painel</a>'}
      <button class="btn btn--danger" data-action="logout">${icon('logout')} Sair</button>
    </div>`);
}

/* ───────────── Login ───────────── */
app.openLogin = ({ reason } = {}) => {
  const { google, demo, demoUsers } = state.catalog.auth;
  const next = `/#${reason === 'booking' ? 'agendar' : state.route}`;
  const groups = [['client', 'Clientes'], ['professional', 'Profissionais'], ['admin', 'Administração']];
  openModal(`
    <div class="modal-head"><span class="modal-icon">${icon('lock')}</span>
      <div><h2>${reason === 'booking' ? 'Entre para reservar' : 'Entrar'}</h2>
      <p class="muted">${reason === 'booking' ? 'Seu horário continua escolhido. Depois do login, reservamos para você.' : 'Use sua conta Google.'}</p></div></div>
    <p class="login-copy">${googleLogo} Ao entrar com o Google, <b>sua agenda é vinculada no mesmo passo</b>: cada horário marcado aparece no seu Google Agenda, e os profissionais recebem os atendimentos direto na agenda deles.</p>
    ${google ? `<a class="btn btn--google btn--lg btn--block" href="/auth/google?next=${encodeURIComponent(next)}">${googleLogo}<span>Continuar com Google</span></a>
      <p class="muted small center">Vamos pedir permissão para criar e remover eventos na sua agenda.</p>` : ''}
    ${demo ? `
      <div class="divider"><span>${google ? 'ou use uma conta de demonstração' : 'Google ainda não configurado: use uma conta de demonstração'}</span></div>
      <div class="demo-users">
        ${groups.map(([role, label]) => {
          const list = demoUsers.filter((u) => u.role === role);
          return list.length ? `<div><small>${label}</small>${list.map((u) => `<button class="demo-user" data-action="demo-login" data-id="${esc(u.id)}">${avatar(u, 'xs')}<span>${esc(u.name)}</span>${icon('arrow')}</button>`).join('')}</div>` : '';
        }).join('')}
      </div>
      <p class="muted small">Dica: abra duas janelas com clientes diferentes e tente reservar o mesmo horário.</p>` : ''}`,
  { onClose: () => { if (reason === 'booking' && !state.me) sessionStorage.removeItem('nt.pending'); } });
};

async function afterLogin() {
  await loadCatalog(); // antes de fechar o modal, para não descartar a escolha pendente
  closeModal();
  toast(`Bem-vindo, ${state.me.name.split(' ')[0]}!`);
  if (state.route !== 'agendar' && sessionStorage.getItem('nt.pending')) location.hash = '#agendar';
  render();
  if (state.route === 'agendar') await bookingView.resumePending();
}

/* ───────────── Rotas ───────────── */
function routeFromHash() {
  const r = location.hash.replace('#', '');
  return ROUTES[r] ? r : 'agendar';
}

function render() {
  const r = routeFromHash();
  if (!allowed(r)) {
    if (!state.me && ROUTES[r].need) app.openLogin();
    if (location.hash !== '#agendar') { history.replaceState(null, '', '#agendar'); }
    state.route = 'agendar';
  } else state.route = r;
  if (state.route === 'agendar' || state.route === 'meus' || state.route === 'admin') app.applyTheme();
  renderHeader();
  ROUTES[state.route].view.render(viewEl);
}
app.render = render;

window.addEventListener('hashchange', () => {
  closeModal();
  viewEl.classList.remove('enter');
  void viewEl.offsetWidth;
  viewEl.classList.add('enter');
  window.scrollTo({ top: 0 });
  render();
});

/* ───────────── Eventos ───────────── */
const GLOBAL = {
  'close-modal': () => closeModal(),
  login: () => app.openLogin(),
  'user-menu': userMenu,
  async 'demo-login'(el) {
    el.disabled = true;
    try {
      await api('/api/auth/demo', { method: 'POST', body: { userId: el.dataset.id } });
      await afterLogin();
    } catch (err) { toast(err.message, 'err'); el.disabled = false; }
  },
  async logout() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.me = null;
    bookingView.onLogout();
    closeModal();
    toast('Você saiu da conta.', 'info');
    if (location.hash && location.hash !== '#agendar') location.hash = '#agendar'; else render();
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const name = el.dataset.action;
  const handler = GLOBAL[name] || ROUTES[state.route].view.actions?.[name];
  if (!handler) return;
  if (el.tagName === 'BUTTON' || !el.getAttribute('href')) e.preventDefault();
  handler(el, e);
});
document.addEventListener('input', (e) => ROUTES[state.route].view.onInput?.(e));
document.addEventListener('change', (e) => ROUTES[state.route].view.onChange?.(e));
document.addEventListener('submit', (e) => { e.preventDefault(); ROUTES[state.route].view.onSubmit?.(e); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
window.addEventListener('resize', moveIndicator);

/* ───────────── Tempo real ───────────── */
subscribe(async (ev) => {
  if (ev.type === 'slots') bookingView.onSlotsChanged(ev.proId);
  if (ev.type === 'bookings') { dashView.refresh(); mineView.refresh(); }
  if (ev.type === 'catalog' || ev.type === 'settings') {
    if (state.route === 'admin') { adminView.refresh(); return; } // não atropela quem está editando
    await loadCatalog();
    renderHeader();
    app.applyTheme();
    if (state.route === 'agendar' && ev.type === 'settings') render();
  }
});

/* ───────────── Início ───────────── */
async function loadCatalog() {
  state.catalog = await api('/api/catalog');
  state.me = state.catalog.me;
  setTimezone(state.catalog.timezone);
}

async function boot() {
  try {
    await loadCatalog();
  } catch {
    viewEl.innerHTML = `<div class="card empty big">${icon('info')}<p>Não foi possível falar com o servidor. Recarregue a página.</p></div>`;
    return;
  }
  const params = new URLSearchParams(location.search);
  if (params.get('login') === 'cancelled') toast('Login cancelado.', 'info');
  if (params.get('calendar') === 'denied') toast('Você entrou, mas não permitiu acesso à agenda. Os horários não vão para o seu Google Agenda.', 'info');
  if (params.toString()) history.replaceState(null, '', location.pathname + location.hash);

  render();
  if (state.me && state.route === 'agendar') bookingView.resumePending();
}

boot();
