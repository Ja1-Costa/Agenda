// Aplicativo de AGENDAMENTO (cliente): navegação, login e avisos em tempo real. Não contém nada da Gestão.
import { api, debounce, esc, first, setTimezone, subscribe, waUrl } from '../shared/core.js';
import { googleLogo, icon } from '../shared/icons.js';
import { $, avatar, busy, closeSheet, fail, failed, field, guardBfcache, onSubmit, registerSW, route, sheet, sheetOpen, takeGoogleResult, themeToggle, toast } from '../shared/ui.js';
import { applyBrand } from '../shared/brand.js';
import { lockup } from '../shared/logo.js';
import { hooks, loadCatalog, S, store } from './state.js';
import * as booking from './views/booking.js';
import * as home from './views/home.js';
import * as mine from './views/mine.js';
import * as privacy from './views/privacy.js';
import * as profile from './views/profile.js';

const ROUTES = { '': [home, 'Início', 'home'], agendar: [booking, 'Agendar', 'calendar'], horarios: [mine, 'Meus horários', 'clock'], perfil: [profile, 'Perfil', 'user'] };
const HIDDEN = { privacidade: [privacy] }; // telas fora do menu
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
  const r = ROUTES[name] || HIDDEN[name] ? name : '';
  S.nav++;
  view.onclick = null; // cada tela liga os próprios toques
  if (r !== 'agendar') booking.leave();
  document.body.classList.remove('booking');
  document.body.dataset.page = r || 'inicio';
  chrome(r);
  (ROUTES[r] || HIDDEN[r])[0].render(view, param);
}
hooks.render = render;

