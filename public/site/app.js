// Aplicativo de AGENDAMENTO (cliente): navegação, login e avisos em tempo real. Não contém nada da Gestão.
import { api, debounce, esc, first, setTimezone, subscribe } from '../shared/core.js';
import { googleLogo, icon } from '../shared/icons.js';
import { $, avatar, busy, closeSheet, fail, failed, field, guardBfcache, onSeg, onSubmit, registerSW, route, seg, sheet, sheetOpen, takeGoogleResult, themeToggle, toast } from '../shared/ui.js';
import { applyBrand } from '../shared/brand.js';
import { lockup } from '../shared/logo.js';
import { hooks, loadCatalog, S, store } from './state.js';
import * as booking from './views/booking.js';
import * as home from './views/home.js';
import * as mine from './views/mine.js';
import * as profile from './views/profile.js';

const ROUTES = { '': [home, 'Início', 'home'], agendar: [booking, 'Agendar', 'calendar'], horarios: [mine, 'Meus horários', 'clock'], perfil: [profile, 'Perfil', 'user'] };
const view = $('#view');

function chrome(name) {
  const s = S.cat.settings;
  document.title = `${s.name} · Agendamento online`;
  applyBrand(s.brandColor);
  const link = (r, inner) => `<a href="#/${r}" ${r === name ? 'aria-current="page"' : ''}>${inner}</a>`;
  $('#top').innerHTML = `<div class="in"><a class="brand" href="#/">${avatar({ name: s.name, photo: s.logo }, 'sq')}<span>${esc(s.name)}</span></a>
    <nav aria-label="Principal">${['', 'agendar', 'horarios'].map((r) => link(r, ROUTES[r][1])).join('')}${S.me ? link('perfil', esc(first(S.me.name))) : ''}</nav>${themeToggle()}${S.me ? '' : '<button class="btn" data-login>Entrar</button>'}</div>`;
  if (!$('#powered').firstChild) $('#powered').innerHTML = `Powered by ${lockup()}`;
  $('#nav').innerHTML = Object.entries(ROUTES).map(([r, [, label, ico]]) => link(r, `${icon(ico)}<span>${label}</span>`)).join('');
}

function render() {
  const { name, param } = route();
  const r = ROUTES[name] ? name : '';
  S.nav++;
  view.onclick = null; // cada tela liga os próprios toques
  if (r !== 'agendar') booking.leave();
  document.body.classList.remove('booking');
  document.body.dataset.page = r || 'inicio';
  chrome(r);
  ROUTES[r][0].render(view, param);
}
hooks.render = render;

