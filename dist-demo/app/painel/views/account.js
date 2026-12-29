// Minha conta: verificação em duas etapas, sessões abertas e vínculo com o Google Agenda.
import { googleLogo, icon } from '../../shared/icons.js';
import { avatar, busy, confirmSheet, toast } from '../../shared/ui.js';
import { esc } from '../../shared/utils.js';
import { api, P } from '../state.js';

let view = null;

export async function render(el) {
  view = el;
  const u = P.me.user;
  el.innerHTML = `
    <section class="page-head compact"><h1>Minha conta</h1></section>
    <div class="stack">
      <section class="card pad">
        <div class="modal-head">${avatar(u, 'lg')}<div><h2>${esc(u.name)}</h2><p class="muted">${esc(u.email)} · ${esc(P.me.roleLabel)}</p></div></div>
        <div class="link-status ${u.calendarLinked ? 'ok' : ''}">${googleLogo}<span>${u.calendarLinked ? '<b>Google Agenda vinculado.</b> Os atendimentos da sua agenda entram automaticamente.' : '<b>Agenda não vinculada.</b> Entre com Google e permita o acesso à agenda para receber os atendimentos.'}</span></div>
      </section>
      <section class="card pad" id="mfa-card">
        <h2>${icon('key')} Verificação em duas etapas</h2>
        <p class="muted">Além do Google, pede um código do aplicativo autenticador (Google Authenticator, Authy, 1Password…) ao entrar no painel.</p>
        <div id="mfa-box">${u.mfa
          ? `<p class="tag-ok">${icon('check')} Ativa</p><form class="inline-form" id="mfa-off"><div class="input">${icon('lock')}<input id="off-code" inputmode="numeric" maxlength="6" placeholder="Código atual" aria-label="Código atual" /></div><button class="btn btn--ghost">Desativar</button></form>`
          : '<button class="btn btn--primary" data-action="mfa-start">Ativar</button>'}</div>
      </section>
      <section class="card pad">
        <div class="card-head flush"><h2>${icon('shield')} Sessões abertas no painel</h2><button class="btn btn--ghost sm" data-action="revoke-others">Encerrar as outras</button></div>
        <ul class="card-list" id="sessions"><li class="sk sk-line"></li></ul>
      </section>
      <button class="btn btn--danger btn--block" data-action="logout">${icon('logout')} Sair do painel</button>
    </div>`;
  el.querySelector('#mfa-off')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.target.querySelector('button'), async () => {
      try { await api('/mfa/disable', { method: 'POST', body: { code: el.querySelector('#off-code').value } }); P.me.user.mfa = false; toast('Verificação em duas etapas desativada.'); render(view); } catch (err) { toast(err.message, 'err'); }
    });
  });
  loadSessions();
}

async function loadSessions() {
  try {
    const { sessions } = await api('/sessions');
    const box = view.querySelector('#sessions');
    box.innerHTML = sessions.map((s) => `<li class="row-item">
      ${icon('grid')}<span class="ri-main"><b>${esc(device(s.userAgent))}${s.current ? ' <span class="tag-ok">esta</span>' : ''}</b>
      <small class="muted">Último uso ${new Date(s.lastSeen).toLocaleString('pt-BR')} · ${esc(s.ip || '')}</small></span>
      ${s.current ? '' : `<button class="btn btn--ghost sm" data-action="revoke" data-id="${esc(s.id)}">Encerrar</button>`}</li>`).join('');
  } catch (err) { toast(err.message, 'err'); }
}

const device = (ua = '') => (/iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Navegador')
  + (/Edg\//.test(ua) ? ' · Edge' : /Chrome\//.test(ua) ? ' · Chrome' : /Firefox\//.test(ua) ? ' · Firefox' : /Safari\//.test(ua) ? ' · Safari' : '');

/** Passo a passo de ativação (usado também na tela obrigatória). */
export async function enroll(btn, box, done) {
  await busy(btn, async () => {
    try {
      const s = await api('/mfa/setup', { method: 'POST' });
      box.innerHTML = `
        <ol class="howto">
          <li>Abra o aplicativo autenticador e adicione uma conta com a chave abaixo (ou toque no link no celular).</li>
          <li>Digite o código de 6 dígitos que aparecer.</li>
        </ol>
        <p class="secret"><code>${esc(s.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
        <p><a class="btn btn--ghost sm" href="${esc(s.uri)}">${icon('external')} Abrir no aplicativo</a></p>
        <form class="inline-form" id="mfa-on"><div class="input code-input">${icon('lock')}<input id="on-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required aria-label="Código" /></div><button class="btn btn--primary">Ativar</button></form>`;
      box.querySelector('#mfa-on').addEventListener('submit', async (e) => {
        e.preventDefault();
        await busy(e.target.querySelector('button'), async () => {
          try { await api('/mfa/enable', { method: 'POST', body: { code: box.querySelector('#on-code').value } }); toast('Verificação em duas etapas ativada.'); done?.(); } catch (err) { toast(err.message, 'err'); }
        });
      });
    } catch (err) { toast(err.message, 'err'); }
  });
}

export const actions = {
  'mfa-start': (el) => enroll(el, view.querySelector('#mfa-box'), () => { P.me.user.mfa = true; render(view); }),
  async revoke(el) {
    await busy(el, async () => { try { await api(`/sessions/${el.dataset.id}`, { method: 'DELETE' }); loadSessions(); } catch (err) { toast(err.message, 'err'); } });
  },
  async 'revoke-others'(el) {
    if (!await confirmSheet({ title: 'Encerrar as outras sessões?', text: 'Todos os outros aparelhos precisarão entrar de novo.', confirm: 'Encerrar' })) return;
    await busy(el, async () => { try { const r = await api('/sessions/revoke-others', { method: 'POST' }); toast(`${r.count} sessão(ões) encerrada(s).`); loadSessions(); } catch (err) { toast(err.message, 'err'); } });
  },
};
