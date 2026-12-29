// Site público: navegação, sessão do consumidor, login e eventos em tempo real.
// Não contém nada do painel administrativo.
import { api, subscribe } from '../shared/api.js';
import { googleLogo, icon } from '../shared/icons.js';
import { applyTheme } from '../shared/theme.js';
import { $, avatar, busy, closeSheet, isSheetOpen, openSheet, registerSW, toast } from '../shared/ui.js';
import { esc, setTimezone } from '../shared/utils.js';
import { app, session, state } from './state.js';
import * as bookingView from './views/booking.js';
import * as homeView from './views/home.js';
import * as mineView from './views/mine.js';
import * as profileView from './views/profile.js';

const ROUTES = {
  inicio: { view: homeView, label: 'Início', icon: 'home' },
  agendar: { view: bookingView, label: 'Agendar', icon: 'calendar' },
  meus: { view: mineView, label: 'Meus horários', icon: 'clock', need: 'user' },
  perfil: { view: profileView, label: 'Perfil', icon: 'user' },
};
const viewEl = $('#view');

app.applyTheme = () => applyTheme(state.catalog.settings, state.mode);
app.go = (r) => { if (location.hash === `#${r}`) render(); else location.hash = `#${r}`; };

/* ───────────── Cabeçalho e navegação inferior ───────────── */
function renderChrome() {
  const s = state.catalog.settings;
  $('#brand').innerHTML = `<span class="brand-mark">${esc(s.monogram)}</span><span class="brand-name">${esc(s.studioName)}</span>`;
  document.title = `${s.studioName} · Agendamento`;
  $('#foot-name').textContent = s.studioName;
  const top = ['inicio', 'agendar', 'meus'].filter((r) => !ROUTES[r].need || state.me);
  $('#tabs').innerHTML = `${top.map((r) => `<a class="tab ${state.route === r ? 'active' : ''}" href="#${r}" ${state.route === r ? 'aria-current="page"' : ''}>${ROUTES[r].label}</a>`).join('')}<span class="tab-indicator" aria-hidden="true"></span>`;
  requestAnimationFrame(moveIndicator);
  $('#account').innerHTML = state.me
    ? `<a class="user-btn" href="#perfil" aria-label="Perfil">${avatar(state.me, 'sm')}<span>${esc(state.me.name.split(' ')[0])}</span></a>`
    : `<button class="btn btn--primary sm" data-action="login">${icon('login')} Entrar</button>`;
  $('#bottom-nav').innerHTML = Object.entries(ROUTES).map(([r, x]) => `
    <a href="#${r}" class="${state.route === r ? 'active' : ''}" ${state.route === r ? 'aria-current="page"' : ''}>${icon(x.icon)}<span>${x.label === 'Meus horários' ? 'Horários' : x.label}</span></a>`).join('');
}

function moveIndicator() {
  const active = $('#tabs .tab.active');
  const ind = $('#tabs .tab-indicator');
  if (!ind) return;
  ind.style.opacity = active ? 1 : 0;
  if (active) { ind.style.width = `${active.offsetWidth}px`; ind.style.transform = `translateX(${active.offsetLeft}px)`; }
}

