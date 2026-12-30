// Gestão: sessão, tela de entrada, menu e troca de telas. Quem decide o que cada um pode é o servidor;
// aqui só se escolhe o que mostrar.
import { api as call, debounce, esc, first, setTimezone, subscribe } from '../shared/core.js';
import { googleLogo, icon } from '../shared/icons.js';
import { arcs, lockup } from '../shared/logo.js';
import { $, avatar, busy, closeSheet, fail, failed, field, guardBfcache, invalid, onSubmit, registerSW, route, sheetOpen, takeGoogleResult, themeToggle, toast } from '../shared/ui.js';

export const T = { me: null, cat: null, badges: {} };
let nav = 0; // muda a cada troca de tela
const NEVER = new Promise(() => {});
/** Leituras pertencem à tela que as pediu: se a pessoa já mudou de tela, a resposta (ou o erro) é descartada.
 *  `app: true` marca o que é do aplicativo todo. Gravações sempre terminam. */
export const api = (path, { app = false, ...opts } = {}) => {
  const mine = nav, read = !app && (opts.method || 'GET') === 'GET', left = () => read && mine !== nav;
  return call(`/api/staff/${path}`, opts).then((r) => (left() ? NEVER : r), (err) => {
    if (['login_required', 'access_revoked', 'mfa_required'].includes(err.code) && T.me) { T.me = null; location.reload(); }
    if (left()) return NEVER;
    throw err;
  });
};
export const can = (p) => T.me.perms.includes(p);
export const proOf = (id) => T.cat.pros.find((p) => p.id === id);
export const svcOf = (id) => T.cat.services.find((s) => s.id === id);
export const loadCatalog = async () => { T.cat = await api('catalog', { app: true }); };
export async function logout() { try { await api('auth/logout', { method: 'POST' }); } catch (err) { fail(err); return; } location.replace(location.pathname); }

/** Telas antes de entrar: a marca TeuRitmo de um lado, a ação do outro. */
const bare = (inner) => { document.body.innerHTML = `<div class="gate"><header class="noir">${lockup()}<p class="motto">Teu negócio.<br />Teu <span>ritmo.</span></p>${arcs()}<p class="firm">Ritmo Soluções Software</p></header><main class="bare">${themeToggle('corner')}<div class="stack">${inner}</div></main></div>`; };

const password = (name, label, extra = {}) => field(name, label, { type: 'password', attrs: `autocomplete="${name === 'password' ? 'current-password' : 'new-password'}" maxlength="128"`, ...extra });
/** Primeiro acesso: o link traz o código, e a própria pessoa cria a senha. */
async function firstAccess(code, o) {
  history.replaceState(null, '', location.pathname); // o código não fica no endereço nem no histórico
  let who;
  try { who = await call('/api/staff/auth/first', { method: 'POST', body: { code } }); } catch (err) { await login(true); toast(err.message, 'bad'); return; }
  document.title = `Gestão · ${o.name}`;
  bare(`<div class="who">${avatar({ name: o.name, photo: o.logo }, 'sq')}<div class="grow"><h1>${esc(o.name)}</h1><p class="small soft">Primeiro acesso</p></div></div>
    <p>Olá, <strong>${esc(who.name)}</strong>. Crie a sua senha para entrar na Gestão. Só você vai saber qual é.</p>
    <form class="form" novalidate>${field('login', 'Seu usuário', { value: who.login, attrs: 'readonly autocomplete="username"' })}${password('new', 'Crie uma senha', { hint: 'Pelo menos 8 caracteres.' })}${password('again', 'Repita a senha')}<button class="btn primary" type="submit">Criar senha e entrar</button></form>`);
  onSubmit($('form'), async (f) => {
    if (f.new.value.length < 8) throw invalid({ new: 'Use pelo menos 8 caracteres' });
    if (f.new.value !== f.again.value) throw invalid({ again: 'As senhas não são iguais' });
    try { await call('/api/staff/auth/password', { method: 'POST', body: { code, password: f.new.value } }); } catch (err) { if (err.fields?.password) throw invalid({ new: err.fields.password }); throw err; }
    location.reload();
  });
}

