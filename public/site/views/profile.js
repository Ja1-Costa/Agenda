// Perfil do consumidor: conta, preferência de contato e instalação opcional do app.
import { api } from '../../shared/api.js';
import { googleLogo, icon } from '../../shared/icons.js';
import { avatar, setupInstall, toast } from '../../shared/ui.js';
import { esc } from '../../shared/utils.js';
import { state } from '../state.js';

export function render(el) {
  const me = state.me;
  if (!me) {
    el.innerHTML = `
      <section class="page-head compact"><h1>Perfil</h1></section>
      <div class="card empty big">${icon('user')}
        <p>Entre para ver seus horários, remarcar e receber confirmações.</p>
        <button class="btn btn--primary" data-action="login">${icon('login')} Entrar</button>
        <p class="muted small">Você pode ver preços e horários livres sem entrar.</p>
      </div>
      <p class="center"><button class="btn btn--ghost sm" id="install-btn" hidden>${icon('download')} Instalar app</button></p>`;
    setupInstall(el.querySelector('#install-btn'));
    return;
  }
  el.innerHTML = `
    <section class="page-head compact"><h1>Perfil</h1></section>
    <div class="card profile-card">
      <div class="modal-head">${avatar(me, 'lg')}<div><h2>${esc(me.name)}</h2><p class="muted">${esc(me.email.endsWith('.demo') ? 'Conta de demonstração' : me.email)}</p></div></div>
      <div class="link-status ${me.calendarLinked ? 'ok' : ''}">${googleLogo}
        <span>${me.calendarLinked ? '<b>Google Agenda vinculado.</b> Seus horários entram e saem da sua agenda.' : state.catalog.auth.google ? '<b>Agenda não vinculada.</b> Entre de novo com o Google e permita o acesso à agenda.' : '<b>Modo demonstração.</b> Nada é enviado ao Google.'}</span>
      </div>
      <label class="switch-row big">
        <span><b>Lembretes e avisos pelo WhatsApp</b><small class="muted">Confirmação de horário e aviso quando abrir uma vaga. Nada de mensagens automáticas: quem fala com você é a equipe.</small></span>
        <span class="switch"><input type="checkbox" id="consent" ${me.consent === 'granted' ? 'checked' : ''} aria-label="Aceito contato pelo WhatsApp" /><span></span></span>
      </label>
      <div class="modal-actions">
        <button class="btn btn--ghost" id="install-btn" hidden>${icon('download')} Instalar app</button>
        <button class="btn btn--danger" data-action="logout">${icon('logout')} Sair</button>
      </div>
    </div>`;
  setupInstall(el.querySelector('#install-btn'));
  el.querySelector('#consent').addEventListener('change', async (e) => {
    const consent = e.target.checked ? 'granted' : 'denied';
    e.target.disabled = true;
    try {
      await api('/api/me/consent', { method: 'PUT', body: { consent } });
      state.me.consent = consent;
      toast(consent === 'granted' ? 'Combinado! Vamos te avisar pelo WhatsApp.' : 'Pronto, não enviaremos mensagens.');
    } catch (err) { toast(err.message, 'err'); e.target.checked = !e.target.checked; }
    e.target.disabled = false;
  });
}
