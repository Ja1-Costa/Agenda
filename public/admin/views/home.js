// Início: o dia de hoje, os próximos horários, o faturamento do mês e quem está para voltar.
import { date, esc, money, percent, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, busy, empty, fail, loading, sheet, toast } from '../../shared/ui.js';
import { row, setStatus } from '../appointments.js';
import { api, can, T } from '../session.js';
import { openAppt } from './agenda.js';
import { newBooking } from './booking-form.js';
import { bindClients, clientRow } from './crm.js';

export async function render(el) {
  el.innerHTML = `<div class="page-head"><div><h1>Início</h1><p class="small muted">${date.long(todayKey())}</p></div>${can('clients.edit') ? `<button class="btn primary hide-sm" data-new>${icon('plus')} Agendar</button>` : ''}</div><div id="body" class="has-fab">${loading(4)}</div><button class="fab" data-new aria-label="Novo agendamento">${icon('plus')}</button>`;
  el.onclick = (e) => { if (e.target.closest('[data-new]')) newBooking({ onDone: refresh }); };
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const [d, r] = await Promise.all([api('dashboard'), can('crm.use') ? api('crm/returns?cls=overdue&limit=4') : null]), box = $('#body');
  if (!box) return;
  const f = d.finance, late = r?.items || [];
  box.innerHTML = `<div class="page">${firstSteps()}
    <div class="stats four">
      <a class="stat" href="#/agenda"><span>Hoje</span><b>${d.today.total}</b><span class="muted">${d.today.ahead ? `${d.today.ahead} por atender` : d.today.total ? 'todos atendidos' : 'sem horários'}</span></a>
      ${f ? `<a class="stat" href="#/financeiro"><span>Faturado no mês</span><b>${money(f.realized)}</b><span class="muted">${plural(f.realizedCount, 'atendimento')}</span></a>
      <a class="stat" href="#/financeiro"><span>Previsto no mês</span><b class="soft">${money(f.forecast)}</b><span class="muted">${plural(f.forecastCount, 'horário marcado', 'horários marcados')}</span></a>` : `<div class="stat"><span>Ocupação hoje</span><b>${percent(d.today.occupancy)}</b><span class="muted">do tempo disponível</span></div>`}
      <a class="stat" href="#/crm"><span>Para chamar de volta</span><b>${d.overdueClients}</b><span class="muted">${d.overdueClients === 1 ? 'retorno atrasado' : 'retornos atrasados'}</span></a></div>
    ${d.pending ? `<button class="notice warn" data-pending>${icon('check-circle')}<span class="grow">${plural(d.pending, 'atendimento')} sem baixa. ${d.pending === 1 ? 'Confirme se foi realizado' : 'Confirme quais foram realizados'} para entrar no faturamento.</span>${icon('right')}</button>` : ''}
    ${d.syncProblems ? `<div class="notice">${icon('info')}<span>${plural(d.syncProblems, 'horário')} ainda não ${d.syncProblems === 1 ? 'chegou' : 'chegaram'} ao Google Agenda. A agenda aqui está certa.</span></div>` : ''}
    <div class="two">
      <section><div class="sec-head"><h2>Próximos horários</h2><a class="link" href="#/agenda">Ver agenda</a></div><div class="card">${d.next.length ? `<ul>${d.next.map((b) => `<li>${row(b, { showPro: true, showDay: true })}</li>`).join('')}</ul>` : empty('calendar', 'Nenhum horário marcado.')}</div></section>
      ${r ? `<section><div class="sec-head"><h2>Hora de voltar</h2><a class="link" href="#/crm">Ver CRM</a></div><div class="card">${late.length ? `<ul class="people-list compact">${late.map(clientRow).join('')}</ul>` : empty('check-circle', 'Ninguém com retorno atrasado.')}</div></section>` : ''}
    </div></div>`;
  box.onclick = (e) => { const a = e.target.closest('[data-appt]'); if (a) openAppt(d.next.find((b) => b.id === a.dataset.appt), refresh); if (e.target.closest('[data-pending]')) pending(refresh); };
  bindClients(box, refresh);
}

/** Estabelecimento novo: o que falta para o cliente conseguir agendar. Some quando estiver pronto. */
function firstSteps() {
  const { services, pros, settings: s } = T.cat, ready = [services.some((x) => x.active), pros.some((p) => p.active && p.services.length)];
  if (!can('catalog.manage') || ready.every(Boolean)) return '';
  const step = (done, href, title, text) => `<li><a class="row" href="${href}">${icon(done ? 'check-circle' : 'right')}<span class="grow"><span class="title">${title}</span><span class="small soft">${done ? 'Pronto' : text}</span></span></a></li>`;
  return `<section><h2>Primeiros passos</h2><ul class="card">${step(ready[0], '#/servicos', 'Cadastrar os serviços', 'Nome, preço e duração')}${step(ready[1], '#/colaboradores', 'Cadastrar quem atende', 'Horários e serviços de cada um')}${step(Boolean(s.whatsapp || s.address), '#/identidade', 'Definir a identidade', 'Logotipo, cor e contato')}</ul></section>`;
}

/** Baixa dos atendimentos cujo horário já passou. */
export async function pending(onChange) {
  let items;
  try { items = (await api('bookings/pending')).items; } catch (err) { fail(err); return; }
  if (!items.length) { toast('Tudo em dia.'); onChange(); return; }
  const s = sheet({
    title: 'Dar baixa nos atendimentos', sub: 'Confirme quem foi atendido. Só o que está realizado entra no faturamento.', size: 'wide',
    body: `<div class="card"><ul>${items.map((b) => `<li class="row" data-row="${esc(b.id)}" style="flex-wrap:wrap"><span class="grow" style="min-width:180px"><span class="title">${esc(b.clientName)}</span><span class="small soft">${new Date(b.start).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} · ${esc(b.serviceName)} · ${money(b.price)}</span></span><span class="cluster"><button class="btn" data-st="no_show">Faltou</button><button class="btn primary" data-st="completed">Realizado</button></span></li>`).join('')}</ul></div>`,
    foot: `<button class="btn" data-close>Fechar</button>${items.length > 1 && can('agenda.all') ? `<button class="btn primary" id="all">Todos realizados (${items.length})</button>` : ''}`, onClose: onChange,
  });
  s.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-st]');
    if (b) busy(b, async () => { const li = b.closest('[data-row]'); try { await setStatus({ id: li.dataset.row }, b.dataset.st); li.remove(); if (!s.el.querySelector('[data-row]')) { s.close(true); toast('Tudo em dia.'); onChange(); } } catch (err) { fail(err); } });
  });
  $('#all', s.el)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { const r = await api('bookings/close-all', { method: 'POST' }); s.close(true); toast(`${plural(r.count, 'atendimento realizado', 'atendimentos realizados')}.`); onChange(); } catch (err) { fail(err); } }));
}