async function login(plain = false) {
  const o = await call('/api/staff/auth/options'), code = new URLSearchParams(location.search).get('acesso');
  if (code && o.local && !plain) { await firstAccess(code, o); return; }
  document.title = `Gestão · ${o.name}`;
  bare(`<div class="who">${avatar({ name: o.name, photo: o.logo }, 'sq')}<div class="grow"><h1>${esc(o.name)}</h1><p class="small soft">Gestão</p></div></div>
    ${o.notice ? `<div class="notice plain" role="status">${icon('info')}<span>${esc(o.notice)}</span></div>` : ''}
    ${o.local ? `<form class="form" novalidate>${field('login', 'Usuário ou e-mail', { attrs: 'autocomplete="username" autocapitalize="off" spellcheck="false" maxlength="160"' })}${password('password', 'Senha')}<button class="btn primary" type="submit">Entrar</button></form><p class="small muted">Primeira vez aqui ou esqueceu a senha? Use o link de acesso enviado por quem administra.</p>` : ''}
    ${o.google ? `<a class="btn block" href="/auth/google?area=staff&next=${encodeURIComponent(location.hash)}">${googleLogo} Entrar com Google</a><p class="small muted">Use o e-mail que o administrador liberou.</p>` : ''}
    ${o.demo ? `<div><p class="small muted" style="margin-bottom:8px">Demonstração, sem senha. Entrar como:</p><ul class="plain">${o.demoUsers.map((u) => `<li><button class="row" data-id="${esc(u.id)}">${avatar(u)}<span class="grow"><span class="title">${esc(u.name)}</span><span class="small muted">${esc(u.roleLabel)}</span></span>${icon('right')}</button></li>`).join('')}</ul></div>` : ''}
    ${!o.google && !o.demo && !o.local ? `<div class="notice warn">${icon('info')}<span>O login com Google ainda não foi configurado neste servidor. O passo a passo está em docs/GOOGLE.md.</span></div>` : ''}`);
  if (o.local) onSubmit($('form'), async (f) => { if (!f.login.value.trim()) throw invalid({ login: 'Informe o usuário' }); if (!f.password.value) throw invalid({ password: 'Informe a senha' }); await call('/api/staff/auth/login', { method: 'POST', body: { login: f.login.value.trim(), password: f.password.value } }); location.reload(); });
  document.body.onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) busy(b, async () => { try { await call('/api/staff/auth/demo', { method: 'POST', body: { userId: b.dataset.id } }); location.reload(); } catch (err) { fail(err); } }); };
}
function mfa() {
  bare(`<h1>Verificação em duas etapas</h1><p class="soft">Digite o código de 6 dígitos do seu aplicativo autenticador.</p><form class="form" novalidate>${field('code', 'Código', { attrs: 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" autofocus' })}<button class="btn primary" type="submit">Confirmar</button></form><button class="link" id="out">Usar outra conta</button>`);
  onSubmit($('form'), async (f) => { await call('/api/staff/mfa/verify', { method: 'POST', body: { code: f.code.value.trim() } }); location.reload(); });
  $('#out').onclick = async () => { await call('/api/staff/auth/logout', { method: 'POST' }); location.reload(); };
}

/**
 * routes: { rota: { view, label, icon, short?, show?, bottom?, parent? } }
 * menu: [['', [rotas]], ['Título', [rotas], { fold: true }]] — a mesma lista desenha o menu lateral e a tela Mais.
 */
