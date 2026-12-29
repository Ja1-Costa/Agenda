// Painel da equipe: login próprio, verificação em duas etapas, navegação e tempo real.
import { subscribe } from '../shared/api.js';
import { googleLogo, icon } from '../shared/icons.js';
import { applyTheme } from '../shared/theme.js';
import { $, avatar, busy, closeSheet, isSheetOpen, openSheet, registerSW, toast } from '../shared/ui.js';
import { esc, setTimezone } from '../shared/utils.js';
import { api, can, P, shell } from './state.js';
import * as agenda from './views/agenda.js';
import * as clients from './views/clients.js';
import * as commissions from './views/commissions.js';
import * as crm from './views/crm.js';
import * as finance from './views/finance.js';
import * as overview from './views/overview.js';
import * as settings from './views/settings.js';
import * as account from './views/account.js';

const ROUTES = {
  inicio: { view: overview, label: 'Visão geral', short: 'Início', icon: 'home', show: () => can('dashboard.view') },
  agenda: { view: agenda, label: 'Agenda', icon: 'calendar', show: () => true },
  clientes: { view: clients, label: 'Clientes', icon: 'users', show: () => can('clients.view') },
  crm: { view: crm, label: 'CRM', icon: 'whatsapp', show: () => can('crm.use') },
  financeiro: { view: finance, label: 'Financeiro', icon: 'chart', show: () => can('dashboard.view') && (can('finance.view') || Boolean(P.me.proId)) },
  comissoes: { view: commissions, label: 'Comissões', icon: 'percent', show: () => can('commissions.manage') },
  admin: { view: settings, label: 'Administração', icon: 'settings', show: () => ['settings.manage', 'catalog.manage', 'staff.manage', 'audit.view', 'crm.templates'].some(can) },
  conta: { view: account, label: 'Minha conta', icon: 'shield', show: () => true },
};
const BOTTOM = ['inicio', 'agenda', 'clientes', 'crm'];
const viewEl = $('#view');
const base = location.pathname.startsWith('/painel') ? '/painel' : '';
let waitlistBadge = 0;

shell.applyTheme = () => applyTheme({ ...(P.catalog?.settings || {}), theme: P.catalog?.settings?.theme || 'dark' }, P.mode);
shell.go = (r) => { if (location.hash === `#${r}`) render(); else location.hash = `#${r}`; };
shell.render = () => render();
shell.reloadCatalog = async () => {
  P.catalog = await api('/catalog');
  setTimezone(P.catalog.timezone);
};
shell.setBadge = (n) => { waitlistBadge = n; renderNav(); };

/* ───────────── Telas sem sessão ───────────── */
function bare(html) {
  document.body.classList.add('bare');
  $('#side').innerHTML = '';
  $('#pbar').innerHTML = '';
  $('#bottom-nav').innerHTML = '';
  viewEl.innerHTML = `<section class="auth-card card">${html}</section>`;
}

const ERRORS = {
  sem_acesso: 'Esta conta Google não faz parte de nenhuma equipe. Peça um convite ao proprietário do estabelecimento.',
  convite_outro_email: 'Este convite foi enviado para outro e-mail. Entre com a conta Google convidada.',
  convite_invalido: 'Convite inválido, expirado ou já usado.',
  ja_membro: 'Você já faz parte desta equipe.',
  cancelado: 'Login cancelado.',
};

async function loginScreen() {
  const opts = await api('/auth/options').catch(() => ({ google: false, demo: false, demoUsers: [] }));
  const err = new URLSearchParams(location.search).get('erro');
  const groups = {};
  for (const u of opts.demoUsers) (groups[u.establishment] ||= []).push(u);
  bare(`
    <div class="auth-brand"><span class="brand-mark">${icon('grid')}</span><div><h1>Painel da equipe</h1><p class="muted">Acesso exclusivo de funcionários.</p></div></div>
    ${err ? `<p class="notice">${icon('info')} ${esc(ERRORS[err] || 'Não foi possível entrar.')}</p>` : ''}
    ${opts.google ? `<a class="btn btn--google btn--lg btn--block" href="/api/painel/auth/google">${googleLogo}<span>Entrar com Google</span></a>
      <p class="muted small">A conta precisa ter sido convidada pelo proprietário. Clientes usam o site de agendamento.</p>` : ''}
    ${opts.demo ? `<div class="divider"><span>${opts.google ? 'ou entre com uma conta de demonstração' : 'Demonstração (Google não configurado)'}</span></div>
      <div class="demo-users">${Object.entries(groups).map(([est, list]) => `<div><small>${esc(est)}</small>
        ${list.map((u) => `<button class="demo-user" data-action="demo-login" data-id="${esc(u.id)}">${avatar(u, 'xs')}<span>${esc(u.name)} <small class="muted">· ${esc(u.roleLabel)}</small></span>${icon('arrow')}</button>`).join('')}</div>`).join('')}</div>` : ''}
    <p class="center small"><a class="linklike" href="/">Ir para o site de agendamento</a></p>`);
}

