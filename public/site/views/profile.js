// Perfil: conta, preferência de contato e Google Agenda (opcional).
import { api, esc } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { calendarCard, bindCalendar } from '../../shared/calendar-card.js';
import { $, appearance, avatar, busy, empty, fail, toast } from '../../shared/ui.js';
import { hooks, S } from '../state.js';

export function render(el) {
  if (!S.me) { el.innerHTML = `<div class="narrow"><h1>Perfil</h1><div class="card" style="margin-top:16px">${empty('user', 'Entre para ver seus dados e preferências.', '<button class="btn primary" data-login>Entrar</button>')}</div><div style="margin-top:16px">${appearance()}</div></div>`; return; }
  const me = S.me;
  el.innerHTML = `<div class="narrow stack" style="gap:var(--s4)"><h1>Perfil</h1>
    <div class="card pad" style="display:flex;gap:16px;align-items:center">${avatar(me, 'lg')}<div class="grow"><p class="strong">${esc(me.name)}</p><p class="small muted">${me.demo ? 'Conta de demonstração' : esc(me.email)}</p>${me.phone ? `<p class="small muted">${esc(me.phone)}</p>` : ''}</div></div>
    <div class="card pad"><label class="switch"><span class="grow"><span class="strong">Avisos pelo WhatsApp</span><br /><span class="small muted">A equipe pode chamar você quando for hora de voltar ou quando abrir um horário.</span></span><input type="checkbox" role="switch" id="consent" ${me.consent === 'granted' ? 'checked' : ''} /></label></div>
    ${calendarCard(me.calendar, 'Seus horários marcados aqui aparecem sozinhos no seu Google Agenda.')}
    ${appearance()}
    <button class="btn" id="out">${icon('logout')} Sair</button></div>`;
  $('#consent', el).onchange = async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    try { S.me.consent = (await api('/api/me/consent', { method: 'PUT', body: { consent: on ? 'granted' : 'denied' } })).consent; toast(on ? 'Avisos ativados.' : 'Você não receberá mais avisos.'); } catch (err) { e.target.checked = !on; fail(err); }
    e.target.disabled = false;
  };
  bindCalendar(el, '/api/me/calendar', () => { S.me.calendar = { ...S.me.calendar, status: 'none', error: null }; render(el); });
  $('#out', el).onclick = (e) => busy(e.currentTarget, () => hooks.logout().catch(fail));
}
