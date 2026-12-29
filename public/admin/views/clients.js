// Clientes: busca, situação de retorno e ficha completa com histórico.
import { date, dayOf, debounce, esc, money, plural, timeOf } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, empty, fail, loading } from '../../shared/ui.js';
import { contact, registerContact } from '../contact.js';
import { STATUS } from '../appointments.js';
import { api, proOf, svcOf } from '../session.js';
import { newBooking } from './booking-form.js';
import { clientForm } from './client-form.js';

export const CLS = { overdue: 'bad', due_soon: 'warn', recurring: 'ok', new: 'brand', inactive: '', none: '' };
export const ago = (d) => (d === null ? 'nunca' : d === 0 ? 'hoje' : d === 1 ? 'ontem' : `há ${d} dias`);
const L = { q: '', cls: '', items: [], total: 0, counts: {}, classes: {} };
let current = null;

export async function render(el, id) {
  current = id;
  if (id) return page(el, id);
  el.innerHTML = `<div class="page"><div class="page-head"><h1>Clientes</h1><button class="btn primary" id="new">${icon('plus')} <span>Novo<span class="hide-sm"> cliente</span></span></button></div>
    <div class="search">${icon('search')}<input class="input" type="search" id="q" value="${esc(L.q)}" placeholder="Nome, WhatsApp ou e-mail" aria-label="Buscar clientes" /></div><div class="chips" id="cls"></div><div id="list">${loading(5)}</div></div>`;
  $('#new', el).onclick = () => clientForm(null, (x) => { location.hash = `#/clientes/${x}`; });
  $('#q', el).oninput = debounce((e) => { L.q = e.target.value; load().catch(fail); }, 250);
  $('#cls', el).onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { L.cls = L.cls === b.dataset.c ? '' : b.dataset.c; load().catch(fail); } };
  return load();
}
export const refresh = () => { if (current && !$('.sheet')) page($('#view'), current).catch(() => {}); };

let seq = 0;
async function load(offset = 0) {
  const mine = ++seq, r = await api(`clients?${new URLSearchParams({ q: L.q, cls: L.cls, offset, limit: 30 })}`), box = $('#list');
  if (!box || mine !== seq) return;
  Object.assign(L, r, { items: offset ? [...L.items, ...r.clients] : r.clients });
  const chips = $('#cls'), left = chips.scrollLeft;
  chips.innerHTML = Object.entries(L.classes).filter(([k]) => L.counts[k]).map(([k, l]) => `<button class="chip" data-c="${k}" aria-pressed="${k === L.cls}">${esc(l)} <span class="muted">${L.counts[k]}</span></button>`).join('');
  chips.scrollLeft = left;
  box.innerHTML = L.items.length ? `<div class="card"><ul>${L.items.map((c) => `<li><a class="row" href="#/clientes/${esc(c.id)}">${avatar(c)}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${c.visits ? `Último atendimento ${ago(c.daysSince)}` : 'Ainda não foi atendido'}${c.next ? ` · marcado para ${date.near(dayOf(c.next.start)).toLowerCase()}` : ''}</span><span class="only-sm"><span class="tag ${CLS[c.cls]}">${esc(c.clsLabel)}</span></span></span><span class="tag hide-sm ${CLS[c.cls]}">${esc(c.clsLabel)}</span></a></li>`).join('')}</ul></div>
    <p class="small muted" style="margin:12px 0">${L.items.length} de ${plural(L.total, 'cliente')}</p>${L.items.length < L.total ? '<button class="btn block" id="more">Mostrar mais</button>' : ''}` : `<div class="card">${empty('users', L.q || L.cls ? 'Nenhum cliente encontrado.' : 'Cadastre o primeiro cliente. Quem agenda pelo site entra aqui sozinho.')}</div>`;
  $('#more', box)?.addEventListener('click', (e) => busy(e.currentTarget, () => load(L.items.length).catch(fail)));
}

/** Frase única que explica a situação de retorno do cliente. */
export function returnText(c) {
  if (!c.visits) return 'Ainda não há atendimento realizado.';
  if (c.next) return `Já tem horário marcado: ${date.near(dayOf(c.next.start))}, ${timeOf(c.next.start)}.`;
  if (!c.interval) return 'Os serviços que faz não têm retorno periódico.';
  if (c.daysLate) return `Retorno atrasado em ${plural(c.daysLate, 'dia')}.`;
  return `Retorno esperado para ${date.near(dayOf(c.nextExpected))}.`;
}
export const freqText = (c) => (!c.interval ? '—' : c.intervalSource === 'historico' ? `A cada ${plural(c.interval, 'dia')}` : `${plural(c.interval, 'dia')} (do serviço)`);

