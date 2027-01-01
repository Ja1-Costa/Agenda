// Clientes: busca, situação de retorno e ficha completa com histórico.
import { date, dayOf, debounce, esc, first, money, plural, timeOf } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, $$, ask, avatar, busy, checkbox, cycle, empty, fail, loading, onSubmit, sheet, toast } from '../../shared/ui.js';
import { bindContactNotes, contact, registerContact } from '../contact.js';
import { STATUS } from '../appointments.js';
import { api, can, proOf, svcOf } from '../session.js';
import { newBooking } from './booking-form.js';
import { clientForm } from './client-form.js';
import { invite } from './settings.js';

export const CLS = { overdue: 'bad', due_soon: 'warn', recurring: 'ok', new: 'brand', inactive: '', none: '' };
export const ago = (d) => (d === null ? 'nunca' : d === 0 ? 'hoje' : d === 1 ? 'ontem' : `há ${d} dias`);
const L = { q: '', cls: '', items: [], total: 0, counts: {}, classes: {} };
let current = null;

export async function render(el, id) {
  current = id;
  if (id === 'repetidos') return duplicates(el);
  if (id) return page(el, id);
  el.innerHTML = `<div class="page"><div class="page-head"><h1>Clientes</h1><button class="btn primary" id="new">${icon('plus')} <span>Novo<span class="hide-sm"> cliente</span></span></button></div>
    <div class="search">${icon('search')}<input class="input" type="search" id="q" value="${esc(L.q)}" placeholder="Nome, WhatsApp ou e-mail" aria-label="Buscar clientes" /></div><div class="chips" id="cls"></div><div id="list">${loading(5)}</div></div>`;
  $('#new', el).onclick = () => clientForm(null, (x) => { location.hash = `#/clientes/${x}`; });
  $('#q', el).oninput = debounce((e) => { L.q = e.target.value; load().catch(fail); }, 250);
  $('#cls', el).onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { L.cls = L.cls === b.dataset.c ? '' : b.dataset.c; load().catch(fail); } };
  return load();
}
export const refresh = () => { if (current === 'repetidos') duplicates($('#view')).catch(() => {}); else if (current && !$('.sheet')) page($('#view'), current).catch(() => {}); };

let seq = 0;
async function load(offset = 0) {
  const mine = ++seq, r = await api(`clients?${new URLSearchParams({ q: L.q, cls: L.cls, offset, limit: 30 })}`), box = $('#list');
  if (!box || mine !== seq) return;
  Object.assign(L, r, { items: offset ? [...L.items, ...r.clients] : r.clients });
  const chips = $('#cls'), left = chips.scrollLeft;
  chips.innerHTML = Object.entries(L.classes).filter(([k]) => L.counts[k]).map(([k, l]) => `<button class="chip" data-c="${k}" aria-pressed="${k === L.cls}">${esc(l)} <span class="muted">${L.counts[k]}</span></button>`).join('');
  chips.scrollLeft = left;
  box.innerHTML = (r.duplicates && !L.q && !L.cls ? `<a class="notice warn" href="#/clientes/repetidos" style="margin-bottom:12px">${icon('users')}<span class="grow">${r.duplicates === 1 ? 'Há 2 cadastros que podem ser da mesma pessoa' : `Há ${r.duplicates} pares de cadastros que podem ser da mesma pessoa`}. Conferir</span>${icon('right')}</a>` : '') + (L.items.length ? `<div class="card"><ul>${L.items.map((c) => `<li><a class="row" href="#/clientes/${esc(c.id)}">${avatar(c)}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${c.visits ? `Último atendimento ${ago(c.daysSince)}` : 'Ainda não foi atendido'}${c.next ? ` · marcado para ${date.near(dayOf(c.next.start)).toLowerCase()}` : ''}</span><span class="only-sm"><span class="tag ${CLS[c.cls]}">${esc(c.clsLabel)}</span></span></span><span class="tag hide-sm ${CLS[c.cls]}">${esc(c.clsLabel)}</span></a></li>`).join('')}</ul></div>
    <p class="small muted" style="margin:12px 0">${L.items.length} de ${plural(L.total, 'cliente')}</p>${L.items.length < L.total ? '<button class="btn block" id="more">Mostrar mais</button>' : ''}` : `<div class="card">${empty('users', L.q || L.cls ? 'Nenhum cliente encontrado.' : 'Cadastre o primeiro cliente. Quem agenda pelo aplicativo entra aqui sozinho.')}</div>`);
  $('#more', box)?.addEventListener('click', (e) => busy(e.currentTarget, () => load(L.items.length).catch(fail)));
}

