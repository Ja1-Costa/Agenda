// Dashboard: o que precisa de atenção agora e como está o mês. Realizado e previsto nunca se somam.
import { date, esc, money, percent, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, busy, empty, fail, loading, sheet, toast } from '../../shared/ui.js';
import { row, setStatus } from '../../shared/staff/appointments.js';
import { api, can, T } from '../../shared/staff/session.js';
import { openAppt } from './agenda.js';
import { newBooking } from './booking-form.js';

export async function render(el) {
  el.innerHTML = `<div class="page-head"><div><h1>Dashboard</h1><p class="small muted">${date.long(todayKey())}</p></div><button class="btn primary hide-sm" data-new>${icon('plus')} Novo agendamento</button></div><div id="body" class="has-fab">${loading(4)}</div><button class="fab" data-new aria-label="Novo agendamento">${icon('plus')}</button>`;
  el.onclick = (e) => { if (e.target.closest('[data-new]')) newBooking({ onDone: refresh }); };
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const d = await api('dashboard'), box = $('#body');
  if (!box) return;
  const f = d.finance, alerts = [];
  if (d.pending) alerts.push(`<button class="row" data-pending>${icon('check-circle')}<span class="grow"><span class="title">${plural(d.pending, 'atendimento')} sem baixa</span><span class="small soft">Marque como realizado para entrar no faturamento</span></span>${icon('right')}</button>`);
  if (d.overdueClients) alerts.push(`<a class="row" href="#/crm">${icon('whatsapp')}<span class="grow"><span class="title">${plural(d.overdueClients, 'cliente')} com retorno atrasado</span><span class="small soft">Convide para voltar pelo WhatsApp</span></span>${icon('right')}</a>`);
  if (d.syncProblems) alerts.push(`<div class="row">${icon('info')}<span class="grow"><span class="title">${plural(d.syncProblems, 'horário')} fora do Google Agenda</span><span class="small soft">A agenda aqui está certa. O colaborador precisa reconectar o Google no perfil dele.</span></span></div>`);
  box.innerHTML = `<div class="page">${firstSteps()}
    <div class="stats"><a class="stat" href="#/agenda"><span>Atendimentos hoje</span><b>${d.today.total}</b><span class="muted">${d.today.done} realizados, ${d.today.ahead} pela frente</span></a>
      <div class="stat"><span>Ocupação hoje</span><b>${percent(d.today.occupancy)}</b><span class="muted">${f ? `${percent(f.occupancy)} no mês` : 'do tempo disponível'}</span></div>
      <a class="stat" href="#/clientes"><span>Taxa de retorno</span><b>${percent(d.returnRate)}</b><span class="muted">dos ${d.returnBase} atendidos em 90 dias já eram clientes</span></a>
      ${f ? `<a class="stat" href="#/financeiro"><span>Ticket médio</span><b>${money(f.ticket)}</b><span class="muted">por atendimento realizado no mês</span></a>` : ''}</div>
    ${alerts.length ? `<div class="card">${alerts.join('')}</div>` : ''}
    <div class="${f ? 'two' : ''}">
      <section class="card"><div class="head"><h2>Próximos atendimentos</h2><a class="link" href="#/agenda">Ver agenda</a></div>${d.next.length ? `<ul>${d.next.map((b) => `<li>${row(b, { showPro: true, showDay: true })}</li>`).join('')}</ul>` : empty('calendar', 'Nenhum atendimento marcado pela frente.')}</section>
      ${f ? `<section class="stack"><h2>${date.month(f.month)}</h2>
        <a class="card amount" href="#/financeiro" style="text-decoration:none;color:inherit"><span class="soft small">Faturamento realizado</span><b>${money(f.realized)}</b><span class="small muted">${plural(f.realizedCount, 'atendimento')} · ${f.previous ? `${money(f.previous)} no mesmo período do mês passado` : 'sem comparação com o mês passado'}</span></a>
        <div class="card amount dashed"><span class="soft small">Previsto pelos agendamentos</span><b class="soft">${money(f.forecast)}</b><span class="small muted">${plural(f.forecastCount, 'horário marcado', 'horários marcados')} até o fim do mês</span></div>
        <div class="card pad"><dl class="kv"><div><dt>Comissões realizadas</dt><dd class="num">${money(f.commissions)}</dd></div><div><dt>Comissões previstas</dt><dd class="num muted">${money(f.commissionsForecast)}</dd></div></dl></div></section>` : ''}
    </div></div>`;
  box.onclick = (e) => { const a = e.target.closest('[data-appt]'); if (a) openAppt(d.next.find((b) => b.id === a.dataset.appt), refresh); if (e.target.closest('[data-pending]')) pending(refresh); };
}

/** Estabelecimento novo: o que falta para o cliente conseguir agendar. Some quando estiver pronto. */
function firstSteps() {
  const { services, pros, settings: s } = T.cat, ready = [services.some((x) => x.active), pros.some((p) => p.active && p.services.length)];
  if (!can('catalog.manage') || ready.every(Boolean)) return '';
  const step = (done, href, title, text) => `<li><a class="row" href="${href}">${icon(done ? 'check-circle' : 'right')}<span class="grow"><span class="title">${title}</span><span class="small soft">${done ? 'Pronto' : text}</span></span></a></li>`;
  return `<section class="card"><div class="head"><h2>Primeiros passos</h2></div><ul>${step(ready[0], '#/servicos', 'Cadastrar os serviços', 'Nome, preço e duração')}${step(ready[1], '#/colaboradores', 'Cadastrar quem atende', 'Horários e serviços que cada um realiza')}${step(Boolean(s.whatsapp || s.address), '#/configuracoes', 'Completar a página do cliente', 'Marca, contato e endereço')}</ul></section>`;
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
