// Administração da plataforma SaaS: estabelecimentos, proprietários e status.
// Não exibe dados de clientes nem agendas — só metadados.
import { api as raw } from '../shared/api.js';
import { googleLogo, icon } from '../shared/icons.js';
import { $, busy, closeSheet, openSheet, toast } from '../shared/ui.js';
import { esc } from '../shared/utils.js';

const api = (p, o) => raw(`/api/plataforma${p}`, o);
const view = $('#view');

async function boot() {
  try { const me = await api('/me'); return home(me.user); } catch { return login(); }
}

async function login() {
  const opts = await api('/auth/options').catch(() => ({}));
  const err = new URLSearchParams(location.search).get('erro');
  view.innerHTML = `<section class="auth-card card">
    <div class="auth-brand"><span class="brand-mark">${icon('store')}</span><div><h1>Plataforma</h1><p class="muted">Acesso exclusivo da administração do SaaS.</p></div></div>
    ${err ? `<p class="notice">${icon('info')} Esta conta não é administradora da plataforma.</p>` : ''}
    ${opts.google ? `<a class="btn btn--google btn--lg btn--block" href="/api/plataforma/auth/google">${googleLogo}<span>Entrar com Google</span></a>` : ''}
    ${opts.demo ? '<button class="btn btn--ghost btn--block" id="demo">Entrar na demonstração</button>' : ''}
  </section>`;
  $('#demo')?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { await api('/auth/demo', { method: 'POST' }); boot(); } catch (er) { toast(er.message, 'err'); } }));
}

async function home(user) {
  const { establishments } = await api('/establishments');
  view.innerHTML = `
    <section class="page-head compact"><div><h1>Estabelecimentos</h1><p class="muted">${esc(user.name)}</p></div>
      <div class="agenda-tools"><button class="btn btn--primary sm" id="new">${icon('plus')} Novo</button><button class="btn btn--ghost sm" id="out">${icon('logout')} Sair</button></div></section>
    <ul class="card-list">${establishments.map((e) => `<li class="card row-card">
      <div class="opp-main static">${icon('store')}<span class="opp-txt"><b>${esc(e.name)}</b>
        <small class="muted">${esc(e.slug)} · ${e.staff} na equipe · ${e.pros} profissionais · ${e.bookings30} agendamentos em 30 dias</small>
        <span class="opp-tags"><span class="st st--${e.status === 'active' ? 'ok' : 'bad'}">${e.status === 'active' ? 'ativo' : 'suspenso'}</span></span></span></div>
      <div class="row-actions">
        <a class="btn btn--ghost sm" href="${esc(e.url)}" target="_blank" rel="noopener">${icon('external')} Site</a>
        <button class="btn btn--ghost sm" data-owner="${esc(e.id)}">${icon('user-plus')} Convidar proprietário</button>
        <button class="btn ${e.status === 'active' ? 'btn--danger' : 'btn--ghost'} sm" data-status="${e.status === 'active' ? 'suspended' : 'active'}" data-id="${esc(e.id)}">${e.status === 'active' ? 'Suspender' : 'Reativar'}</button>
      </div></li>`).join('')}</ul>`;
  $('#out').onclick = async () => { await api('/auth/logout', { method: 'POST' }); boot(); };
  $('#new').onclick = newSheet;
  view.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    try { await api(`/establishments/${b.dataset.id}`, { method: 'PATCH', body: { status: b.dataset.status } }); home(user); } catch (er) { toast(er.message, 'err'); }
  })));
  view.querySelectorAll('[data-owner]').forEach((b) => b.addEventListener('click', () => {
    const body = openSheet(`<div class="modal-head"><div><h2>Convidar proprietário</h2></div></div>
      <form class="form" id="of"><label class="field"><span>E-mail Google</span><div class="input"><input id="oe" type="email" required /></div></label>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--block">Gerar convite</button></div></form>`);
    body.querySelector('#of').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try { const r = await api(`/establishments/${b.dataset.owner}/owner-invite`, { method: 'POST', body: { email: body.querySelector('#oe').value } }); showLink(r.inviteUrl); } catch (er) { toast(er.message, 'err'); }
    });
  }));
  function newSheet() {
    const body = openSheet(`<div class="modal-head"><div><h2>Novo estabelecimento</h2><p class="muted">O proprietário recebe um convite para entrar no painel.</p></div></div>
      <form class="form" id="nf">
        <label class="field"><span>Nome</span><div class="input"><input id="nn" required /></div></label>
        <label class="field"><span>Endereço (subdomínio)</span><div class="input"><input id="ns" required pattern="[a-z0-9-]{3,40}" placeholder="minha-barbearia" /></div></label>
        <label class="field"><span>E-mail do proprietário</span><div class="input"><input id="ne" type="email" required /></div></label>
        <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--block">Criar</button></div>
      </form>`);
    body.querySelector('#nf').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const r = await api('/establishments', { method: 'POST', body: { name: body.querySelector('#nn').value, slug: body.querySelector('#ns').value, ownerEmail: body.querySelector('#ne').value } });
        showLink(r.inviteUrl);
        home(user);
      } catch (er) { toast(er.message, 'err'); }
    });
  }
}

function showLink(url) {
  const body = openSheet(`<div class="modal-head"><div><h2>Convite do proprietário</h2><p class="muted">Envie este link. Ele aparece só agora.</p></div></div>
    <div class="input"><input value="${esc(url)}" readonly id="lk" /></div>
    <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--block" id="cp">Copiar</button></div>`);
  body.querySelector('#cp').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Copiado.'); closeSheet(); } catch { body.querySelector('#lk').select(); } };
}

document.addEventListener('click', (e) => { if (e.target.closest('[data-action=close-modal]')) closeSheet(); });
boot();