/* ── Login ── */
hooks.login = ({ title = 'Entrar', text = S.cat.auth.local ? 'Para marcar e acompanhar seus horários.' : 'Use sua conta Google para marcar e acompanhar seus horários.', next = location.hash } = {}) => {
  const { google, local, demo, demoUsers } = S.cat.auth;
  const s = sheet({
    title, sub: esc(text),
    body: `${google ? `<div class="card pad stack tight"><a class="btn block" href="/auth/google?area=site&next=${encodeURIComponent(next)}">${googleLogo} Continuar com Google</a><ul class="perks small">${[['check', 'Sem senha para lembrar'], ['calendar', 'Seus horários podem entrar sozinhos na sua agenda'], ['bell', 'Com a agenda conectada, o celular avisa antes']].map(([i, t]) => `<li>${icon(i)}<span>${t}</span></li>`).join('')}</ul></div>${local ? '<p class="small muted or">Ou só informe seus dados</p>' : ''}` : ''}
      ${demo ? `<div class="notice plain">${icon('info')}<span>Demonstração: entre sem senha, com dados fictícios.</span></div>
        <div class="card">${demoUsers.map((u) => `<button type="button" class="row" data-demo="${esc(u.id)}">${avatar(u, 'sm')}<span class="grow"><span class="title">${esc(u.name)}</span></span>${icon('right')}</button>`).join('')}</div>
        <form class="form" novalidate><div class="field" data-field="name"><label for="dn">Ou use outro nome</label><div class="cluster" style="flex-wrap:nowrap"><input class="input" id="dn" name="name" autocomplete="off" placeholder="Seu nome" /><button class="btn" type="submit">Entrar</button></div></div></form>` : ''}
      ${local ? '<div id="local" class="stack"></div>' : ''}
      ${!google && !demo && !local ? `<div class="notice warn">${icon('info')}<span>O login ainda não foi configurado neste endereço. Para marcar, fale com o estabelecimento.</span></div>` : ''}`,
  });
  const enter = async (body) => { await api('/api/auth/demo', { method: 'POST', body }); s.close(true); await fresh(); };
  s.el.addEventListener('click', (e) => { const b = e.target.closest('[data-demo]'); if (b) busy(b, () => enter({ userId: b.dataset.demo }).catch(fail)); });
  if (demo) onSubmit(s.el, (f) => enter({ name: f.name.value }));
  if (local) account(s, $('#local', s.el), 'guest');
};
/** Sem conta: nome e um contato, e pronto. Quem já tinha criado senha ainda entra com ela. */
function account(s, box, mode) {
  const guest = mode === 'guest', must = S.cat.settings.requirePhone;
  box.innerHTML = guest ? `<form class="form" novalidate>${field('name', 'Nome', { attrs: 'autocomplete="name" maxlength="80"' })}${field('contact', must ? 'WhatsApp' : 'WhatsApp ou e-mail', { type: must ? 'tel' : 'text', attrs: 'autocomplete="tel" autocapitalize="off" spellcheck="false" maxlength="160" placeholder="(11) 90000-0000"' })}<div class="notice plain">${icon('whatsapp')}<span class="small"><span class="strong">${must ? 'Para que serve?' : 'Prefira o WhatsApp.'}</span> Por ele a equipe avisa você se precisar desmarcar ou remarcar, ou se houver um imprevisto.</span></div><button class="btn primary" type="submit">Continuar</button></form>
      <p class="small muted">Sem senha. Seus horários ficam neste aparelho. Ao continuar, você concorda com o <a href="#/privacidade">uso dos seus dados</a>.</p><p class="small"><button type="button" class="link" data-mode="in">Já tenho conta com senha</button></p>`
    : `<form class="form" novalidate>${field('email', 'E-mail', { type: 'email', attrs: 'autocomplete="email" autocapitalize="off" maxlength="160"' })}${field('password', 'Senha', { type: 'password', attrs: 'autocomplete="current-password" maxlength="128"' })}<button class="btn primary" type="submit">Entrar</button></form>
      <p class="small muted">Esqueceu a senha? Peça um link de nova senha ao estabelecimento.${S.cat.settings.whatsapp ? ` <a target="_blank" rel="noopener" href="${esc(waUrl(S.cat.settings.whatsapp, 'Oi! Esqueci minha senha do aplicativo de agendamento. Pode me enviar um link para criar outra?'))}">Pedir pelo WhatsApp</a>` : ''}</p><p class="small"><button type="button" class="link" data-mode="guest">Continuar sem conta</button></p>`;
  $('[data-mode]', box).onclick = (e) => account(s, box, e.currentTarget.dataset.mode);
  onSubmit(box, async (f) => { await api(`/api/auth/${guest ? 'guest' : 'login'}`, { method: 'POST', body: guest ? { name: f.name.value, contact: f.contact.value } : { email: f.email.value, password: f.password.value } }); s.close(true); await fresh(); });
}
/** Link de nova senha, enviado pela equipe. O código sai do endereço assim que a tela abre. */
function newPassword(code) {
  const s = sheet({ title: 'Crie uma nova senha', sub: 'Só você vai saber qual é.', form: true, body: field('password', 'Nova senha', { type: 'password', hint: 'Pelo menos 8 caracteres.', attrs: 'autocomplete="new-password" maxlength="128"' }), foot: '<button class="btn primary" type="submit">Salvar e entrar</button>' });
  onSubmit(s.el, async (f) => { await api('/api/auth/reset', { method: 'POST', body: { code, password: f.password.value } }); s.close(true); toast('Senha nova salva.'); await fresh(); });
}
/** Limite ou bloqueio: sozinha a pessoa não resolve, então já oferece a conversa. */
hooks.talk = (message) => sheet({ title: 'Fale com o estabelecimento', body: `<p class="soft">${esc(message)}</p>`, foot: `<button class="btn" data-close>Fechar</button>${S.cat.settings.whatsapp ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(waUrl(S.cat.settings.whatsapp, 'Oi! Tentei marcar um horário pelo aplicativo e não consegui. Pode me ajudar?'))}">${icon('whatsapp')} WhatsApp</a>` : ''}` });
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
  if (q.has('entrar')) { const code = q.get('entrar'); history.replaceState(null, '', `/${location.hash}`); try { await api('/api/auth/reset', { method: 'POST', body: { code } }); await loadCatalog(); location.hash = '#/horarios'; render(); } catch (err) { fail(err); } }
  if (q.has('senha')) { const code = q.get('senha'); history.replaceState(null, '', `/${location.hash}`); newPassword(code); }
  subscribe('/api/stream', (ev) => { if (ev.type === 'slots') booking.onSlots(ev.proId); if (ev.type === 'catalog') onCatalog(); });
  registerSW();
}
boot();