/** Frase única que explica a situação de retorno do cliente. */
export function returnText(c) {
  if (!c.visits) return 'Ainda não há atendimento realizado.';
  const near = c.next && `Já tem horário marcado: ${date.near(dayOf(c.next.start))}, ${timeOf(c.next.start)}.`;
  if (near && !c.returns.some((r) => r.cls === 'overdue')) return near;
  if (!c.interval) return 'Os serviços que faz não têm retorno periódico.';
  const what = c.returns.length > 1 ? ` (${svcOf(c.returnService)?.name})` : '';
  return c.daysLate ? `Retorno atrasado em ${plural(c.daysLate, 'dia')}${what}.` : `Retorno esperado para ${date.near(dayOf(c.nextExpected))}${what}.`;
}
/** Um serviço por linha: cada um tem a própria frequência. */
const returnRow = (r, min) => {
  const [tone, label] = r.booked ? ['brand', 'Já marcado'] : { overdue: ['bad', `${plural(r.daysLate, 'dia')} de atraso`], due_soon: ['warn', 'Perto de voltar'], inactive: ['', 'Inativo'], recurring: ['ok', 'Em dia'] }[r.cls];
  return `<li class="ret"><span><span class="title">${esc(svcOf(r.serviceId)?.name || 'Serviço')}</span><br /><span class="small muted">${r.intervalSource === 'historico' ? `Volta a cada ${plural(r.interval, 'dia')}` : `Estimativa de ${plural(r.interval, 'dia')}: menos de ${min} visitas`} · última ${ago(r.daysSince)}</span>${cycle(r.daysSince, r.interval, r.cls === 'inactive')}</span><span class="tag ${tone}">${label}</span></li>`;
};

