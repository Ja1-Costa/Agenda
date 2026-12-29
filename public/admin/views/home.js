// Início: o dia de hoje, os próximos horários, o realizado do mês e quem está para voltar.
import { date, debounce, esc, money, percent, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, busy, empty, fail, loading, sheet, toast } from '../../shared/ui.js';
import { row, setStatus } from '../appointments.js';
import { api, can, T } from '../session.js';
import { openAppt } from './agenda.js';
import { newBooking } from './booking-form.js';
import { bindClients, clientRow } from './crm.js';

export async function render(el) {
  el.innerHTML = `<div class="page-head"><div><h1>Início</h1><p class="small muted">${date.long(todayKey())}</p></div>${can('clients.edit') ? `<button class="btn primary hide-sm" data-new>${icon('plus')} Agendar</button>` : ''}</div>${can('clients.view') ? `<div class="stack tight" style="margin-bottom:var(--s4)"><div class="search">${icon('search')}<input class="input" type="search" id="find" placeholder="Buscar cliente" aria-label="Buscar cliente por nome ou WhatsApp" autocomplete="off" /></div><div id="found"></div></div>` : ''}<div id="body" class="has-fab">${loading(4)}</div><button class="fab" data-new aria-label="Novo agendamento">${icon('plus')}</button>`;
  el.onclick = (e) => { if (e.target.closest('[data-new]')) newBooking({ onDone: refresh }); };
  quickSearch(el);
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const [d, r] = await Promise.all([api('dashboard'), can('crm.use') ? api('crm/returns?cls=overdue&limit=4') : null]), box = $('#body');
  if (!box) return;
  const f = d.finance, late = r?.items || [], t = d.today;
  const today = [t.ahead && `${t.ahead} por atender`, t.open && `${t.open} sem baixa`, t.noShow && plural(t.noShow, 'falta')].filter(Boolean).join(' · ') || (t.total ? 'todos atendidos' : 'sem horários');
  box.innerHTML = `<div class="page">${firstSteps(d.setup)}
    <div class="stats four">
      <a class="stat" href="#/agenda"><span>Hoje</span><b>${t.total}</b><span class="muted">${today}</span></a>
      ${f ? `<a class="stat" href="#/financeiro"><span>Realizado no mês</span><b>${money(f.realized)}</b><span class="muted">${plural(f.realizedCount, 'atendimento')}</span></a>
      <a class="stat" href="#/financeiro"><span>Previsto no mês</span><b class="soft">${money(f.forecast)}</b><span class="muted">${plural(f.forecastCount, 'horário marcado', 'horários marcados')}</span></a>` : `<div class="stat"><span>Ocupação hoje</span><b>${percent(d.today.occupancy)}</b><span class="muted">do tempo disponível</span></div>`}
      <a class="stat" href="#/crm"><span>Para chamar de volta</span><b>${d.overdueClients}</b><span class="muted">${d.overdueClients === 1 ? 'retorno atrasado' : 'retornos atrasados'}</span></a></div>
    ${d.pending ? `<button class="notice warn" data-pending>${icon('check-circle')}<span class="grow">${plural(d.pending, 'atendimento')} sem baixa. ${d.pending === 1 ? 'Confirme se foi realizado' : 'Confirme quais foram realizados'} para entrar no realizado.</span>${icon('right')}</button>` : ''}
    ${d.syncProblems ? `<div class="notice">${icon('info')}<span>${plural(d.syncProblems, 'horário')} ainda não ${d.syncProblems === 1 ? 'chegou' : 'chegaram'} ao Google Agenda. A agenda aqui está certa.</span></div>` : ''}
    ${d.calendarBroken?.length ? `<div class="notice warn">${icon('info')}<span>O Google Agenda de ${esc(d.calendarBroken.join(', '))} desconectou: os compromissos pessoais deixaram de bloquear horários. A própria pessoa reconecta em Minha conta.</span></div>` : ''}
    <div class="two">
      <section><div class="sec-head"><h2>Próximos horários</h2><a class="link" href="#/agenda">Ver agenda</a></div><div class="card">${d.next.length ? `<ul>${d.next.map((b) => `<li>${row(b, { showPro: true, showDay: true })}</li>`).join('')}</ul>` : empty('calendar', 'Nenhum horário marcado.')}</div></section>
      ${r ? `<section><div class="sec-head"><h2>Hora de voltar</h2><a class="link" href="#/crm">Ver CRM</a></div><div class="card">${late.length ? `<ul class="people-list compact">${late.map(clientRow).join('')}</ul>` : empty('check-circle', 'Ninguém com retorno atrasado.')}</div></section>` : ''}
    </div></div>`;
  box.onclick = (e) => { const a = e.target.closest('[data-appt]'); if (a) openAppt(d.next.find((b) => b.id === a.dataset.appt), refresh); if (e.target.closest('[data-pending]')) pending(refresh); };
  bindClients(box, refresh);
}