/* ── Login ── */
hooks.login = ({ title = 'Entrar', text = S.cat.auth.local ? 'Para marcar e acompanhar seus horários.' : 'Use sua conta Google para marcar e acompanhar seus horários.', next = location.hash } = {}) => {
  const { google, local, demo, demoUsers } = S.cat.auth;
  const s = sheet({
    title, sub: esc(text),
    body: `${google ? `<a class="btn block" href="/auth/google?area=site&next=${encodeURIComponent(next)}">${googleLogo} Continuar com Google</a><p class="small muted">Usamos só seu nome e e-mail. Conectar a agenda é opcional e fica no seu perfil.</p>` : ''}
      ${demo ? `<div class="notice plain">${icon('info')}<span>Demonstração: entre sem senha, com dados fictícios.</span></div>
        <div class="card">${demoUsers.map((u) => `<button type="button" class="row" data-demo="${esc(u.id)}">${avatar(u, 'sm')}<span class="grow"><span class="title">${esc(u.name)}</span></span>${icon('right')}</button>`).join('')}</div>
        <form class="form" novalidate><div class="field" data-field="name"><label for="dn">Ou use outro nome</label><div class="cluster" style="flex-wrap:nowrap"><input class="input" id="dn" name="name" autocomplete="off" placeholder="Seu nome" /><button class="btn" type="submit">Entrar</button></div></div></form>` : ''}
      ${local ? '<div id="local" class="stack"></div>' : ''}
      ${!google && !demo && !local ? `<div class="notice warn">${icon('info')}<span>O login ainda não foi configurado neste endereço. Para marcar, fale com o estabelecimento.</span></div>` : ''}`,
  });
  const enter = async (body) => { await api('/api/auth/demo', { method: 'POST', body }); s.close(true); await fresh(); };
  s.el.addEventListener('click', (e) => { const b = e.target.closest('[data-demo]'); if (b) busy(b, () => enter({ userId: b.dataset.demo }).catch(fail)); });
  if (demo) onSubmit(s.el, (f) => enter({ name: f.name.value }));
  if (local) account(s, $('#local', s.el), 'new');
};
/** Conta com e-mail e senha: criar (padrão, quase sempre é a primeira vez) ou entrar. */
function account(s, box, mode) {
  const create = mode === 'new', pw = (hint) => field('password', create ? 'Crie uma senha' : 'Senha', { type: 'password', hint, attrs: `autocomplete="${create ? 'new-password' : 'current-password'}" maxlength="128"` });
  const typed = $('[name=email]', box)?.value || '';
  box.innerHTML = `${seg('conta', [['new', 'Criar conta'], ['in', 'Já tenho conta']], mode, 'fill')}<form class="form" novalidate>${create ? field('name', 'Nome', { attrs: 'autocomplete="name" maxlength="80"' }) : ''}${field('email', 'E-mail', { type: 'email', value: typed, attrs: 'autocomplete="email" autocapitalize="off" maxlength="160"' })}${pw(create ? 'Pelo menos 8 caracteres.' : '')}<button class="btn primary" type="submit">${create ? 'Criar conta' : 'Entrar'}</button></form>${create ? '' : '<p class="small muted">Esqueceu a senha? Fale com o estabelecimento.</p>'}`;
  onSeg(box, 'conta', (m) => account(s, box, m));
  onSubmit(box, async (f) => { await api(`/api/auth/${create ? 'register' : 'login'}`, { method: 'POST', body: { ...(create ? { name: f.name.value } : {}), email: f.email.value, password: f.password.value } }); s.close(true); await fresh(); });
}
/** Conta nova na tela: recarrega dados e descarta tudo o que era da conta anterior. */
async function fresh() {
  booking.reset(); mine.reset();
  await loadCatalog();
  render();
}
export async function logout() {
  await booking.release();
  await api('/api/auth/logout', { method: 'POST' });
  store.clear();
  location.replace('/'); // página nova: nada da conta anterior sobra na memória
}
hooks.logout = logout;

document.addEventListener('click', (e) => { if (e.target.closest('[data-login]')) hooks.login(); if (e.target.closest('[data-retry]')) render(); });
window.addEventListener('hashchange', () => { if (!S.cat) return; closeSheet(true); render(); window.scrollTo({ top: 0, behavior: 'instant' }); view.focus({ preventScroll: true }); });
guardBfcache();

const onCatalog = debounce(async () => { try { await loadCatalog(); if (!sheetOpen() && !booking.confirming()) render(); } catch { /* tenta no próximo aviso */ } }, 300);

async function boot() {
  try { await loadCatalog(); } catch (err) { view.innerHTML = failed(err); $('[data-retry]').onclick = (e) => { e.stopPropagation(); boot(); }; return; }
  if (S.cat.notice) toast(S.cat.notice);
  setTimezone(S.cat.timezone);
  const google = takeGoogleResult();
  if (google?.message) toast(...google.message);
  const q = new URLSearchParams(location.search);
  if (q.has('r')) {
    const ref = q.get('r');
    history.replaceState(null, '', '/');
    try { const r = await api(`/api/ref?r=${encodeURIComponent(ref)}`); if (r.valid) { S.ref = ref; store.set('ref', ref); booking.preset(r); location.hash = '#/agendar'; } } catch { /* link vencido: segue para o início */ }
  } else S.ref = store.get('ref');
  render();
  subscribe('/api/stream', (ev) => { if (ev.type === 'slots') booking.onSlots(ev.proId); if (ev.type === 'catalog') onCatalog(); });
  registerSW();
}
boot();