async function page(el, id) {
  if (!$('[data-client]', el)) el.innerHTML = `<div class="page"><a class="link" href="#/clientes">${icon('left')} Clientes</a>${loading(4)}</div>`;
  const c = await api(`clients/${id}`);
  if (current !== id || !$('#view')) return;
  const kv = (l, v) => `<div><dt>${l}</dt><dd>${v}</dd></div>`, why = { granted: ['ok', 'Aceita mensagens'], unknown: ['warn', 'Autorização não registrada'], denied: ['bad', 'Não quer mensagens'] }[c.doNotContact ? 'denied' : c.consent];
  el.innerHTML = `<div class="page" data-client><a class="link" href="#/clientes" style="justify-self:start">${icon('left')} Clientes</a>
    <div class="card pad stack"><div style="display:flex;gap:16px;align-items:center">${avatar(c, 'lg')}<div class="grow"><h1>${esc(c.name)}</h1><p class="soft">${esc(c.phone || 'Sem WhatsApp')}</p><div class="cluster" style="margin-top:6px"><span class="tag ${CLS[c.cls]}">${esc(c.clsLabel)}</span><span class="tag ${why[0]}">${why[1]}</span></div></div></div>
      <div class="actions">${c.contact.code === 'unresolved' ? `<button class="btn wide" data-result="${esc(c.contact.interactionId)}">Registrar resultado do contato</button>` : `<button class="btn wa wide" data-contact ${c.contact.ok ? '' : 'disabled'}>${icon('whatsapp')} Convidar para voltar</button>`}${c.next && c.phoneE164 && !c.doNotContact ? `<button class="btn wide" data-remind>${icon('bell')} Lembrar do horário marcado</button>` : ''}<button class="btn primary" data-book>${icon('calendar')} Agendar</button><button class="btn" data-edit>${icon('edit')} Editar</button></div>
      ${c.contact.ok ? '' : `<div class="notice plain">${icon('info')}<span class="grow"><span class="strong">${esc(c.contact.title)}</span><br />${esc(c.contact.why)}${c.contact.until ? `<br />Último contato: ${date.full(dayOf(c.contact.lastContact))}. ${c.contact.daysLeft === 1 ? 'Falta 1 dia' : `Faltam ${c.contact.daysLeft} dias`}.` : ''}</span></div>`}</div>
    ${c.duplicates.length ? `<div class="notice warn">${icon('users')}<span class="grow">Pode haver outro cadastro desta pessoa: ${c.duplicates.map((d) => `<a href="#/clientes/${esc(d.id)}">${esc(d.name)}</a>`).join(', ')}, com o mesmo contato. ${can('clients.merge') ? '<a href="#/clientes/repetidos">Conferir</a>' : 'Um gerente pode conferir e juntar.'}</span></div>` : ''}
    <div class="two"><section class="card pad stack"><h2>Retorno</h2><p class="strong">${returnText(c)}</p>
        ${c.returns.length ? `<ul aria-label="Retorno por serviço">${c.returns.map((r) => returnRow(r, c.minVisits)).join('')}</ul>` : ''}
        <dl class="kv">${kv('Atendimentos', c.visits)}${kv('Último', c.visits ? `${date.full(dayOf(c.lastVisit))}, ${ago(c.daysSince)}` : '—')}${kv('Serviço mais usado', esc(svcOf(c.habitualService)?.name || '—'))}${kv('Profissional habitual', esc(proOf(c.habitualPro)?.name || '—'))}${kv('Cancelamentos e faltas', `${c.cancellations} e ${c.noShows}`)}${'revenue' in c ? kv('Total em serviços', money(c.revenue)) + kv('Ticket médio', c.visits ? money(c.ticket) : '—') : ''}</dl>
        ${c.notes ? `<div class="notice plain">${icon('note')}<span>${esc(c.notes)}</span></div>` : ''}</section>
      <section class="card"><div class="head"><h2>Contatos feitos</h2><button class="btn quiet" data-reg>Registrar</button></div>${c.contacts.length ? `<ul>${c.contacts.slice(0, 8).map((i) => `<li class="row"><span class="grow"><span class="title">${{ whatsapp_opened: 'WhatsApp aberto, falta registrar o resultado', not_sent: 'Mensagem não enviada', contacted: 'Mensagem enviada', booked: 'Agendou', no_interest: 'Não quis voltar', do_not_contact: 'Pediu para não receber', awaiting: 'Aguardando resposta', interested: 'Interessado' }[i.status] || esc(i.status)}</span><span class="small muted">${date.full(dayOf(i.createdAt))}${i.by ? ` · ${esc(i.by)}` : ''}</span>${i.note ? `<span class="small soft">${esc(i.note)}</span>` : ''}</span></li>`).join('')}</ul>` : empty('whatsapp', 'Nenhum contato registrado.')}</section></div>
    <section class="card"><div class="head"><h2>Histórico de atendimentos</h2></div>${c.history.length ? `<ul>${c.history.map((h, i) => `<li class="row" ${i > 9 ? 'hidden' : ''}><span class="grow"><span class="title">${esc(h.serviceName)}</span><span class="small muted">${date.full(dayOf(h.start))}, ${timeOf(h.start)} · ${esc(proOf(h.proId)?.name || '')}</span></span>${'price' in h ? `<span class="num small">${money(h.price)}</span>` : ''}<span class="tag ${STATUS[h.status][0]}">${STATUS[h.status][1]}</span></li>`).join('')}</ul>${c.history.length > 10 ? '<button class="btn quiet block" data-all>Mostrar tudo</button>' : ''}` : empty('calendar', 'Nenhum atendimento ainda.')}</section></div>`;
  el.firstElementChild.insertAdjacentHTML('beforeend', accountCard(c));
  const again = () => page(el, id).catch(fail);
  bindContactNotes(el.firstElementChild, () => c.contact, again);
  el.onclick = (e) => {
    const hit = (s) => e.target.closest(`[data-${s}]`);
    if (hit('book')) newBooking({ client: c, serviceId: c.returnService || c.habitualService, proId: c.returnPro || c.habitualPro, onDone: again });
    if (hit('contact')) contact({ clientId: c.id, reason: 'recovery', onDone: again });
    if (hit('remind')) contact({ clientId: c.id, reason: 'confirmation', bookingId: c.next.id, onDone: again });
    if (hit('edit')) clientForm(c, again);
    if (hit('reset')) busy(hit('reset'), () => invite(`clients/${c.id}/reset`, c.name, c.account === 'senha' ? 'senha' : 'entrada'));
    if (hit('block')) block(c, again);
    if (hit('erase')) erase(c);
    if (hit('reg')) registerContact(c, again);
    if (hit('all')) { $$('li[hidden]', el).forEach((x) => { x.hidden = false; }); hit('all').remove(); }
  };
}

/* ── Aplicativo do cliente: senha, bloqueio e exclusão ── */
const accountCard = (c) => `<section class="card pad stack" data-account><div class="between"><h2>Aplicativo do cliente</h2><span class="tag ${c.bookingBlocked ? 'bad' : ''}">${c.bookingBlocked ? 'Bloqueado' : c.account === 'visitante' ? 'Sem senha' : c.account ? 'Tem conta' : 'Nunca entrou'}</span></div>
  <p class="small soft">${c.bookingBlocked ? 'Esta pessoa não consegue marcar pelo aplicativo. A equipe ainda pode marcar para ela.' : c.account === 'senha' ? 'Entra com e-mail e senha. Se esqueceu, confirme quem é antes de enviar o link.' : c.account === 'visitante' ? 'Marcou só com nome e contato, sem senha. O contato não foi conferido. Se trocou de aparelho, confirme quem é antes de enviar o link.' : c.account ? 'Entra com a conta Google.' : 'Ainda não entrou no aplicativo.'}</p>
  <div class="cluster">${['senha', 'visitante'].includes(c.account) ? `<button class="btn" data-reset>${icon('key')} ${c.account === 'senha' ? 'Link de nova senha' : 'Link para outro aparelho'}</button>` : ''}<button class="btn" data-block>${icon('ban')} ${c.bookingBlocked ? 'Liberar agendamento' : 'Bloquear agendamento'}</button>${can('clients.merge') && c.account !== 'demo' ? '<button class="btn quiet danger" data-erase>Excluir dados</button>' : ''}</div></section>`;
