// Sessão e estrutura comuns às duas áreas da equipe. Quem decide o que cada um pode é o servidor;
// aqui só se escolhe qual aplicativo abrir e quais itens mostrar.
import { api as call, debounce, esc, first, setTimezone, subscribe } from '../core.js';
import { applyBrand } from '../brand.js';
import { googleLogo, icon } from '../icons.js';
import { $, avatar, busy, closeSheet, fail, failed, field, guardBfcache, onSubmit, registerSW, route, sheetOpen, takeGoogleResult, toast } from '../ui.js';

export const T = { me: null, cat: null, badge: 0 };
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

const bare = (inner) => { document.body.innerHTML = `<main class="bare"><div class="card stack">${inner}</div></main>`; };

async function login(area) {
  const o = await call('/api/staff/auth/options');
  applyBrand(o.brandColor);
  const mine = o.demoUsers.filter((u) => (area === 'equipe') === (u.role === 'professional'));
  bare(`<div class="stack tight">${avatar({ name: o.name, photo: o.logo }, 'lg sq')}<h1>${area === 'equipe' ? 'Área do colaborador' : 'Área administrativa'}</h1><p class="soft">${esc(o.name)}</p></div>
    ${o.google ? `<a class="btn block" href="/auth/google?area=staff&next=${encodeURIComponent(location.hash)}">${googleLogo} Entrar com Google</a><p class="small muted">Use o e-mail Google cadastrado pelo administrador.</p>` : ''}
    ${o.demo ? `<div class="notice plain">${icon('info')}<span>Demonstração: entre sem senha, com dados fictícios.</span></div><div class="card">${mine.map((u) => `<button class="row" data-id="${esc(u.id)}">${avatar(u)}<span class="grow"><span class="title">${esc(u.name)}</span><span class="small muted">${esc(u.roleLabel)}</span></span>${icon('right')}</button>`).join('')}</div>` : ''}
    ${!o.google && !o.demo ? `<div class="notice warn">${icon('info')}<span>O login com Google ainda não foi configurado. Veja o README ou use o modo de demonstração.</span></div>` : ''}
    <a class="link" href="${area === 'equipe' ? '/admin/' : '/equipe/'}">${area === 'equipe' ? 'Sou administrador' : 'Sou colaborador'}</a>`);
  document.body.onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) busy(b, async () => { try { const r = await call('/api/staff/auth/demo', { method: 'POST', body: { userId: b.dataset.id } }); location.replace(`/${r.area}/`); } catch (err) { fail(err); } }); };
}
function mfa() {
  bare(`<h1>Verificação em duas etapas</h1><p class="soft">Digite o código de 6 dígitos do seu aplicativo autenticador.</p><form class="form" novalidate>${field('code', 'Código', { attrs: 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" autofocus' })}<button class="btn primary" type="submit">Confirmar</button></form><button class="link" id="out">Usar outra conta</button>`);
  onSubmit($('form'), async (f) => { await call('/api/staff/mfa/verify', { method: 'POST', body: { code: f.code.value.trim() } }); location.reload(); });
  $('#out').onclick = async () => { await call('/api/staff/auth/logout', { method: 'POST' }); location.reload(); };
}

/**
 * routes: { rota: { view, label, icon, show?, group?, bottom?, parent? } } — a primeira visível é a inicial.
 * groups: ordem dos blocos do menu lateral.
 */
export async function start({ area, routes, groups, home, onEvent }) {
  const google = takeGoogleResult();
  guardBfcache();
  try {
    const me = await call('/api/staff/me');
    if (me.pending === 'login') { await login(area); if (google?.message) toast(...google.message); return undefined; }
    if (me.pending === 'mfa') return mfa();
    if (me.area !== area) return location.replace(`/${me.area}/${location.search}`);
    T.me = me;
    await loadCatalog();
  } catch (err) {
    if (err.status === 401) { await login(area).catch((e) => bare(failed(e))); if (google?.message) toast(...google.message); return undefined; }
    bare(failed(err)); $('[data-retry]').onclick = () => location.reload(); return undefined;
  }
  setTimezone(T.cat.timezone);
  document.body.innerHTML = `<a class="skip" href="#main">Ir para o conteúdo</a><div class="app"><aside class="side" id="side"></aside><main class="main" id="main" tabindex="-1"></main></div><nav class="bottom-nav" id="nav" aria-label="Principal"></nav>`;
  if (google?.message) toast(...google.message);
  const visible = (r) => routes[r] && (!routes[r].show || routes[r].show());

  const chrome = (active) => {
    const s = T.cat.settings, cur = routes[active].parent || active;
    applyBrand(s.brandColor);
    document.title = `${routes[active].label} · ${s.name}`;
    const a = (r) => `<a href="#/${r}" ${r === cur ? 'aria-current="page"' : ''} title="${routes[r].label}">${icon(routes[r].icon)}<span>${routes[r].label}</span>${routes[r].badge && T.badge ? `<span class="count">${T.badge}</span>` : ''}</a>`;
    $('#side').innerHTML = `<div class="brand">${avatar({ name: s.name, photo: s.logo }, 'sq')}<span>${esc(s.name)}</span></div>${groups.map((g) => `<nav>${Object.keys(routes).filter((r) => routes[r].group === g && visible(r)).map(a).join('')}</nav>`).join('')}
      <nav class="me"><a href="#/${home.account}" ${active === home.account ? 'aria-current="page"' : ''} title="Minha conta">${avatar(T.me, 'sm')}<span class="grow"><span>${esc(first(T.me.name))}</span><span class="xs muted">${esc(T.me.roleLabel)}</span></span></a></nav>`;
    $('#nav').innerHTML = Object.keys(routes).filter((r) => routes[r].bottom && visible(r)).map((r) => `<a href="#/${r}" ${r === cur || (r === 'mais' && !routes[cur].bottom) ? 'aria-current="page"' : ''}>${icon(routes[r].icon)}<span>${routes[r].short || routes[r].label}</span>${routes[r].badge && T.badge ? `<span class="dot">${T.badge}</span>` : ''}</a>`).join('');
  };
  let active;
  const render = () => {
    const { name, param } = route();
    nav++;
    active = visible(name) ? name : home.route;
    chrome(active);
    const main = $('#main');
    main.className = 'main'; main.onclick = null;
    main.innerHTML = `${T.me.demo ? '<p class="demo-bar">Demonstração com dados fictícios</p>' : ''}<div id="view"></div>`;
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