async function inviteScreen(token) {
  let preview;
  try { preview = await api(`/invite/${encodeURIComponent(token)}`); } catch (err) {
    bare(`<div class="auth-brand"><span class="brand-mark">${icon('x')}</span><div><h1>Convite</h1></div></div><p class="notice">${icon('info')} ${esc(err.message)}</p>
      <a class="btn btn--ghost btn--block" href="${base}/">Ir para o login</a>`);
    return;
  }
  const opts = await api('/auth/options').catch(() => ({}));
  bare(`
    <div class="auth-brand"><span class="brand-mark">${icon('user-plus')}</span><div><h1>Você foi convidado</h1>
      <p class="muted">${esc(preview.establishment)} · ${esc(preview.role)}</p></div></div>
    <p>Entre com a conta Google <b>${esc(preview.email)}</b> para aceitar.</p>
    ${opts.google ? `<a class="btn btn--google btn--lg btn--block" href="/api/painel/auth/google?invite=${encodeURIComponent(token)}">${googleLogo}<span>Aceitar com Google</span></a>` : ''}
    ${opts.demo ? `<form class="form" id="demo-invite"><label class="field"><span>Seu nome (demonstração)</span><div class="input">${icon('user')}<input id="inv-name" required autocomplete="name" /></div></label>
      <button class="btn btn--primary btn--block" type="submit">Aceitar convite</button></form>` : ''}`);
  $('#demo-invite')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.target.querySelector('button'), async () => {
      try {
        await api('/auth/demo-invite', { method: 'POST', body: { token, name: $('#inv-name').value } });
        history.replaceState(null, '', `${base}/`);
        boot();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

function mfaScreen() {
  bare(`
    <div class="auth-brand"><span class="brand-mark">${icon('key')}</span><div><h1>Verificação em duas etapas</h1><p class="muted">Digite o código de 6 dígitos do seu aplicativo autenticador.</p></div></div>
    <form class="form" id="mfa-form">
      <div class="input code-input">${icon('lock')}<input id="mfa-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required aria-label="Código de 6 dígitos" /></div>
      <button class="btn btn--primary btn--lg btn--block" type="submit">Confirmar</button>
    </form>
    <p class="center"><button class="linklike" data-action="logout">Sair</button></p>`);
  $('#mfa-code').focus();
  $('#mfa-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.target.querySelector('button'), async () => {
      try { await api('/mfa/verify', { method: 'POST', body: { code: $('#mfa-code').value } }); boot(); } catch (err) { toast(err.message, 'err'); $('#mfa-code').select(); }
    });
  });
}

function chooseScreen() {
  bare(`
    <div class="auth-brand"><span class="brand-mark">${icon('store')}</span><div><h1>Escolha o estabelecimento</h1><p class="muted">${esc(P.me.user.name)}</p></div></div>
    <div class="demo-users">${P.me.memberships.map((m) => `<button class="demo-user" data-action="choose-est" data-id="${esc(m.establishmentId)}">${icon('store')}<span>${esc(m.name)} <small class="muted">· ${esc(m.role)}</small></span>${icon('arrow')}</button>`).join('')}</div>
    <p class="center"><button class="linklike" data-action="logout">Sair</button></p>`);
}