/* ───────────── Login ───────────── */
app.openLogin = ({ reason } = {}) => {
  const { google, demo, demoUsers } = state.catalog.auth;
  const next = `/#${reason === 'booking' || reason === 'waitlist' ? 'agendar' : state.route}`;
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('lock')}</span>
      <div><h2>${reason === 'booking' ? 'Entre para reservar' : 'Entrar'}</h2>
      <p class="muted">${reason === 'booking' ? 'Seu horário continua escolhido. Depois do login, reservamos para você.' : 'Use sua conta Google.'}</p></div></div>
    <p class="login-copy">${googleLogo} Ao entrar com o Google, <b>sua agenda é vinculada no mesmo passo</b>: cada horário marcado aparece no seu Google Agenda.</p>
    ${google ? `<a class="btn btn--google btn--lg btn--block" href="/auth/google?next=${encodeURIComponent(next)}">${googleLogo}<span>Continuar com Google</span></a>
      <p class="muted small center">Pedimos permissão só para criar e remover os eventos dos seus horários.</p>` : ''}
    ${demo ? `
      <div class="divider"><span>${google ? 'ou use uma conta de demonstração' : 'Demonstração (Google não configurado)'}</span></div>
      <div class="demo-users">
        ${demoUsers.map((u) => `<button class="demo-user" data-action="demo-login" data-id="${esc(u.id)}">${avatar(u, 'xs')}<span>${esc(u.name)}</span>${icon('arrow')}</button>`).join('')}
        <form class="demo-signup" id="demo-signup">
          <div class="input">${icon('user')}<input id="demo-name" placeholder="Ou crie uma conta de teste com seu nome" autocomplete="off" aria-label="Seu nome" /></div>
          <button class="btn btn--ghost" type="submit">Criar</button>
        </form>
      </div>` : ''}`,
  { onClose: () => { if (reason === 'booking' && !state.me) session.del('nt.pending'); }, label: 'Entrar' });
  body.querySelector('#demo-signup')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.target.querySelector('button'), async () => {
      try {
        await api('/api/auth/demo-signup', { method: 'POST', body: { name: $('#demo-name').value } });
        await afterLogin();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
};

async function afterLogin() {
  await loadCatalog(); // antes de fechar a janela, para não descartar a escolha pendente
  closeSheet();
  toast(`Bem-vindo, ${state.me.name.split(' ')[0]}!`);
  if (session.get('nt.pending')) { if (state.route !== 'agendar') location.hash = '#agendar'; render(); await bookingView.resumePending(); return; }
  render();
}

/* ───────────── Rotas ───────────── */
const routeFromHash = () => { const r = location.hash.replace('#', '').split('/')[0]; return ROUTES[r] ? r : 'inicio'; };

function render() {
  let r = routeFromHash();
  if (ROUTES[r].need && !state.me) {
    app.openLogin();
    r = 'perfil';
    history.replaceState(null, '', '#perfil');
  }
  state.route = r;
  document.body.dataset.route = r;
  document.body.dataset.flow = '';
  app.applyTheme();
  renderChrome();
  ROUTES[r].view.render(viewEl);
}
app.render = render;

window.addEventListener('hashchange', () => {
  closeSheet({ silent: true });
  viewEl.classList.remove('enter');
  void viewEl.offsetWidth;
  viewEl.classList.add('enter');
  window.scrollTo({ top: 0 });
  render();
});

/* ───────────── Eventos ───────────── */
const GLOBAL = {
  'close-modal': () => closeSheet(),
  login: () => app.openLogin(),
  async 'demo-login'(el) {
    await busy(el, async () => {
      try {
        await api('/api/auth/demo', { method: 'POST', body: { userId: el.dataset.id } });
        await afterLogin();
      } catch (err) { toast(err.message, 'err'); }
    });
  },
  async logout() {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.me = null;
    bookingView.onLogout();
    closeSheet({ silent: true });
    toast('Você saiu da conta.', 'info');
    app.go('inicio');
  },
  'start-cat'(el) { state.mode = el.dataset.mode; app.go('agendar'); },
  'start-pro'(el) { bookingView.actions['pick-pro']?.(el); app.go('agendar'); },
  'start-svc'(el) {
    const svc = state.catalog.services.find((s) => s.id === el.dataset.id);
    if (svc) { state.mode = svc.category; }
    app.go('agendar');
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
document.addEventListener('change', (e) => { if (e.target.type === 'checkbox') ROUTES[state.route].view.onInput?.(e); });
document.addEventListener('submit', (e) => { if (e.target.closest('#modal-root')) return; e.preventDefault(); ROUTES[state.route].view.onSubmit?.(e); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isSheetOpen()) closeSheet(); });
window.addEventListener('resize', moveIndicator);

/* ───────────── Tempo real ───────────── */
subscribe('/api/stream', async (ev) => {
  if (ev.type === 'slots') bookingView.onSlotsChanged(ev.proId);
  if (ev.type === 'catalog' || ev.type === 'settings') {
    await loadCatalog();
    renderChrome();
    app.applyTheme();
    if (state.route === 'inicio' || (state.route === 'agendar' && ev.type === 'settings')) render();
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
    viewEl.innerHTML = `<div class="card empty big">${icon('info')}<p>Não foi possível falar com o servidor. Verifique sua conexão e recarregue.</p></div>`;
    return;
  }
  const params = new URLSearchParams(location.search);
  if (params.get('login') === 'cancelled') toast('Login cancelado.', 'info');
  if (params.get('calendar') === 'denied') toast('Você entrou, mas não permitiu acesso à agenda. Os horários não vão para o seu Google Agenda.', 'info');
  const ref = params.get('r') || session.get('nt.ref');
  if (params.toString()) history.replaceState(null, '', location.pathname + location.hash);

  bookingView.init();
  if (ref && params.get('r') && await bookingView.applyRef(ref)) { history.replaceState(null, '', `${location.pathname}#agendar`); }
  else if (ref) state.ref = ref;
  render();
  if (state.me && state.route === 'agendar') bookingView.resumePending();
}

registerSW('/sw.js', '/');
boot();
