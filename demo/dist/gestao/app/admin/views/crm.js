// CRM: quem precisa voltar, com contato manual pelo WhatsApp. A lista de espera e os textos ficam em telas próprias.
import { addDays, date, dayOf, debounce, esc, first, money, plural, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, ask, busy, cycle, empty, fail, field, invalid, loading, onSeg, onSubmit, parseNumber, seg, sheet, toast, toggle } from '../../shared/ui.js';
import { bindContactNotes, contact, contactButton, contactNote } from '../contact.js';
import { api, can, proOf, svcOf, T } from '../session.js';
import { newBooking } from './booking-form.js';
import { clientForm } from './client-form.js';
import { ago } from './clients.js';

const C = { cls: 'overdue', pro: '', service: '', limit: 30, view: '' };
const VIEWS = { espera: ['Lista de espera', waitlist], mensagens: ['Mensagens e regras', messages] };

export async function render(el, param) {
  C.view = VIEWS[param] ? param : '';
  el.innerHTML = C.view ? `<div class="page ${C.view === 'mensagens' ? 'narrow' : ''}"><a class="link back" href="#/crm">${icon('left')} CRM</a><h1>${VIEWS[param][0]}</h1><div id="crm">${loading(4)}</div></div>`
    : `<div class="page"><div class="page-head"><h1>CRM</h1><div class="cluster"><a class="btn" href="#/crm/espera">${icon('bell')} Lista de espera${T.badges.crm ? ` <span class="count">${T.badges.crm}</span>` : ''}</a>${can('crm.templates') ? `<a class="icon-btn line" href="#/crm/mensagens" aria-label="Mensagens e regras" title="Mensagens e regras">${icon('settings')}</a>` : ''}</div></div><div id="crm">${loading(4)}</div></div>`;
  await load();
}
export const refresh = () => { if (C.view !== 'mensagens') load().catch(() => {}); };
const load = () => (C.view ? VIEWS[C.view][1]() : returns());

