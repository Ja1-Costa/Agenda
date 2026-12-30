// Início: o dia de hoje, os próximos horários, o realizado do mês e quem está para voltar.
import { date, dayOf, debounce, esc, money, percent, plural, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, busy, empty, fail, loading, sheet, toast } from '../../shared/ui.js';
import { row, setStatus } from '../appointments.js';
import { api, can, proOf, T } from '../session.js';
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
  const [d, r, a] = await Promise.all([api('dashboard'), can('crm.use') ? api('crm/returns?cls=overdue&limit=4') : null, can('agenda.all') ? api('alerts') : { items: [] }]), box = $('#body');
  if (!box) return;
  const f = d.finance, late = r?.items || [], t = d.today;
  const today = [t.ahead && `${t.ahead} por atender`, t.open && `${t.open} sem baixa`, t.noShow && plural(t.noShow, 'falta')].filter(Boolean).join(' · ') || (t.total ? 'todos atendidos' : 'sem horários');
  box.innerHTML = `<div class="page">${d.restored ? restoredNotice(d.restored) : ''}${d.backup ? backupNotice(d.backup) : ''}${attention(a.items)}${firstSteps(d.setup)}
    <div class="stats four">
      <a class="stat" href="#/agenda"><span>Hoje</span><b>${t.total}</b><span class="muted">${today}</span></a>
      ${f ? `<a class="stat" href="#/financeiro"><span>Realizado no mês</span><b>${money(f.realized)}</b><span class="muted">${plural(f.realizedCount, 'atendimento')}</span></a>
      <a class="stat" href="#/financeiro"><span>Previsto no mês</span><b class="soft">${money(f.forecast)}</b><span class="muted">${plural(f.forecastCount, 'horário marcado', 'horários marcados')}</span></a>` : `<div class="stat"><span>Ocupação hoje</span><b>${percent(d.today.occupancy)}</b><span class="muted">do tempo disponível</span></div>`}
      <a class="stat" href="#/crm"><span>Para chamar de volta</span><b>${d.overdueClients}</b><span class="muted">${d.overdueClients === 1 ? 'retorno atrasado' : 'retornos atrasados'}</span></a></div>
    ${d.pending ? `<button class="notice warn" data-pending>${icon('check-circle')}<span class="grow">${plural(d.pending, 'atendimento')} sem baixa. ${d.pending === 1 ? 'Confirme se foi realizado' : 'Confirme quais foram realizados'} para entrar no realizado.</span>${icon('right')}</button>` : ''}
    ${d.calendarBroken?.length ? `<div class="notice warn">${icon('info')}<span>O Google Agenda de ${esc(d.calendarBroken.join(', '))} desconectou: os compromissos pessoais deixaram de bloquear horários. A própria pessoa reconecta em Minha conta.</span></div>` : ''}
    <div class="two">
      <section><div class="sec-head"><h2>Próximos horários</h2><a class="link" href="#/agenda">Ver agenda</a></div><div class="card">${d.next.length ? `<ul>${d.next.map((b) => `<li>${row(b, { showPro: true, showDay: true })}</li>`).join('')}</ul>` : empty('calendar', 'Nenhum horário marcado.')}</div></section>
      ${r ? `<section><div class="sec-head"><h2>Hora de voltar</h2><a class="link" href="#/crm">Ver CRM</a></div><div class="card">${late.length ? `<ul class="people-list compact">${late.map(clientRow).join('')}</ul>` : empty('check-circle', 'Ninguém com retorno atrasado.')}</div></section>` : ''}
    </div></div>`;
  box.onclick = (e) => { const a = e.target.closest('[data-appt]'); if (a) openAppt(d.next.find((b) => b.id === a.dataset.appt), refresh); if (e.target.closest('[data-pending]')) pending(refresh); };
  if (r) bindClients(box.firstElementChild, refresh, late);
  bindAttention(box.firstElementChild, a.items);
}

/** Alertas da agenda. Ficam até se resolverem ou alguém dar ciência; nada é cancelado ou remarcado sozinho. */
let showAll = false;
const span = (x) => { const at = (ms) => `${date.short(dayOf(ms))} às ${timeOf(ms)}`; return dayOf(x.start) === dayOf(x.end) && dayOf(x.start) === dayOf(x.booking.start) ? `${timeOf(x.start)} a ${timeOf(x.end)}` : `${at(x.start)} a ${at(x.end)}`; };
const restoredNotice = (x) => `<div class="notice plain">${icon('info')}<div class="grow stack tight"><p class="strong">Backup de ${date.full(dayOf(x.backupAt))}, ${timeOf(x.backupAt)}, restaurado</p><p class="small">${esc(x.text)}${x.carried ? '' : ' Confira também as Permissões e as recusas de contato registradas depois dessa data.'}</p><div class="cluster"><a class="btn" href="#/agenda">Conferir agenda</a><button class="btn" data-restored>Já conferi</button></div></div></div>`;
export const backupNotice = (b) => `<div class="notice warn" data-backup>${icon('info')}<div class="grow stack tight"><p class="small">${b.failed ? esc(b.message) : b.lastValidAt ? 'Faz mais de dois dias que não há um novo backup. Recomendamos gerar um agora.' : 'Ainda não há backup dos seus dados. Recomendamos gerar um agora.'}</p>${b.lastValidAt ? `<p class="small">Último backup válido: ${date.full(dayOf(b.lastValidAt))}, ${timeOf(b.lastValidAt)}.</p>` : ''}<div><button class="btn" data-new-backup>Gerar novo backup</button></div></div></div>`;
/** Liga o botão "Gerar novo backup" onde ele aparecer. */
export function bindBackup(box, done) {
  $('[data-new-backup]', box)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { await api('backup', { method: 'POST' }); toast('Backup concluído e conferido.'); } catch (err) { fail(err); } await done(); }));
}