export async function start({ routes, menu, onEvent, create, search }) {
  const google = takeGoogleResult();
  guardBfcache();
  const enter = async () => { await login().catch((e) => bare(failed(e))); if (google?.message) toast(...google.message); };
  try {
    const me = await call('/api/staff/me');
    if (me.pending === 'login') return enter();
    if (me.pending === 'mfa') return mfa();
    T.me = me;
    await loadCatalog();
  } catch (err) {
    if (err.status === 401) return enter();
    bare(failed(err)); $('[data-retry]').onclick = () => location.reload(); return undefined;
  }
  setTimezone(T.cat.timezone);
  document.body.innerHTML = `<a class="skip" href="#main">Ir para o conteúdo</a><div class="app" id="app"><aside class="side" id="side"></aside><div class="col-main"><header class="topbar" id="topbar">${can('clients.view') ? `<div class="search">${icon('search')}<input class="input" type="search" id="find-top" placeholder="Buscar cliente" aria-label="Buscar cliente por nome ou WhatsApp" autocomplete="off" /><div class="found" id="found-top"></div></div>` : '<span></span>'}<div class="cluster">${can('clients.edit') ? `<button class="btn primary" data-new>${icon('plus')} Agendar</button>` : ''}${can('agenda.all') ? `<a class="icon-btn bell" id="bell" href="#/inicio"></a>` : ''}${themeToggle()}</div></header><main class="main" id="main" tabindex="-1"></main></div></div><nav class="bottom-nav" id="nav" aria-label="Principal"></nav>`;
  if (google?.message) toast(...google.message);
  const visible = (r) => routes[r] && (!routes[r].show || routes[r].show());
  T.menu = () => menu.map(([title, names, o]) => [title, names.filter(visible).map((r) => [r, routes[r]]), o || {}]).filter(([, l]) => l.length);

  // Menu recolhido: escolha de cada pessoa, neste aparelho. Entre 768 e 1099 px ele já começa estreito
  const FOLD = 'agenda.menu', slim = matchMedia('(max-width: 1099px)');
  const folded = () => { try { return localStorage.getItem(FOLD) === 'recolhido'; } catch { return false; } };
  const setRail = () => $('#app').classList.toggle('rail', slim.matches || folded());
  setRail(); slim.addEventListener('change', setRail);
  $('#topbar').addEventListener('click', (e) => { if (e.target.closest('[data-new]')) (routes[active].view.create || create)(); });
  search?.($('#find-top'), $('#found-top'));

  const opened = new Set();
  let last = null;
  const chrome = (active) => {
    const s = T.cat.settings, cur = routes[active].parent || active;
    document.title = `${routes[active].label} · ${s.name}`;
    // Entrar numa tela abre a seção dela; depois vale o que a pessoa escolher
    if (cur !== last) { last = cur; const g = T.menu().find(([, l, o]) => o.fold && l.some(([n]) => n === cur)); if (g) { opened.clear(); opened.add(g[0]); } }
    const badge = (r, cls) => (T.badges[r.badge] ? `<span class="${cls}" aria-label="${T.badges[r.badge]} pendentes">${T.badges[r.badge]}</span>` : '');
    const a = ([n, r]) => `<a href="#/${n}" ${n === cur ? 'aria-current="page"' : ''} title="${r.label}">${icon(r.icon)}<span>${r.label}</span>${badge(r, 'count')}</a>`;
    const small = folded(), place = `${avatar({ name: s.name, photo: s.logo }, 'sq sm')}<span class="grow">${esc(s.name)}</span>`;
    $('#side').innerHTML = `<div class="top"><a class="home" href="#/inicio" aria-label="TeuRitmo, ir para o início">${lockup()}</a><button class="icon-btn" data-rail aria-expanded="${!small}" aria-label="${small ? 'Expandir o menu' : 'Recolher o menu'}" title="${small ? 'Expandir o menu' : 'Recolher o menu'}">${icon('panel')}</button></div>
      ${can('settings.manage') ? `<a class="place" href="${esc(T.cat.siteUrl)}/" target="_blank" rel="noopener" title="Abrir a página de agendamento">${place}${icon('external')}</a>` : `<div class="place">${place}</div>`}
      ${T.menu().map(([title, list, o]) => { const open = !o.fold || opened.has(title); return `<nav ${title ? `aria-label="${title}"` : 'aria-label="Principal"'} class="${o.fold ? 'fold' : ''}">${o.fold ? `<button data-fold="${title}" aria-expanded="${open}">${icon(o.icon)}<span>${title}</span>${icon('down')}</button>` : title ? `<p>${title}</p>` : ''}${open ? `<div>${list.map(a).join('')}</div>` : ''}</nav>`; }).join('')}
      <nav class="rail" aria-label="Mais"><a href="#/mais" ${cur === 'mais' || !T.menu().some(([, l, o]) => !o.fold && l.some(([n]) => n === cur)) ? 'aria-current="page"' : ''} title="Mais">${icon('more')}</a></nav>
      <nav class="me" aria-label="Minha conta"><a href="#/conta" ${active === 'conta' ? 'aria-current="page"' : ''} title="Minha conta">${avatar(T.me, 'sm')}<span class="grow"><span>${esc(first(T.me.name))}</span><span class="xs muted">${esc(T.me.roleLabel)}</span></span></a></nav>`;
    if ($('#bell')) { const n = T.badges.alerts || 0; $('#bell').innerHTML = `${icon('bell')}${n ? `<span class="count">${n}</span>` : ''}`; const t = n ? `${n === 1 ? '1 alerta' : `${n} alertas`} da agenda` : 'Nenhum alerta da agenda'; $('#bell').setAttribute('aria-label', t); $('#bell').title = t; }
    const isBottom = (r) => (typeof routes[r].bottom === 'function' ? routes[r].bottom() : routes[r].bottom);
    $('#nav').innerHTML = Object.keys(routes).filter((r) => isBottom(r) && visible(r)).map((r) => `<a href="#/${r}" ${r === cur || (r === 'mais' && !isBottom(cur)) ? 'aria-current="page"' : ''}>${icon(routes[r].icon)}<span>${routes[r].short || routes[r].label}</span>${badge(routes[r], 'dot')}</a>`).join('');
  };
  $('#side').addEventListener('click', (e) => { if (e.target.closest('[data-rail]')) { try { if (folded()) localStorage.removeItem(FOLD); else localStorage.setItem(FOLD, 'recolhido'); } catch { /* sem armazenamento */ } setRail(); chrome(active); $('[data-rail]').focus(); return; } const b = e.target.closest('[data-fold]'); if (!b) return; const t = b.dataset.fold; if (opened.has(t)) opened.delete(t); else opened.add(t); chrome(active); $(`[data-fold="${t}"]`).focus(); });
  let active;
  const render = () => {
    const { name, param } = route();
    nav++;
    active = visible(name) ? name : 'inicio';
    chrome(active);
    const main = $('#main');
    main.className = 'main'; main.onclick = null;
    main.innerHTML = `${T.me.demo ? '<p class="demo-bar">Demonstração: dados fictícios</p>' : ''}<div id="view"></div>`;
    Promise.resolve(routes[active].view.render($('#view'), param)).catch((err) => { const v = $('#view'); if (v) v.innerHTML = failed(err); });
  };
  T.render = render;
  T.chrome = () => chrome(active);
  document.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) render(); });
  window.addEventListener('hashchange', () => { closeSheet(true); render(); window.scrollTo({ top: 0, behavior: 'instant' }); $('#main').focus({ preventScroll: true }); });
  const refresh = debounce(() => { if (!sheetOpen()) routes[active].view.refresh?.(); }, 400);
  subscribe('/api/staff/stream', async (ev) => {
    if (ev.type === 'catalog') { try { await loadCatalog(); chrome(active); } catch { /* próxima vez */ } }
    onEvent?.(ev);
    refresh();
  });
  // Voltou para a aba depois de um tempo (ou virou o dia): atualiza
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  render();
  registerSW();
  return undefined;
}
