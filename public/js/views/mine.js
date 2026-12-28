// "Meus horários": agendamentos do cliente logado.
import { api } from '../api.js';
import { googleLogo, icon } from '../icons.js';
import { avatar, proById, state, toast } from '../ui.js';
import { esc, longDate, money, timeOf, zdate } from '../utils.js';

let list = null;
let view = null;

export async function render(el) {
  view = el;
  el.innerHTML = shell(list ? body() : '<div class="card"><div class="up-sk"><span class="sk sk-circle"></span><span class="sk sk-line"></span></div></div>');
  try {
    list = (await api('/api/bookings/mine')).bookings;
    if (state.route === 'meus') el.innerHTML = shell(body());
  } catch (err) { toast(err.message, 'err'); }
}

export const refresh = () => { if (state.route === 'meus' && view) render(view); };

const shell = (inner) => `
  <section class="page-head">
    <span class="eyebrow">${icon('calendar')} Meus horários</span>
    <h1>Seus agendamentos</h1>
    <p class="muted">${state.me.calendarLinked ? `${googleLogo} Sincronizado com o Google Agenda de ${esc(state.me.email)}.` : `Conta: ${esc(state.me.email)}`}</p>
  </section>
  <div class="mine">${inner}</div>`;

function body() {
  const now = Date.now();
  const future = list.filter((b) => b.status === 'confirmed' && b.end > now).sort((a, b) => a.start - b.start);
  const past = list.filter((b) => b.status !== 'confirmed' || b.end <= now);
  if (!list.length) return `<div class="card empty big">${icon('calendar')}<p>Você ainda não tem agendamentos.</p><a class="btn btn--primary" href="#agendar">Agendar agora</a></div>`;
  const item = (b, canCancel) => {
    const pro = proById(b.proId);
    return `<li class="card mine-item ${b.status}">
      <div class="mi-date"><b>${zdate(b.start).getDate()}</b><span>${zdate(b.start).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</span></div>
      <div class="mi-main">
        <b>${esc(b.serviceName)}</b>
        <span class="muted">${longDate(zdate(b.start))} · ${timeOf(zdate(b.start))} – ${timeOf(zdate(b.end))}</span>
        <span class="mi-pro">${pro ? `${avatar(pro, 'xs')} ${esc(pro.name)}` : ''} ${b.synced?.client ? `<span class="tag-ok">${googleLogo} no seu Google Agenda</span>` : ''}</span>
      </div>
      <div class="mi-side">
        <span class="price">${money(b.price)}</span>
        ${b.status === 'cancelled' ? '<span class="tag-muted">Cancelado</span>' : ''}
        ${canCancel ? `<button class="btn btn--danger sm" data-action="cancel-mine" data-id="${esc(b.id)}">${icon('trash')} Cancelar</button>` : ''}
      </div>
    </li>`;
  };
  return `
    <h2 class="sec-title">Próximos</h2>
    ${future.length ? `<ul class="mine-list">${future.map((b) => item(b, true)).join('')}</ul>` : '<p class="muted">Nenhum horário futuro.</p>'}
    ${past.length ? `<h2 class="sec-title">Histórico</h2><ul class="mine-list past">${past.slice(0, 20).map((b) => item(b, false)).join('')}</ul>` : ''}`;
}

export const actions = {
  async 'cancel-mine'(el) {
    if (el.dataset.confirm !== '1') {
      el.dataset.confirm = '1';
      el.innerHTML = `${icon('trash')} Confirmar cancelamento`;
      return;
    }
    el.disabled = true;
    try {
      await api(`/api/bookings/${el.dataset.id}`, { method: 'DELETE' });
      toast('Agendamento cancelado e horário liberado.');
      refresh();
    } catch (err) { toast(err.message, 'err'); el.disabled = false; }
  },
};