function enrollScreen() {
  bare(`
    <div class="auth-brand"><span class="brand-mark">${icon('shield')}</span><div><h1>Ative a verificação em duas etapas</h1>
      <p class="muted">${esc(P.me.establishment?.name || '')} exige um aplicativo autenticador para proprietários e gerentes.</p></div></div>
    <div id="enroll-box"><button class="btn btn--primary btn--block" data-action="mfa-setup">Começar</button></div>
    <p class="center"><button class="linklike" data-action="logout">Sair</button></p>`);
}

/* ───────────── Navegação ───────────── */
function renderNav() {
  if (!P.me?.establishment) return;
  const visible = Object.entries(ROUTES).filter(([, r]) => r.show());
  $('#side').innerHTML = `
    <div class="side-brand"><span class="brand-mark">${esc(P.catalog.settings.monogram || 'AG')}</span><div><b>${esc(P.me.establishment.name)}</b><small>Painel da equipe</small></div></div>
    <nav class="side-nav">${visible.filter(([k]) => k !== 'conta').map(([k, r]) => `<a href="#${k}" class="${P.route === k ? 'active' : ''}" ${P.route === k ? 'aria-current="page"' : ''} aria-label="${r.label}" title="${r.label}">${icon(r.icon)}<span>${r.label}</span>${k === 'crm' && waitlistBadge ? `<b class="count">${waitlistBadge}</b>` : ''}</a>`).join('')}</nav>
    <div class="side-foot">
      <a href="#conta" class="side-user ${P.route === 'conta' ? 'active' : ''}" aria-label="Minha conta" title="Minha conta">${avatar(P.me.user, 'sm')}<span><b>${esc(P.me.user.name)}</b><small>${esc(P.me.roleLabel)}</small></span></a>
      <a class="side-link" href="${esc(P.catalog.siteUrl)}/" target="_blank" rel="noopener">${icon('external')} Ver site público</a>
    </div>`;
  const bottom = BOTTOM.filter((k) => ROUTES[k].show());
  $('#bottom-nav').innerHTML = `${bottom.map((k) => `<a href="#${k}" class="${P.route === k ? 'active' : ''}" ${P.route === k ? 'aria-current="page"' : ''}>${icon(ROUTES[k].icon)}<span>${ROUTES[k].short || ROUTES[k].label}</span>${k === 'crm' && waitlistBadge ? `<b class="badge-dot">${waitlistBadge}</b>` : ''}</a>`).join('')}
    <button data-action="more" class="${!BOTTOM.includes(P.route) ? 'active' : ''}" aria-haspopup="dialog">${icon('more')}<span>Mais</span></button>`;
  const r = ROUTES[P.route];
  $('#pbar').innerHTML = `
    <div class="pbar-title"><span class="brand-mark sm">${esc(P.catalog.settings.monogram || 'AG')}</span><div><b>${esc(r.label)}</b><small>${esc(P.me.establishment.name)}</small></div></div>
    <div class="pbar-actions" id="pbar-actions"></div>
    <a class="user-btn hide-sm" href="#conta" aria-label="Minha conta">${avatar(P.me.user, 'sm')}<span>${esc(P.me.user.name.split(' ')[0])}</span></a>`;
}

function moreSheet() {
  const items = Object.entries(ROUTES).filter(([k, r]) => r.show() && !BOTTOM.includes(k));
  openSheet(`
    <div class="modal-head">${avatar(P.me.user, 'lg')}<div><h2>${esc(P.me.user.name)}</h2><p class="muted">${esc(P.me.roleLabel)} · ${esc(P.me.establishment.name)}</p></div></div>
    <nav class="more-list">
      ${items.map(([k, r]) => `<a href="#${k}" data-action="close-modal">${icon(r.icon)}<span>${r.label}</span>${icon('right')}</a>`).join('')}
      <a href="${esc(P.catalog.siteUrl)}/" target="_blank" rel="noopener">${icon('external')}<span>Ver site público</span>${icon('right')}</a>
      ${P.me.memberships.length > 1 ? `<button data-action="switch-est">${icon('store')}<span>Trocar de estabelecimento</span>${icon('right')}</button>` : ''}
      <button data-action="logout" class="danger">${icon('logout')}<span>Sair</span></button>
    </nav>`, { label: 'Mais opções' });
}

/* ───────────── Rotas ───────────── */
const routeFromHash = () => location.hash.replace('#', '').split('/')[0] || '';
export const subRoute = () => location.hash.replace('#', '').split('/').slice(1);

