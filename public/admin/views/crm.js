// CRM: quem precisa voltar (contato manual pelo WhatsApp) e lista de espera.
import { addDays, date, dayOf, debounce, esc, first, money, plural, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, ask, avatar, busy, empty, fail, field, invalid, loading, onSeg, onSubmit, seg, sheet, toast } from '../../shared/ui.js';
import { contact } from '../../shared/staff/contact.js';
import { api, can, proOf, svcOf, T } from '../../shared/staff/session.js';
import { newBooking } from './booking-form.js';
import { clientForm } from './client-form.js';
import { ago, freqText } from './clients.js';

const C = { tab: 'retornos', cls: 'overdue', pro: '', service: '', limit: 30 };

export async function render(el, param) {
  if (param === 'espera') C.tab = 'espera';
  el.innerHTML = `<div class="page" style="gap:16px"><div class="page-head" style="margin:0"><h1>CRM</h1>${seg('tab', [['retornos', 'Retornos'], ['espera', `Lista de espera${T.badge ? ` (${T.badge})` : ''}`]], C.tab)}</div><div id="crm">${loading(4)}</div></div>`;
  onSeg(el, 'tab', (v) => { C.tab = v; $('#crm', el).innerHTML = loading(4); load().catch(fail); });
  await load();
}
export const refresh = () => load().catch(() => {});
const load = () => (C.tab === 'espera' ? waitlist() : returns());