async function returns() {
  const r = await api(`crm/returns?${new URLSearchParams({ cls: C.cls, pro: C.pro, service: C.service, limit: C.limit })}`), box = $('#crm');
  if (!box || C.view) return;
  const opts = (list, cur, all) => `<option value="">${all}</option>${list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  const none = { overdue: 'Ninguém com retorno atrasado.', due_soon: 'Ninguém perto da data de voltar.', inactive: 'Nenhum cliente inativo.' }[C.cls];
  box.innerHTML = `<div class="stack"><div class="toolbar">${seg('cls', [['due_soon', `Próximo <span class="n">${r.counts.due_soon}</span>`], ['overdue', `Atrasado <span class="n">${r.counts.overdue}</span>`], ['inactive', `Inativo <span class="n">${r.counts.inactive}</span>`]], C.cls, 'fill')}
      <div class="cluster filters"><select class="input" id="p" aria-label="Filtrar por colaborador">${opts(T.cat.pros, C.pro, 'Colaborador')}</select><select class="input" id="s" aria-label="Filtrar por serviço">${opts(T.cat.services.filter((x) => x.expected_days), C.service, 'Serviço')}</select></div></div>
    ${r.items.length ? `<p class="small soft">${eligible(r)}</p><div class="card"><div class="people-head" aria-hidden="true"><span>Cliente</span><span>Serviço habitual</span><span>Último atendimento</span><span>Ritmo de retorno</span><span>Previsão</span></div><ul class="people-list">${r.items.map(clientRow).join('')}</ul></div>${r.items.length < r.total ? '<button class="btn block" data-more>Mostrar mais</button>' : ''}` : `<div class="card">${empty('check-circle', none)}</div>`}
    ${r.results.contacted ? `<p class="small muted">Últimos 30 dias: ${plural(r.results.contacted, 'cliente contatado', 'clientes contatados')}, ${r.results.booked} ${r.results.booked === 1 ? 'agendou' : 'agendaram'}${r.results.revenue ? ` (${money(r.results.revenue)} já realizados)` : ''}.</p>` : ''}</div>`;
  onSeg(box, 'cls', (v) => { C.cls = v; C.limit = 30; returns().catch(fail); });
  $('#p', box).onchange = (e) => { C.pro = e.target.value; returns().catch(fail); };
  $('#s', box).onchange = (e) => { C.service = e.target.value; returns().catch(fail); };
  box.onclick = (e) => { if (e.target.closest('[data-more]')) { C.limit += 30; returns().catch(fail); } };
  bindClients(box.firstElementChild, refresh, r.items);
}

/** Quantos dá para chamar agora. O servidor decide cada caso; sem a lista inteira na tela, a conta diz de quantos é. */
const eligible = (r) => { const n = r.items.filter((c) => c.contact.ok).length; return `<strong class="num">${n}</strong> ${r.items.length < r.total ? `dos ${r.items.length} mostrados ` : ''}${n === 1 ? 'pode ser chamado' : 'podem ser chamados'} agora pelo WhatsApp.`; };
const situation = (c) => (c.cls === 'overdue' ? ['bad', `${plural(c.daysLate, 'dia')} de atraso`] : c.cls === 'due_soon' ? ['warn', c.daysLate ? 'Na hora de voltar' : `Volta ${date.near(dayOf(c.nextExpected)).toLowerCase()}`] : ['', 'Inativo']);
/** Uma linha por cliente: no computador vira tabela; no celular, três linhas de texto e o botão. */
export const clientRow = (c) => {
  const [tone, label] = situation(c), usual = [svcOf(c.returnService || c.habitualService)?.name, proOf(c.returnPro) && first(proOf(c.returnPro).name)].filter(Boolean).map(esc);
  const action = ['no_consent', 'no_phone'].includes(c.contact.code) ? `<button class="btn" data-auth="${esc(c.id)}" title="${esc(c.contact.short)}">${c.contact.code === 'no_phone' ? 'Pôr telefone' : 'Autorizar'}</button>`
    : contactButton(c.contact, `data-contact="${esc(c.id)}" data-for="${esc(c.returnService || '')}"`, { name: c.name });
  // Um cliente, uma linha: os outros serviços atrasados entram aqui, e a mensagem é uma só
  const also = c.returns.filter((x) => x.cls === 'overdue' && x.serviceId !== c.returnService).map((x) => svcOf(x.serviceId)?.name).filter(Boolean);
  return `<li data-client-row="${esc(c.id)}"><a class="who" href="#/clientes/${esc(c.id)}"><span class="title">${esc(c.name)}</span><span class="small muted num">${esc(c.phone || 'Sem WhatsApp')}</span></a>
    <span class="usual">${usual.join(' · ')}${also.length ? `<span class="xs muted"> Também: ${also.map(esc).join(', ')}</span>` : ''}</span>
    <span class="last">${ago(c.returnSince)}</span><span class="freq">${cycle(c.returnSince, c.interval, c.cls === 'inactive')}<span><span class="lbl">· ciclo de</span><span class="cap">A cada</span> ${plural(c.interval, 'dia')}${c.intervalSource === 'servico' ? '<span class="xs muted"> (estimativa)</span>' : ''}</span></span>
    <span class="sit"><span class="tag ${tone}">${label}</span>${c.nextExpected && c.cls !== 'due_soon' ? `<span class="due small muted">Esperado em ${date.short(dayOf(c.nextExpected))}</span>` : ''}${contactNote(c.contact)}</span><span class="act">${action}</span></li>`;
};
export function bindClients(box, onDone, items) {
  bindContactNotes(box, (el) => items.find((c) => c.id === el.closest('[data-client-row]').dataset.clientRow)?.contact, onDone);
  box.addEventListener('click', (e) => {
    const c = e.target.closest('[data-contact]'), a = e.target.closest('[data-auth]');
    if (c) busy(c, () => contact({ clientId: c.dataset.contact, serviceId: c.dataset.for || null, onDone }));
    if (a) busy(a, async () => { try { clientForm(await api(`clients/${a.dataset.auth}`), onDone); } catch (err) { fail(err); } });
  });
}

/* ── Lista de espera ── */
async function waitlist() {
  const w = await api('waitlist'), box = $('#crm');
  if (!box || C.view !== 'espera') return;
  box.innerHTML = `<div class="stack"><section><h2>Horários que abriram</h2>${w.offers.length ? `<ul class="card">${w.offers.map((o) => `<li class="row wrap" data-offer="${esc(o.id)}"><span class="grow"><span class="title">${date.near(dayOf(o.start))}, ${timeOf(o.start)}${o.status === 'contacted' ? ' <span class="tag ok">Avisado</span>' : ''}</span><span class="small soft">${esc(o.clientName)} quer ${esc(o.serviceName)} com ${esc(first(o.proName))}</span>${contactNote(o.contact)}</span><span class="cluster">${contactButton(o.contact, `data-tell="${esc(o.id)}"`, { label: 'Avisar', name: o.clientName })}<button class="btn" data-book="${esc(o.id)}">Agendar</button></span></li>`).join('')}</ul>` : '<p class="small muted">Quando um atendimento for cancelado e alguém da lista puder aproveitar, aparece aqui.</p>'}</section>
    <section><div class="sec-head"><h2>Esperando vaga</h2><button class="btn" data-add>${icon('plus')} Adicionar</button></div><div class="card">${w.entries.length ? `<ul>${w.entries.map((x) => `<li class="row"><span class="grow"><span class="title">${esc(x.clientName)}</span><span class="small soft">${esc(x.serviceName)}${x.proName ? ` com ${esc(first(x.proName))}` : ', qualquer profissional'}</span><span class="small muted">${date.short(x.dateFrom)} a ${date.short(x.dateTo)}${x.timeFrom === '00:00' ? '' : `, das ${x.timeFrom} às ${x.timeTo}`}</span></span><a class="icon-btn" href="#/clientes/${esc(x.clientId)}" aria-label="Ver ${esc(x.clientName)}">${icon('user')}</a><button class="icon-btn" data-del="${esc(x.id)}" aria-label="Tirar ${esc(x.clientName)} da lista">${icon('trash')}</button></li>`).join('')}</ul>` : empty('bell', 'Ninguém na lista de espera.')}</div></section></div>`;
  bindContactNotes(box.firstElementChild, (el) => w.offers.find((o) => o.id === el.closest('[data-offer]').dataset.offer)?.contact, refresh);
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

/* ── Mensagens e regras ── */
async function messages() {
  const d = await api('crm/templates'), el = $('#crm');
  if (!el || C.view !== 'mensagens') return;
  const num = (k, label, hint) => field(k, label, { value: d.rules[k], suffix: 'dias', attrs: 'inputmode="numeric"', hint });
  el.innerHTML = `<div class="stack"><section><h2>Textos do WhatsApp</h2><ul class="card">${d.templates.map((t) => `<li><button class="row" data-t="${esc(t.id)}"><span class="grow"><span class="title">${esc(t.name)}</span><span class="small muted">${esc(t.body)}</span></span>${icon('right')}</button></li>`).join('')}</ul></section>
    <form class="form" novalidate><fieldset class="card pad"><h2>Quando chamar o cliente</h2><p class="small soft">O intervalo de cada serviço é definido no cadastro do serviço. Com histórico, vale a frequência do próprio cliente naquele serviço.</p>
      ${field('minVisitsForHabit', 'Usar a frequência do cliente a partir de', { value: d.rules.minVisitsForHabit, suffix: 'atendimentos', attrs: 'inputmode="numeric"' })}${num('dueSoonDays', '“Retorno próximo” começa', 'Dias antes da data esperada.')}${num('toleranceDays', '“Retorno atrasado” começa', 'Dias depois da data esperada.')}${num('inactiveDays', '“Cliente inativo” depois de', 'Dias sem voltar.')}${num('contactCooldownDays', 'Intervalo entre convites', 'No mínimo 7 dias, para todos da equipe. Protege o cliente de insistência.')}
      ${toggle('requireConsent', 'Convidar só quem autorizou', d.rules.requireConsent, 'Recomendado pela LGPD para mensagens de divulgação.')}</fieldset><button class="btn primary" type="submit" style="justify-self:start;min-width:160px">Salvar</button></form></div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) template(d.templates.find((t) => t.id === b.dataset.t), d.variables, () => messages().catch(fail)); };
  onSubmit(el, async (f) => {
    const keys = ['minVisitsForHabit', 'dueSoonDays', 'toleranceDays', 'inactiveDays', 'contactCooldownDays'], body = Object.fromEntries(keys.map((k) => [k, parseNumber(f[k].value)]));
    const bad = Object.fromEntries(keys.filter((k) => !Number.isInteger(body[k])).map((k) => [k, 'Informe um número']));
    if (body.contactCooldownDays < 7) bad.contactCooldownDays = 'O intervalo pode ser ampliado, mas não pode ser menor que 7 dias';
    if (Object.keys(bad).length) throw invalid(bad);
    await api('crm/rules', { method: 'PUT', body: { ...body, requireConsent: f.requireConsent.checked } }); toast('Regras salvas.');
  });
}
function template(t, vars, onDone) {
  const s = sheet({ title: t.name, form: true, body: `${field('body', 'Mensagem', { type: 'textarea', value: t.body, attrs: 'rows="6" maxlength="1000"' })}<div class="stack tight"><p class="small muted">Toque para inserir um dado do cliente:</p><div class="cluster">${Object.entries(vars).map(([k, l]) => `<button type="button" class="chip" data-v="${k}">${esc(l)}</button>`).join('')}</div></div>`, foot: '<button class="btn primary" type="submit">Salvar</button>' });
  const x = $('[name=body]', s.el);
  s.el.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { x.setRangeText(`[${b.dataset.v}]`, x.selectionStart, x.selectionEnd, 'end'); x.focus(); } });
  onSubmit(s.el, async (f) => { await api(`crm/templates/${t.id}`, { method: 'PUT', body: { body: f.body.value } }); s.close(true); toast('Mensagem salva.'); onDone(); });
}