function render() {
  if (!P.me?.establishment) return;
  let r = routeFromHash();
  if (!ROUTES[r] || !ROUTES[r].show()) r = ROUTES.inicio.show() ? 'inicio' : 'agenda';
  if (`#${r}` !== location.hash.split('/')[0]) history.replaceState(null, '', `#${r}`);
  P.route = r;
  document.body.dataset.route = r;
  renderNav();
  ROUTES[r].view.render(viewEl);
}

window.addEventListener('hashchange', () => {
  if (!P.me?.establishment) return;
  closeSheet({ silent: true });
  const r = routeFromHash();
  if (r === P.route && ROUTES[r].view.onSubRoute) { ROUTES[r].view.onSubRoute(subRoute()); return; }
  viewEl.classList.remove('enter');
  void viewEl.offsetWidth;
  viewEl.classList.add('enter');
  window.scrollTo({ top: 0 });
  render();
});

/* ───────────── Eventos ───────────── */
const GLOBAL = {
  'close-modal': () => closeSheet(),
  more: moreSheet,
  async 'demo-login'(el) {
    await busy(el, async () => {
      try { await api('/auth/demo', { method: 'POST', body: { userId: el.dataset.id } }); history.replaceState(null, '', `${base}/`); await boot(); } catch (err) { toast(err.message, 'err'); }
    });
  },
  async 'choose-est'(el) {
    await busy(el, async () => {
      try { await api('/session/establishment', { method: 'POST', body: { establishmentId: el.dataset.id } }); closeSheet({ silent: true }); await boot(); } catch (err) { toast(err.message, 'err'); }
    });
  },
  'switch-est'() { closeSheet({ silent: true }); chooseScreen(); },
  'mfa-setup': (el) => account.enroll(el, $('#enroll-box') || el.parentElement, () => boot()),
  async logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    P.me = null;
    closeSheet({ silent: true });
    location.replace(`${base}/`);
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const name = el.dataset.action;
  const handler = GLOBAL[name] || ROUTES[P.route]?.view.actions?.[name];
  if (!handler) return;
  if (el.tagName === 'BUTTON' || !el.getAttribute('href')) e.preventDefault();
  handler(el, e);
});
document.addEventListener('input', (e) => ROUTES[P.route]?.view.onInput?.(e));
document.addEventListener('change', (e) => ROUTES[P.route]?.view.onChange?.(e));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isSheetOpen()) closeSheet(); });

/* ───────────── Tempo real ───────────── */
let unsub = null;
function live() {
  unsub?.();
  unsub = subscribe('/api/painel/stream', async (ev) => {
    if (ev.type === 'bookings' || ev.type === 'slots') ROUTES[P.route]?.view.refresh?.(ev);
    if (ev.type === 'waitlist') {
      crm.refreshBadge();
      if (ev.count) toast(`Horário liberado com ${ev.count} interessado(s) na lista de espera.`, 'info');
    }
    if (ev.type === 'catalog' || ev.type === 'settings') { await shell.reloadCatalog(); shell.applyTheme(); renderNav(); }
  });
}

/* ───────────── Início ───────────── */
async function boot() {
  document.body.classList.remove('bare');
  const invite = location.pathname.match(/\/convite\/([\w-]+)/);
  if (invite) return inviteScreen(invite[1]);
  try {
    P.me = await api('/me');
  } catch (err) {
    if (err.status === 401 || err.status === 403) return loginScreen();
    viewEl.innerHTML = `<div class="card empty big">${icon('info')}<p>${esc(err.message)}</p></div>`;
    return;
  }
  if (P.me.pending === 'mfa') return mfaScreen();
  if (P.me.pending === 'establishment') return chooseScreen();
  await shell.reloadCatalog().catch(() => {});
  if (P.me.pending === 'mfa_enroll') return enrollScreen();
  P.mode = P.catalog.professionals.find((p) => p.id === P.me.proId)?.category || 'barber';
  shell.applyTheme();
  render();
  live();
  crm.refreshBadge();
  crm.resumePendingContact();
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && P.me?.establishment) crm.resumePendingContact(); });

registerSW('/painel/sw.js', '/painel/');
boot();