async function returns() {
  const r = await api(`crm/returns?${new URLSearchParams({ cls: C.cls, pro: C.pro, service: C.service, limit: C.limit })}`), box = $('#crm');
  if (!box || C.tab !== 'retornos') return;
  const opts = (list, cur, all) => `<option value="">${all}</option>${list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  box.innerHTML = `<div class="stack">${seg('cls', [['overdue', `Atrasados (${r.counts.overdue})`], ['due_soon', `Próximos (${r.counts.due_soon})`], ['inactive', `Inativos (${r.counts.inactive})`]], C.cls, 'fill')}
    <div class="cluster" style="flex-wrap:nowrap"><select class="input" id="p" aria-label="Filtrar por colaborador">${opts(T.cat.pros, C.pro, 'Equipe')}</select><select class="input" id="s" aria-label="Filtrar por serviço">${opts(T.cat.services.filter((x) => x.expected_days), C.service, 'Serviços')}</select></div>
    ${r.items.length ? `<ul class="cards">${r.items.map(card).join('')}</ul>${r.items.length < r.total ? '<button class="btn block" data-more>Mostrar mais</button>' : ''}` : `<div class="card">${empty('check-circle', { overdue: 'Ninguém com retorno atrasado.', due_soon: 'Ninguém perto da data de voltar.', inactive: 'Nenhum cliente inativo.' }[C.cls])}</div>`}
    ${r.results.contacted ? `<p class="small muted">Últimos 30 dias: ${plural(r.results.contacted, 'cliente contatado', 'clientes contatados')}, ${r.results.booked} ${r.results.booked === 1 ? 'agendou' : 'agendaram'}${can('finance.view') && r.results.revenue ? ` (${money(r.results.revenue)} já realizados)` : ''}.</p>` : ''}</div>`;
  onSeg(box, 'cls', (v) => { C.cls = v; C.limit = 30; returns().catch(fail); });
  $('#p', box).onchange = (e) => { C.pro = e.target.value; returns().catch(fail); };
  $('#s', box).onchange = (e) => { C.service = e.target.value; returns().catch(fail); };
  box.onclick = (e) => {
    const c = e.target.closest('[data-contact]'), a = e.target.closest('[data-auth]');
    if (c) busy(c, () => contact({ clientId: c.dataset.contact, onDone: refresh }));
    if (a) busy(a, async () => { try { clientForm(await api(`clients/${a.dataset.auth}`), refresh); } catch (err) { fail(err); } });
    if (e.target.closest('[data-more]')) { C.limit += 30; returns().catch(fail); }
  };
}
const card = (c) => `<li class="card person-card"><a href="#/clientes/${esc(c.id)}" style="display:flex;gap:12px;align-items:center;color:inherit;text-decoration:none;min-height:44px">${avatar(c)}<span class="grow"><span class="title strong">${esc(c.name)}</span><br /><span class="small soft">${esc(svcOf(c.habitualService)?.name || '')}${proOf(c.habitualPro) ? ` com ${esc(first(proOf(c.habitualPro).name))}` : ''}</span></span></a>
  <p class="facts" style="align-items:center"><span class="tag ${c.cls === 'overdue' ? 'bad' : c.cls === 'due_soon' ? 'warn' : ''}">${c.cls === 'due_soon' ? (c.daysLate ? 'Na hora de voltar' : `Volta ${date.near(dayOf(c.nextExpected)).toLowerCase()}`) : `${plural(c.daysLate, 'dia')} de atraso`}</span><span>${freqText(c)}</span><span>Último ${ago(c.daysSince)}</span><span>${plural(c.visits, 'atendimento')}</span></p>
  ${c.contact.ok ? `<div class="stack tight">${c.contact.warning ? `<p class="small muted">${icon('info')} ${esc(c.contact.warning)}</p>` : ''}<button class="btn wa" data-contact="${esc(c.id)}">${icon('whatsapp')} Entrar em contato</button></div>` : `<div class="between"><span class="small muted">${esc(c.contact.why)}</span>${c.contact.code === 'no_consent' || c.contact.code === 'no_phone' ? `<button class="btn quiet" data-auth="${esc(c.id)}">Registrar</button>` : ''}</div>`}</li>`;

/* ── Lista de espera ── */
async function waitlist() {
  const w = await api('waitlist'), box = $('#crm');
  if (!box || C.tab !== 'espera') return;
  box.innerHTML = `<div class="stack"><section class="stack tight"><h2>Horários que abriram</h2>${w.offers.length ? `<ul class="cards">${w.offers.map((o) => `<li class="card person-card"><div class="between"><span class="strong">${date.near(dayOf(o.start))}, ${timeOf(o.start)}</span>${o.status === 'contacted' ? '<span class="tag ok">Avisado</span>' : '<span class="tag brand">Livre</span>'}</div><p class="small soft">${esc(o.clientName)} quer ${esc(o.serviceName)} com ${esc(first(o.proName))}</p><div class="actions">${o.contactable ? `<button class="btn wa" data-tell="${esc(o.id)}">${icon('whatsapp')} Avisar</button>` : ''}<button class="btn" data-book="${esc(o.id)}">${icon('calendar')} Agendar</button></div></li>`).join('')}</ul>` : '<p class="small muted">Quando um atendimento for cancelado e alguém da lista puder aproveitar, aparece aqui.</p>'}</section>
    <section class="card"><div class="head"><h2>Esperando vaga</h2><button class="btn" data-add>${icon('plus')} Adicionar</button></div>${w.entries.length ? `<ul>${w.entries.map((x) => `<li class="row"><span class="grow"><span class="title">${esc(x.clientName)}</span><span class="small soft">${esc(x.serviceName)}${x.proName ? ` com ${esc(first(x.proName))}` : ', qualquer profissional'}</span><span class="small muted">${date.short(x.dateFrom)} a ${date.short(x.dateTo)}${x.timeFrom === '00:00' ? '' : `, das ${x.timeFrom} às ${x.timeTo}`}</span></span><a class="icon-btn" href="#/clientes/${esc(x.clientId)}" aria-label="Ver ${esc(x.clientName)}">${icon('user')}</a><button class="icon-btn" data-del="${esc(x.id)}" aria-label="Tirar ${esc(x.clientName)} da lista">${icon('trash')}</button></li>`).join('')}</ul>` : empty('bell', 'Ninguém na lista de espera.')}</section></div>`;
  box.onclick = async (e) => {
    const hit = (s) => e.target.closest(`[data-${s}]`), offer = (id) => w.offers.find((o) => o.id === id);
    if (hit('tell')) { const o = offer(hit('tell').dataset.tell); contact({ clientId: o.clientId, reason: 'slot_freed', offerId: o.id, onDone: refresh }); }
    if (hit('book')) { const o = offer(hit('book').dataset.book); newBooking({ client: { id: o.clientId, name: o.clientName, phone: '' }, serviceId: o.serviceId, proId: o.proId, day: dayOf(o.start), offerId: o.id, onDone: refresh }); }
    if (hit('add')) add();
    const del = hit('del')?.dataset.del;
    if (del && await ask({ title: 'Tirar da lista de espera?', yes: 'Tirar da lista' })) try { await api(`waitlist/${del}`, { method: 'DELETE' }); refresh(); } catch (err) { fail(err); }
  };
}
function add() {
  let chosen = null, found = [];
  const s = sheet({
    title: 'Adicionar à lista de espera', form: true,
    body: `<div class="field" data-field="client"><label for="wq">Cliente</label><div class="search">${icon('search')}<input class="input" id="wq" type="search" placeholder="Nome ou WhatsApp" autocomplete="off" /></div><div id="wf"></div></div>
      ${field('serviceId', 'Serviço', { type: 'select', options: T.cat.services.filter((x) => x.active).map((x) => [x.id, x.name]) })}${field('proId', 'Profissional', { type: 'select', options: [['', 'Qualquer um'], ...T.cat.pros.filter((p) => p.active).map((p) => [p.id, p.name])] })}
      <div class="cols" style="grid-template-columns:1fr 1fr">${field('dateFrom', 'De', { type: 'date', value: todayKey(), attrs: `min="${todayKey()}"` })}${field('dateTo', 'Até', { type: 'date', value: addDays(todayKey(), 7), attrs: `min="${todayKey()}"` })}</div>`,
    foot: '<button class="btn primary" type="submit">Adicionar</button>',
  });
  const q = $('#wq', s.el), box = $('#wf', s.el);
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  q.addEventListener('input', debounce(async () => { chosen = null; if (q.value.trim().length < 2) { box.innerHTML = ''; return; } try { found = (await api(`clients?${new URLSearchParams({ q: q.value, limit: 5 })}`)).clients; } catch (err) { fail(err); return; } box.innerHTML = found.length ? `<div class="card">${found.map((c) => `<button type="button" class="row" data-id="${esc(c.id)}"><span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${esc(c.phone)}</span></span></button>`).join('')}</div>` : '<p class="small muted">Nenhum cliente encontrado.</p>'; }, 250));
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) { chosen = found.find((c) => c.id === b.dataset.id); q.value = chosen.name; box.innerHTML = ''; } });
  onSubmit(s.el, async (f) => {
    if (!chosen) throw invalid({ client: 'Busque e escolha o cliente' });
    await api('waitlist', { method: 'POST', body: { clientId: chosen.id, serviceId: f.serviceId.value, proId: f.proId.value || null, dateFrom: f.dateFrom.value, dateTo: f.dateTo.value } });
    s.close(true); toast('Cliente na lista de espera.'); refresh();
  });
}
