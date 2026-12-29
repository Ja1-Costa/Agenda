// "Meus horários": próximos e histórico; cancelar e remarcar com uma mão.
import { api } from '../../shared/api.js';
import { googleLogo, icon } from '../../shared/icons.js';
import { avatar, busy, confirmSheet, skeletonCards, toast } from '../../shared/ui.js';
import { esc, longDate, money, timeOf, zdate } from '../../shared/utils.js';
import { proById, state } from '../state.js';
import { startReschedule } from './booking.js';

let list = null;
let view = null;

export async function render(el) {
  view = el;
  el.innerHTML = shell(list ? body() : skeletonCards(3));
  try {
    list = (await api('/api/bookings/mine')).bookings;
    if (state.route === 'meus') el.innerHTML = shell(body());
  } catch (err) { toast(err.message, 'err'); }
}

export const refresh = () => { if (state.route === 'meus' && view) render(view); };

const shell = (inner) => `
  <section class="page-head compact">
    <h1>Meus horários</h1>
    ${state.me.calendarLinked ? `<p class="muted">${googleLogo} Sincronizado com o seu Google Agenda.</p>` : ''}
  </section>
  <div class="mine">${inner}</div>`;

function body() {
  const now = Date.now();
  const future = list.filter((b) => b.status === 'confirmed' && b.end > now).sort((a, b) => a.start - b.start);
  const past = list.filter((b) => b.status !== 'confirmed' || b.end <= now);
  if (!list.length) return `<div class="card empty big">${icon('calendar')}<p>Você ainda não tem agendamentos.</p><a class="btn btn--primary" href="#agendar">Agendar agora</a></div>`;
  const hours = state.catalog.cancelNoticeHours;
  const item = (b, active) => {
    const pro = proById(b.proId);
    const s = zdate(b.start);
    const status = { cancelled: 'Cancelado', no_show: 'Falta', completed: 'Realizado' }[b.status];
    return `<li class="card mine-item ${b.status}">
      <div class="mi-date"><b>${s.getDate()}</b><span>${s.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</span></div>
      <div class="mi-main">
        <b>${esc(b.serviceName)}</b>
        <span class="muted">${longDate(s)} · ${timeOf(s)}</span>
        <span class="mi-pro">${pro ? `${avatar(pro, 'xs')} ${esc(pro.name)}` : ''} ${b.synced?.client ? `<span class="tag-ok">${googleLogo} na sua agenda</span>` : ''}</span>
      </div>
      <div class="mi-side">
        <span class="price">${money(b.price)}</span>
        ${status ? `<span class="tag-muted">${status}</span>` : ''}
      </div>
      ${active ? `<div class="mi-actions">
        ${b.canChange ? `<button class="btn btn--ghost" data-action="reschedule-mine" data-id="${esc(b.id)}">${icon('move')} Remarcar</button>
          <button class="btn btn--danger" data-action="cancel-mine" data-id="${esc(b.id)}">${icon('trash')} Cancelar</button>`
          : `<p class="muted small">Alterações pelo site só até ${hours}h antes. Fale com o estabelecimento.</p>`}
      </div>` : ''}
    </li>`;
  };
  return `
    <h2 class="sec-title">Próximos</h2>
    ${future.length ? `<ul class="mine-list">${future.map((b) => item(b, true)).join('')}</ul>` : '<p class="muted">Nenhum horário futuro. <a href="#agendar">Agendar</a></p>'}
    ${past.length ? `<details class="history"><summary class="sec-title">Histórico (${past.length})</summary><ul class="mine-list past">${past.slice(0, 30).map((b) => item(b, false)).join('')}</ul></details>` : ''}`;
}

export const actions = {
  async 'cancel-mine'(el) {
    const b = list.find((x) => x.id === el.dataset.id);
    const ok = await confirmSheet({ title: 'Cancelar este horário?', text: `${b.serviceName}, ${longDate(zdate(b.start))} às ${timeOf(zdate(b.start))}. O horário fica livre para outra pessoa.`, confirm: 'Cancelar horário', danger: true });
    if (!ok) return;
    await busy(el, async () => {
      try {
        await api(`/api/bookings/${b.id}`, { method: 'DELETE' });
        toast('Agendamento cancelado.');
        refresh();
      } catch (err) { toast(err.message, 'err'); }
    });
  },
  'reschedule-mine'(el) {
    const b = list.find((x) => x.id === el.dataset.id);
    if (b) startReschedule(b);
  },
};