function block(c, again) {
  const on = !c.bookingBlocked;
  const s = sheet({
    title: on ? `Bloquear ${first(c.name)}?` : `Liberar ${first(c.name)}?`, form: true,
    body: on ? `<p class="soft">A pessoa deixa de marcar pelo aplicativo e vê um aviso para falar com vocês.</p>${c.next ? checkbox('cancelUpcoming', 'Cancelar também os horários futuros', false, { hint: 'Os horários voltam a ficar livres.' }) : ''}` : '<p class="soft">A pessoa volta a marcar pelo aplicativo.</p>',
    foot: `<button class="btn" type="button" data-close>Voltar</button><button class="btn ${on ? 'danger solid' : 'primary'}" type="submit">${on ? 'Bloquear' : 'Liberar'}</button>`,
  });
  onSubmit(s.el, async (f) => { const r = await api(`clients/${c.id}/block`, { method: 'POST', body: { blocked: on, cancelUpcoming: Boolean(f.cancelUpcoming?.checked) } }); s.close(true); toast(on ? `Cliente bloqueado.${r.cancelled ? ` ${plural(r.cancelled, 'horário cancelado', 'horários cancelados')}.` : ''}` : 'Cliente liberado.'); again(); });
}
async function erase(c) {
  if (!await ask({ title: `Excluir os dados de ${first(c.name)}?`, text: 'Apaga cadastro, contatos, conta no aplicativo e cancela os horários futuros. Os atendimentos feitos continuam no financeiro, sem o nome. Não dá para desfazer.', yes: 'Excluir dados', danger: true })) return;
  try { await api(`clients/${c.id}/erase`, { method: 'POST' }); toast('Dados excluídos.'); location.hash = '#/clientes'; } catch (err) { fail(err); }
}

/* ── Cadastros que podem ser da mesma pessoa ── */
async function duplicates(el) {
  if (!$('[data-dups]', el)) el.innerHTML = `<div class="page narrow" data-dups><a class="link back" href="#/clientes">${icon('left')} Clientes</a><div><h1>Cadastros repetidos</h1><p class="small soft">Têm o mesmo telefone ou e-mail. Pode ser a mesma pessoa, ou uma família que divide o número.</p></div><div id="dups">${loading(3)}</div></div>`;
  const { pairs } = await api('clients/duplicates'), box = $('#dups', el);
  if (!box) return;
  const who = (c) => `<a class="row card" href="#/clientes/${esc(c.id)}">${avatar(c, 'sm')}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${esc(c.phone || c.email || '')}</span><span class="small muted">${plural(c.bookings, 'agendamento')}${c.hasAccount ? ' · usa o aplicativo' : ''}</span></span></a>`;
  box.innerHTML = pairs.length ? `<ul class="stack">${pairs.map((p, i) => { const two = p.clients.every((c) => c.hasAccount); return `<li class="card dup"><div class="pairs">${p.clients.map(who).join('')}</div>${two ? '<p class="small muted">Cada um tem a própria conta no aplicativo, por isso não podem ser juntados.</p>' : ''}<div class="cluster">${two ? '' : `<button class="btn primary" data-merge="${i}">É a mesma pessoa</button>`}<button class="btn" data-apart="${i}">São pessoas diferentes</button></div></li>`; }).join('')}</ul>` : `<div class="card">${empty('check-circle', 'Nenhum cadastro para conferir.')}</div>`;
  box.onclick = async (e) => {
    const m = e.target.closest('[data-merge]'), a = e.target.closest('[data-apart]');
    if (!m && !a) return;
    const [x, y] = pairs[(m || a).dataset.merge ?? a.dataset.apart].clients, [keep, gone] = x.hasAccount && !y.hasAccount ? [y, x] : [x, y]; // o nome que a equipe cadastrou fica
    if (m && !await ask({ title: 'Juntar os dois cadastros?', text: `Fica “${keep.name}”, com o histórico dos dois. ${gone.hasAccount || keep.hasAccount ? 'A conta do aplicativo passa a valer para este cadastro. ' : ''}Não dá para desfazer.`, yes: 'Juntar' })) return;
    try { await api(`clients/${keep.id}/${m ? 'merge' : 'distinct'}`, { method: 'POST', body: { otherId: gone.id } }); toast(m ? 'Cadastros juntados.' : 'Certo, são pessoas diferentes.'); await duplicates(el); } catch (err) { fail(err); }
  };
}