/** Configuração inicial. O servidor confere pelas mesmas regras do aplicativo do cliente; some quando não falta nada. */
const STEPS = {
  identity: ['Definir a identidade', 'Nome, logotipo, capa e cor'], contact: ['Informar o contato', 'WhatsApp, telefone ou endereço'], hours: ['Horários de funcionamento', 'Dias e horários abertos ao público'],
  services: ['Cadastrar os serviços', 'Categoria, preço e duração'], pros: ['Cadastrar quem atende', 'Foto, expediente, serviços e comissão'], products: ['Cadastrar produtos', 'Opcional'],
};
function firstSteps(setup) {
  if (!setup || (setup.ready && setup.steps.every((x) => x.done || x.optional))) return '';
  const done = setup.steps.filter((x) => x.done).length;
  return `<section class="check-list"><div class="sec-head"><h2>Configuração inicial</h2><span class="small muted">${done} de ${setup.steps.length}</span></div>
    <div class="notice ${setup.ready ? 'plain' : 'warn'}">${icon(setup.ready ? 'check-circle' : 'info')}<span class="grow">${setup.ready ? `Os clientes já conseguem agendar. <a href="${esc(T.cat.siteUrl)}/" target="_blank" rel="noopener">Abrir a página</a>` : `Ainda não dá para agendar. ${esc(setup.why)}`}</span></div>
    <ul class="card" style="margin-top:12px">${setup.steps.map((x) => `<li class="${x.done ? 'done' : ''}"><a class="row" href="#/${x.href}">${icon(x.done ? 'check-circle' : 'circle')}<span class="grow"><span class="title">${STEPS[x.key][0]}</span><span class="small muted">${x.done ? 'Feito' : STEPS[x.key][1]}</span></span>${icon('right')}</a></li>`).join('')}</ul></section>`;
}

/** Busca rápida: do nome ou telefone direto para a ficha. */
function quickSearch(el) {
  const q = $('#find', el), out = $('#found', el);
  if (!q) return;
  let seq = 0;
  q.addEventListener('input', debounce(async () => {
    const text = q.value.trim(), mine = ++seq;
    if (text.length < 2) { out.innerHTML = ''; return; }
    let list;
    try { list = (await api(`clients?${new URLSearchParams({ q: text, limit: 5 })}`)).clients; } catch (err) { fail(err); return; }
    if (mine === seq) out.innerHTML = `<div class="card">${list.length ? list.map((c) => `<a class="row" href="#/clientes/${esc(c.id)}">${avatar(c, 'sm')}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${esc(c.phone || 'Sem WhatsApp')}</span></span>${icon('right')}</a>`).join('') : '<p class="row small muted">Nenhum cliente encontrado.</p>'}</div>`;
  }, 250));
}

/** Baixa dos atendimentos cujo horário já passou. */
export async function pending(onChange) {
  let items;
  try { items = (await api('bookings/pending')).items; } catch (err) { fail(err); return; }
  if (!items.length) { toast('Tudo em dia.'); onChange(); return; }
  const s = sheet({
    title: 'Dar baixa nos atendimentos', sub: 'Confirme quem foi atendido. Só o que foi realizado entra no financeiro e nas comissões.', size: 'wide',
    body: `<div class="card"><ul>${items.map((b) => `<li class="row" data-row="${esc(b.id)}" style="flex-wrap:wrap"><span class="grow" style="min-width:180px"><span class="title">${esc(b.clientName)}</span><span class="small soft">${new Date(b.start).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} · ${esc(b.serviceName)} · ${money(b.price)}</span></span><span class="cluster"><button class="btn" data-st="no_show">Faltou</button><button class="btn primary" data-st="completed">Realizado</button></span></li>`).join('')}</ul></div>`,
    foot: `<button class="btn" data-close>Fechar</button>${items.length > 1 && can('agenda.all') ? `<button class="btn primary" id="all">Todos realizados (${items.length})</button>` : ''}`, onClose: onChange,
  });
  s.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-st]');
    if (b) busy(b, async () => { const li = b.closest('[data-row]'); try { await setStatus({ id: li.dataset.row }, b.dataset.st); li.remove(); if (!s.el.querySelector('[data-row]')) { s.close(true); toast('Tudo em dia.'); onChange(); } } catch (err) { fail(err); } });
  });
  $('#all', s.el)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { const r = await api('bookings/close-all', { method: 'POST' }); s.close(true); toast(`${plural(r.count, 'atendimento realizado', 'atendimentos realizados')}.`); onChange(); } catch (err) { fail(err); } }));
}