const EVENT = { changed: 'No Google Agenda, está em', missing: '', unmatched: 'Horário', unchecked: '' };
function attention(items) {
  if (!items.length) return '';
  const shown = showAll ? items : items.slice(0, 3);
  const item = (x, i) => {
    const b = x.booking, pro = proOf(b?.proId || x.proId)?.name, bad = ['conflict', 'changed', 'unmatched'].includes(x.variant);
    const what = b ? `<span class="strong">${esc(b.clientName)}</span>, ${date.near(dayOf(b.start)).toLowerCase()} às ${timeOf(b.start)}, ${esc(b.serviceName)}${pro ? ` com ${esc(pro)}` : ''}` : `<span class="strong">${esc(x.summary || pro || '')}</span>${x.summary && pro ? `, ${esc(pro)}` : ''}`;
    const extra = x.kind === 'conflict' ? `. O outro compromisso vai de ${span(x)}` : EVENT[x.variant] && x.start ? `. ${EVENT[x.variant]}: ${date.near(dayOf(x.start)).toLowerCase()}, ${timeOf(x.start)} a ${timeOf(x.end)}` : '';
    const see = b ? '<button class="btn" data-see>Ver atendimento</button>' : '';
    const acts = x.kind === 'conflict' ? '<button class="btn" data-ack>Manter assim</button>'
      : x.kind === 'restore' ? `${x.variant === 'unchecked' ? '<button class="btn" data-item="retry">Conferir de novo</button>' : b ? '<button class="btn" data-item="push">Enviar ao Google</button>' : ''}<button class="btn" data-item="ack">Já conferi</button>`
        : `${x.variant === 'reconnect' ? '' : '<button class="btn" data-retry-sync>Tentar agora</button>'}<button class="btn" data-ack>Estou ciente</button>`;
    return `<li class="notice ${bad ? 'bad' : 'warn'}" data-alert="${i}">${icon(bad ? 'calendar' : 'sync')}<div class="grow stack tight"><div><p class="strong">${esc(x.title)}</p><p class="small">${what}${extra}.</p></div><p class="small">${esc(x.text)}</p><div class="cluster">${see}${acts}</div></div></li>`;
  };
  return `<section aria-label="Alertas da agenda"><h2>Precisa da sua atenção</h2><ul class="stack tight alerts">${shown.map(item).join('')}</ul>${items.length > 3 ? `<button class="link" data-all-alerts>${showAll ? 'Mostrar menos' : `Mostrar todos (${items.length})`}</button>` : ''}</section>`;
}
function bindAttention(box, items) {
  bindBackup(box, load);
  box.addEventListener('click', (e) => {
    const hit = (s) => e.target.closest(`[data-${s}]`), x = items[hit('alert')?.dataset.alert];
    const run = (btn, path, body, msg) => busy(btn, async () => { try { await api(path, { method: 'POST', body }); toast(msg); await load(); } catch (err) { fail(err); } });
    if (hit('all-alerts')) { showAll = !showAll; refresh(); }
    if (hit('restored')) run(hit('restored'), 'restore/ack', {}, 'Certo. Os valores do período continuam sinalizados no Financeiro.');
    if (!x) return;
    if (hit('see')) openAppt(x.booking, refresh);
    if (hit('ack')) run(hit('ack'), 'alerts/ack', { bookingId: x.bookingId, kind: x.kind }, x.kind === 'conflict' ? 'Atendimento mantido.' : 'Ciência registrada.');
    if (hit('retry-sync')) run(hit('retry-sync'), `bookings/${x.bookingId}/sync`, {}, 'Nova tentativa em andamento.');
    if (hit('item')) run(hit('item'), 'alerts/restore', { itemId: x.itemId, action: hit('item').dataset.item }, { ack: 'Conferência registrada.', push: 'Enviando ao Google Agenda.', retry: 'Conferindo de novo.' }[hit('item').dataset.item]);
  });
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