async function page(el, id) {
  if (!$('[data-client]', el)) el.innerHTML = `<div class="page"><a class="link" href="#/clientes">${icon('left')} Clientes</a>${loading(4)}</div>`;
  const c = await api(`clients/${id}`);
  if (current !== id || !$('#view')) return;
  const kv = (l, v) => `<div><dt>${l}</dt><dd>${v}</dd></div>`, why = { granted: ['ok', 'Aceita mensagens'], unknown: ['warn', 'Autorização não registrada'], denied: ['bad', 'Não quer mensagens'] }[c.doNotContact ? 'denied' : c.consent];
  el.innerHTML = `<div class="page" data-client><a class="link" href="#/clientes" style="justify-self:start">${icon('left')} Clientes</a>
    <div class="card pad stack"><div style="display:flex;gap:16px;align-items:center">${avatar(c, 'lg')}<div class="grow"><h1>${esc(c.name)}</h1><p class="soft">${esc(c.phone || 'Sem WhatsApp')}</p><div class="cluster" style="margin-top:6px"><span class="tag ${CLS[c.cls]}">${esc(c.clsLabel)}</span><span class="tag ${why[0]}">${why[1]}</span></div></div></div>
      <div class="actions"><button class="btn wa wide" data-contact ${c.contact.ok ? '' : 'disabled'}>${icon('whatsapp')} Entrar em contato</button><button class="btn primary" data-book>${icon('calendar')} Agendar</button><button class="btn" data-edit>${icon('edit')} Editar</button></div>
      ${c.contact.ok ? '' : `<p class="small muted">${icon('info')} ${esc(c.contact.why)}.${c.contact.code === 'no_consent' ? ' Pergunte ao cliente e registre em Editar.' : ''}</p>`}</div>
    <div class="two"><section class="card pad stack"><h2>Retorno</h2><p class="strong">${returnText(c)}</p>
        <dl class="kv">${kv('Atendimentos', c.visits)}${kv('Último', c.visits ? `${date.full(dayOf(c.lastVisit))}, ${ago(c.daysSince)}` : '—')}${kv('Frequência média', freqText(c))}${kv('Serviço mais usado', esc(svcOf(c.habitualService)?.name || '—'))}${kv('Profissional habitual', esc(proOf(c.habitualPro)?.name || '—'))}${kv('Cancelamentos e faltas', `${c.cancellations} e ${c.noShows}`)}${'revenue' in c ? kv('Total em serviços', money(c.revenue)) + kv('Ticket médio', c.visits ? money(c.ticket) : '—') : ''}</dl>
        ${c.interval && c.intervalSource === 'servico' ? `<p class="small muted">Histórico insuficiente: com menos de ${c.minVisits} atendimentos, vale o intervalo do serviço.</p>` : ''}
        ${c.notes ? `<div class="notice plain">${icon('note')}<span>${esc(c.notes)}</span></div>` : ''}</section>
      <section class="card"><div class="head"><h2>Contatos feitos</h2><button class="btn quiet" data-reg>Registrar</button></div>${c.contacts.length ? `<ul>${c.contacts.slice(0, 8).map((i) => `<li class="row"><span class="grow"><span class="title">${{ whatsapp_opened: 'WhatsApp aberto, envio não confirmado', contacted: 'Mensagem enviada', booked: 'Agendou', no_interest: 'Não quis voltar', do_not_contact: 'Pediu para não receber', awaiting: 'Aguardando resposta', interested: 'Interessado' }[i.status] || esc(i.status)}</span><span class="small muted">${date.full(dayOf(i.createdAt))}${i.by ? ` · ${esc(i.by)}` : ''}</span>${i.note ? `<span class="small soft">${esc(i.note)}</span>` : ''}</span></li>`).join('')}</ul>` : empty('whatsapp', 'Nenhum contato registrado.')}</section></div>
    <section class="card"><div class="head"><h2>Histórico de atendimentos</h2></div>${c.history.length ? `<ul>${c.history.map((h, i) => `<li class="row" ${i > 9 ? 'hidden' : ''}><span class="grow"><span class="title">${esc(h.serviceName)}</span><span class="small muted">${date.full(dayOf(h.start))}, ${timeOf(h.start)} · ${esc(proOf(h.proId)?.name || '')}</span></span>${'price' in h ? `<span class="num small">${money(h.price)}</span>` : ''}<span class="tag ${STATUS[h.status][0]}">${STATUS[h.status][1]}</span></li>`).join('')}</ul>${c.history.length > 10 ? '<button class="btn quiet block" data-all>Mostrar tudo</button>' : ''}` : empty('calendar', 'Nenhum atendimento ainda.')}</section></div>`;
  const again = () => page(el, id).catch(fail);
  el.onclick = (e) => {
    const hit = (s) => e.target.closest(`[data-${s}]`);
    if (hit('book')) newBooking({ client: c, serviceId: c.habitualService, proId: c.habitualPro, onDone: again });
    if (hit('contact')) contact({ clientId: c.id, reason: c.next ? 'confirmation' : 'recovery', onDone: again });
    if (hit('edit')) clientForm(c, again);
    if (hit('reg')) registerContact(c, again);
    if (hit('all')) { $$('li[hidden]', el).forEach((x) => { x.hidden = false; }); hit('all').remove(); }
  };
}
