// CRM de recorrência: indicadores, oportunidades priorizadas, contato manual pelo WhatsApp,
// acompanhamento, lista de espera, modelos de mensagem e regras.
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, closeSheet, debounce, isSheetOpen, openSheet, pct, toast } from '../../shared/ui.js';
import { esc, longDate, money, shortDate, timeOf, zdate } from '../../shared/utils.js';
import { api, can, P, proById, shell, store } from '../state.js';

const C = { limit: 30, tab: 'oportunidades', period: 30, filters: {}, meta: null, overview: null, opp: null, follow: null, wait: null, tpl: null, showFilters: false };
let view = null;
const TABS = [['oportunidades', 'Oportunidades', 'trend-up'], ['acompanhamento', 'Acompanhamento', 'list'], ['espera', 'Lista de espera', 'bell'], ['modelos', 'Modelos', 'note'], ['regras', 'Regras', 'sliders']];
const CLS_STYLE = { overdue: 'bad', inactive: 'muted', due_soon: 'wait', recovered: 'ok', new: 'ok', recurring: 'done', sporadic: 'muted', no_visits: 'muted' };
const DAY = 86400_000;
const fmtDate = (ms) => (ms ? shortDate(zdate(ms)) : '—');
const ago = (ms) => { if (!ms) return 'nunca'; const d = Math.round((Date.now() - ms) / DAY); return d <= 0 ? 'hoje' : d === 1 ? 'ontem' : `há ${d} dias`; };

export async function render(el) {
  view = el;
  const tabs = TABS.filter(([id]) => (id !== 'modelos' && id !== 'regras') || can('crm.templates') || id === 'modelos');
  el.innerHTML = `
    <section class="page-head compact">
      <h1>CRM</h1>
      <div class="seg seg--period" role="radiogroup" aria-label="Período">
        ${[7, 30, 90].map((p) => `<button type="button" class="${C.period === p ? 'on' : ''}" data-action="period" data-p="${p}" role="radio" aria-checked="${C.period === p}">${p} dias</button>`).join('')}
      </div>
    </section>
    <div id="crm-kpis">${C.overview ? kpis() : '<div class="kpis mini">' + '<div class="card kpi"><span class="sk sk-line w60"></span><span class="sk sk-big"></span></div>'.repeat(4) + '</div>'}</div>
    <nav class="subtabs scroll-x no-swipe" role="tablist">${tabs.map(([id, label, ico]) => `<button role="tab" aria-selected="${C.tab === id}" class="${C.tab === id ? 'active' : ''}" data-action="tab" data-tab="${id}">${icon(ico)} ${label}</button>`).join('')}</nav>
    <div id="crm-body"></div>`;
  if (!C.meta) C.meta = await api('/crm/meta').catch(() => null);
  loadOverview();
  renderTab();
}

export const refresh = debounce(() => { if (P.route === 'crm') { loadOverview(); renderTab(); } }, 800);

async function loadOverview() {
  try {
    C.overview = await api(`/crm/overview?${new URLSearchParams({ period: C.period, ...pickF(['pro', 'service']) })}`);
    if (P.route === 'crm') $('#crm-kpis').innerHTML = kpis();
  } catch (err) { toast(err.message, 'err'); }
}

const pickF = (keys) => Object.fromEntries(keys.filter((k) => C.filters[k]).map((k) => [k, C.filters[k]]));

function kpis() {
  const m = C.overview.metrics;
  const card = (label, value, sub = '', cls = '') => `<div class="card kpi ${cls}"><span class="kpi-label">${label}</span><span class="kpi-value">${value}</span>${sub ? `<span class="kpi-sub">${sub}</span>` : ''}</div>`;
  const total = C.overview.classes.reduce((s, c) => s + c.count, 0) || 1;
  return `
    <section class="kpis mini">
      ${card('Receita potencial de recuperação', money(Math.round(m.potential)).replace('Grátis', 'R$ 0'), `${m.potentialClients} clientes elegíveis · <b>não é faturamento</b>`, 'kpi--accent')}
      ${card('Retorno atrasado', m.overdue, `${m.inactive} inativos`)}
      ${card('Retorno previsto', m.expectedSoon, 'nos próximos 14 dias')}
      ${card('Taxa de retorno', pct(m.returnRate), m.returnBase ? `dos ${m.returnBase} atendidos no período anterior` : 'sem base')}
      <details class="kpi-more card"><summary>${icon('chart')} Mais indicadores</summary>
        <div class="kpis mini inner">
          ${card('Clientes ativos', m.active, 'atendidos em 90 dias')}
          ${card('Novos no período', m.newInPeriod)}
          ${card('Recorrentes', m.recurring)}
          ${card('Recuperados', m.recovered, 'no período')}
          ${card('Ticket médio', money(Math.round(m.ticket)).replace('Grátis', 'R$ 0'), 'atendimentos realizados')}
          ${card('Agendamentos via CRM', m.crmBookings, `${m.crmRealized} realizados · ${money(Math.round(m.crmRevenue)).replace('Grátis', 'R$ 0')}`)}
          ${card('Retornos após contato', m.assistedBookings, `em até ${C.overview.rules.attributionWindowDays} dias · ${money(Math.round(m.assistedRevenue)).replace('Grátis', 'R$ 0')} realizados`)}
        </div>
        <div class="cls-bar" role="img" aria-label="Distribuição dos clientes por classificação">
          ${C.overview.classes.filter((c) => c.count).map((c) => `<span class="st-bg--${CLS_STYLE[c.id]}" style="flex:${c.count / total}" title="${esc(c.label)}: ${c.count}"></span>`).join('')}
        </div>
        <p class="legend">${C.overview.classes.filter((c) => c.count).map((c) => `<span><i class="lgd st-bg--${CLS_STYLE[c.id]}"></i>${esc(c.label)} ${c.count}</span>`).join('')}</p>
      </details>
    </section>`;
}

function renderTab() {
  const box = $('#crm-body');
  if (!box) return;
  if (C.tab === 'oportunidades') opportunities(box);
  if (C.tab === 'acompanhamento') followups(box);
  if (C.tab === 'espera') waitlist(box);
  if (C.tab === 'modelos') templates(box);
  if (C.tab === 'regras') rules(box);
}

/* ───────────── Oportunidades ───────────── */
function filterPanel() {
  const f = C.filters;
  const meta = C.meta || { pros: [], services: [], classes: {} };
  const n = Object.values(f).filter(Boolean).length;
  return `<div class="filters ${C.showFilters ? 'open' : ''}">
    <button class="btn btn--ghost sm" data-action="toggle-filters" aria-expanded="${C.showFilters}">${icon('filter')} Filtros${n ? ` (${n})` : ''}</button>
    ${n ? '<button class="linklike sm" data-action="clear-filters">limpar</button>' : ''}
    <div class="filter-grid" ${C.showFilters ? '' : 'hidden'}>
      <label class="field"><span>Classificação</span><div class="input"><select data-f="cls">
        <option value="">Atrasados, próximos e inativos</option>
        ${['overdue', 'due_soon', 'inactive'].map((k) => `<option value="${k}" ${f.cls === k ? 'selected' : ''}>${esc(meta.classes[k] || k)}</option>`).join('')}</select></div></label>
      <label class="field"><span>Profissional</span><div class="input"><select data-f="pro"><option value="">Todos</option>${meta.pros.map((p) => `<option value="${esc(p.id)}" ${f.pro === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></label>
      <label class="field"><span>Serviço</span><div class="input"><select data-f="service"><option value="">Todos</option>${meta.services.filter((s) => s.recurrence === 'recurring').map((s) => `<option value="${esc(s.id)}" ${f.service === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div></label>
      <label class="field"><span>Atraso mínimo (dias)</span><div class="input"><input type="number" inputmode="numeric" min="0" data-f="minLate" value="${esc(f.minLate || '')}" placeholder="0" /></div></label>
      <label class="field"><span>Atraso máximo (dias)</span><div class="input"><input type="number" inputmode="numeric" min="0" data-f="maxLate" value="${esc(f.maxLate || '')}" placeholder="sem limite" /></div></label>
      <label class="field"><span>Último contato</span><div class="input"><select data-f="lastContact">
        ${[['', 'Qualquer'], ['never', 'Nunca contatado'], ['7', 'Nos últimos 7 dias'], ['30', 'Nos últimos 30 dias'], ['older30', 'Há mais de 30 dias']].map(([v, l]) => `<option value="${v}" ${f.lastContact === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div></label>
      <label class="field"><span>Ticket mínimo (R$)</span><div class="input"><input type="number" inputmode="numeric" min="0" data-f="ticketMin" value="${esc(f.ticketMin || '')}" /></div></label>
      <label class="field"><span>Ticket máximo (R$)</span><div class="input"><input type="number" inputmode="numeric" min="0" data-f="ticketMax" value="${esc(f.ticketMax || '')}" /></div></label>
    </div>
  </div>`;
}

async function opportunities(box) {
  box.innerHTML = `${filterPanel()}<div id="opp-list">${C.opp ? oppList() : '<div class="card sk-card"><span class="sk sk-line w60"></span></div>'.repeat(4)}</div>`;
  loadOpp();
}

async function loadOpp() {
  try {
    C.opp = await api(`/crm/opportunities?${new URLSearchParams({ limit: C.limit, ...pickF(['cls', 'pro', 'service', 'minLate', 'maxLate', 'lastContact', 'ticketMin', 'ticketMax']) })}`);
    if (C.tab === 'oportunidades' && $('#opp-list')) $('#opp-list').innerHTML = oppList();
    const n = Object.values(C.filters).filter(Boolean).length;
    const btn = $('[data-action=toggle-filters]');
    if (btn) btn.innerHTML = `${icon('filter')} Filtros${n ? ` (${n})` : ''}`;
  } catch (err) { toast(err.message, 'err'); }
}

function oppList() {
  if (!C.opp.items.length) return `<div class="card empty big">${icon('check-circle')}<p>Nenhuma oportunidade com estes filtros. Ninguém atrasado por aqui.</p></div>`;
  return `<p class="muted small list-meta">${C.opp.total} cliente(s) · potencial ${money(Math.round(C.opp.potential)).replace('Grátis', 'R$ 0')} · ordenado por prioridade (atraso × valor)</p>
    <ul class="opp-list">${C.opp.items.map((o) => {
      const pro = proById(o.preferredPro);
      const late = o.cls === 'due_soon' ? `retorno em ${Math.max(0, Math.round((o.nextExpected - Date.now()) / DAY))} dia(s)` : `${o.daysLate} dia(s) de atraso`;
      return `<li class="card opp ${o.contact.ok ? '' : 'blocked'}">
        <button class="opp-main" data-action="client" data-id="${esc(o.id)}">
          ${avatar(o, 'sm')}
          <span class="opp-txt"><b>${esc(o.name)}</b>
            <small class="muted">Último: ${fmtDate(o.lastVisit)}${pro ? ` · ${esc(pro.name.split(' ')[0])}` : ''} · a cada ~${o.interval} dias</small>
            <span class="opp-tags"><span class="st st--${CLS_STYLE[o.cls]}">${esc(o.clsLabel)}</span><span class="st st--line">${late}</span><span class="st st--line">contato ${ago(o.lastContact)}</span></span>
          </span>
          <span class="opp-val"><b>${money(o.potential)}</b><small class="muted">potencial</small></span>
        </button>
        ${o.contact.ok
          ? `<button class="btn btn--wa" data-action="contact" data-id="${esc(o.id)}">${icon('whatsapp')} WhatsApp</button>`
          : `<p class="opp-why">${icon('info')} ${esc(o.contact.why)}</p>`}
      </li>`;
    }).join('')}</ul>
    ${C.opp.items.length < C.opp.total ? `<div class="center"><button class="btn btn--ghost" data-action="more-opp">Mostrar mais (${C.opp.total - C.opp.items.length})</button></div>` : ''}`;
}

/* ───────────── Contato pelo WhatsApp ───────────── */
const PENDING = 'nt.wa';

/** Fluxo completo: sugere a mensagem, deixa editar, abre o WhatsApp e depois pede o resultado. */
export async function contactFlow({ clientId, reason = 'recovery', bookingId, offerId, onDone, override = false }) {
  let prep;
  try {
    prep = await api('/crm/contacts', { method: 'POST', body: { clientId, reason, bookingId, offerId, override } });
  } catch (err) {
    if (err.code === 'cooldown' && err.data?.canOverride) {
      const body = openSheet(`<div class="modal-head"><span class="modal-icon">${icon('info')}</span><div><h2>Contato recente</h2><p class="muted">${esc(err.message)}. Evite mensagens repetidas.</p></div></div>
        <div class="modal-actions sticky-foot"><button class="btn btn--ghost" data-action="close-modal">Deixar para depois</button><button class="btn btn--primary" id="force">Contatar mesmo assim</button></div>`);
      body.querySelector('#force').onclick = () => contactFlow({ clientId, reason, bookingId, offerId, onDone, override: true });
      return;
    }
    toast(err.message, 'err');
    return;
  }
  const c = prep.client;
  const body = openSheet(`
    <div class="modal-head">${avatar(c, 'lg')}<div><h2>${esc(c.name)}</h2><p class="muted">${esc(c.phone)} · ${esc(c.clsLabel)}${c.daysSinceLast !== null ? ` · último atendimento ${ago(c.lastVisit)}` : ''}</p></div></div>
    <form class="form" id="wa-form">
      <label class="field"><span>Modelo</span><div class="input">${icon('note')}<select id="wa-tpl">${prep.templates.map((t) => `<option value="${esc(t.id)}" ${t.id === prep.templateId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div></label>
      <label class="field"><span>Mensagem <small class="muted">(revise e edite antes de abrir)</small></span>
        <div class="input textarea"><textarea id="wa-msg" rows="6" maxlength="1500">${esc(prep.message)}</textarea></div></label>
      <p class="warn small" id="wa-missing" ${prep.missing.length ? '' : 'hidden'}>${icon('info')} Preencha: ${prep.missing.map((v) => `[${esc(v)}]`).join(', ')}</p>
      <p class="muted small">${icon('lock')} O link de agendamento na mensagem é rastreável e não contém dados pessoais. O envio acontece só dentro do WhatsApp, por você.</p>
      <div class="modal-actions sticky-foot">
        <a class="btn btn--wa btn--lg btn--block" id="wa-open" href="#" target="_blank" rel="noopener noreferrer">${icon('whatsapp')} Abrir WhatsApp</a>
      </div>
    </form>`, { label: 'Contato pelo WhatsApp' });
  const msg = $('#wa-msg', body);
  const link = $('#wa-open', body);
  const digits = (c.phoneE164 || '').replace(/\D/g, '');
  const update = () => {
    link.href = `https://wa.me/${digits}?text=${encodeURIComponent(msg.value)}`;
    const miss = [...new Set([...msg.value.matchAll(/\[([a-z_]+)\]/g)].map((m) => m[1]))];
    $('#wa-missing', body).hidden = !miss.length;
    if (miss.length) $('#wa-missing', body).innerHTML = `${icon('info')} Preencha: ${miss.map((v) => `[${esc(v)}]`).join(', ')}`;
  };
  update();
  msg.addEventListener('input', update);
  $('#wa-tpl', body).addEventListener('change', async (e) => {
    const t = prep.templates.find((x) => x.id === e.target.value);
    if (!t) return;
    msg.value = t.body.replace(/\[([a-z_]+)\]/g, (m, k) => (prep.vars[k] !== undefined && prep.vars[k] !== '' ? String(prep.vars[k]) : m));
    update();
  });
  // Abrir é uma navegação comum (o navegador não bloqueia). Em paralelo, registramos "WhatsApp aberto".
  link.addEventListener('click', () => {
    if (msg.value.trim().length < 5) return;
    store.set(PENDING, { id: prep.interactionId, name: c.name, at: Date.now() });
    api(`/crm/interactions/${prep.interactionId}/open`, { method: 'POST', body: { message: msg.value, templateId: $('#wa-tpl', body).value }, keepalive: true })
      .catch((err) => toast(err.message, 'err'));
    setTimeout(() => resultSheet({ id: prep.interactionId, name: c.name }, onDone), 400);
  });
}

/** Ao voltar do WhatsApp: o operador informa o que aconteceu (nada é marcado como enviado sozinho). */
function resultSheet(pending, onDone) {
  const options = [
    ['contacted', 'Enviei a mensagem', 'check'],
    ['awaiting', 'Aguardando resposta', 'clock'],
    ['interested', 'Cliente interessado', 'sparkle'],
    ['booked', 'Agendou', 'calendar'],
    ['no_interest', 'Sem interesse', 'x'],
    ['do_not_contact', 'Pediu para não contatar', 'ban'],
  ];
  let status = 'contacted';
  let next = null;
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('whatsapp')}</span><div><h2>Como foi o contato?</h2><p class="muted">${esc(pending.name)}. Registre o resultado — só você sabe se a mensagem foi enviada.</p></div></div>
    <div class="choice-grid" id="rs-status">${options.map(([v, l, ic]) => `<button type="button" class="choice ${v === status ? 'on' : ''} ${v === 'do_not_contact' ? 'danger' : ''}" data-v="${v}">${icon(ic)}<span>${l}</span></button>`).join('')}</div>
    <div class="field" id="rs-next-box"><span>Próximo contato</span><div class="seg seg--wide" id="rs-next">
      ${[['', 'Nenhum'], ['1', 'Amanhã'], ['3', 'Em 3 dias'], ['7', 'Em 7 dias']].map(([v, l]) => `<button type="button" data-d="${v}" class="${v === '' ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <label class="field"><span>Anotação <small class="muted">(opcional)</small></span><div class="input textarea"><textarea id="rs-note" rows="2" maxlength="1000"></textarea></div></label>
    <div class="modal-actions sticky-foot">
      <button class="btn btn--ghost" id="rs-later">Não enviei</button>
      <button class="btn btn--primary" id="rs-save">${icon('check')} Salvar</button>
    </div>`, { label: 'Resultado do contato' });
  $('#rs-status', body).addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    status = b.dataset.v;
    $$('#rs-status .choice', body).forEach((x) => x.classList.toggle('on', x === b));
    $('#rs-next-box', body).hidden = ['booked', 'no_interest', 'do_not_contact'].includes(status);
  });
  $('#rs-next', body).addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    next = b.dataset.d ? Date.now() + Number(b.dataset.d) * DAY : null;
    $$('#rs-next button', body).forEach((x) => x.classList.toggle('on', x === b));
  });
  $('#rs-later', body).onclick = () => { store.del(PENDING); closeSheet({ silent: true }); toast('Fica registrado como "WhatsApp aberto".', 'info'); onDone?.(); refresh(); };
  $('#rs-save', body).onclick = (e) => busy(e.currentTarget, async () => {
    try {
      await api(`/crm/interactions/${pending.id}`, { method: 'PATCH', body: { status, nextContactAt: next, resultNote: $('#rs-note', body).value } });
      store.del(PENDING);
      closeSheet({ silent: true });
      toast('Contato registrado.');
      onDone?.();
      refresh();
    } catch (err) { toast(err.message, 'err'); }
  });
}

/** Chamado ao voltar para a aba (ou reabrir o app) com um contato em aberto. */
export function resumePendingContact() {
  const p = store.get(PENDING);
  if (!p || isSheetOpen()) return;
  if (Date.now() - p.at > 12 * 3600_000) { store.del(PENDING); return; }
  resultSheet(p);
}

/* ───────────── Acompanhamento ───────────── */
async function followups(box) {
  box.innerHTML = `<div class="seg seg--wide follow-filter">
    ${[['due', 'Para hoje'], ['open', 'WhatsApp aberto'], ['all', 'Todos']].map(([v, l]) => `<button type="button" data-action="follow" data-v="${v}" class="${(C.followMode || 'due') === v ? 'on' : ''}">${l}</button>`).join('')}
  </div><div id="follow-list"><div class="card sk-card"><span class="sk sk-line"></span></div></div>`;
  const mode = C.followMode || 'due';
  try {
    C.follow = await api(`/crm/interactions?${new URLSearchParams(mode === 'due' ? { due: 1 } : mode === 'open' ? { open: 1 } : {})}`);
    const list = C.follow.items;
    $('#follow-list').innerHTML = list.length ? `<ul class="card-list">${list.map((i) => `<li class="card row-card">
      <button class="opp-main" data-action="client" data-id="${esc(i.clientId)}">
        ${avatar({ name: i.clientName }, 'sm')}
        <span class="opp-txt"><b>${esc(i.clientName)}</b>
          <small class="muted">${esc(C.follow.reasons[i.reason] || i.reason)} · ${esc(i.userName || '')} · ${ago(i.createdAt)}</small>
          <span class="opp-tags"><span class="st st--line">${esc(C.follow.statuses[i.status])}</span>${i.nextContactAt ? `<span class="st st--wait">retomar ${fmtDate(i.nextContactAt)}</span>` : ''}</span>
          ${i.resultNote ? `<small>${esc(i.resultNote)}</small>` : ''}
        </span>
      </button>
      <button class="btn btn--ghost sm" data-action="update-int" data-id="${esc(i.id)}" data-name="${esc(i.clientName)}">Atualizar</button>
    </li>`).join('')}</ul>` : `<div class="card empty">${icon('check-circle')}<p>Nada pendente.</p></div>`;
  } catch (err) { toast(err.message, 'err'); }
}

/* ───────────── Lista de espera ───────────── */
async function waitlist(box) {
  box.innerHTML = '<div class="card sk-card"><span class="sk sk-line"></span></div>';
  try {
    C.wait = await api('/waitlist');
    const { offers, entries } = C.wait;
    box.innerHTML = `
      <h2 class="sec-title">Horários liberados com interessados</h2>
      ${offers.length ? `<ul class="card-list">${offers.map((o) => `<li class="card row-card ${o.stillFree ? '' : 'blocked'}">
        <div class="opp-main static">${icon('bell')}<span class="opp-txt"><b>${esc(o.clientName)}</b>
          <small class="muted">${esc(o.serviceName)} · ${esc(o.proName)} · ${longDate(zdate(o.start))} às ${timeOf(zdate(o.start))}</small>
          <span class="opp-tags">${o.stillFree ? '<span class="st st--ok">ainda livre</span>' : '<span class="st st--bad">já ocupado</span>'}${o.status === 'contacted' ? '<span class="st st--line">contatado</span>' : ''}</span></span></div>
        <div class="row-actions">
          ${o.stillFree && o.contactable ? `<button class="btn btn--wa sm" data-action="offer-wa" data-id="${esc(o.id)}">${icon('whatsapp')} Avisar</button>` : ''}
          ${o.stillFree && can('agenda.manage') ? `<button class="btn btn--ghost sm" data-action="offer-book" data-id="${esc(o.id)}">${icon('calendar')} Reservar</button>` : ''}
          <button class="btn btn--ghost sm" data-action="offer-dismiss" data-id="${esc(o.id)}" aria-label="Dispensar">${icon('x')}</button>
        </div></li>`).join('')}</ul>` : '<p class="muted">Quando um horário for cancelado e houver cliente compatível na lista, ele aparece aqui.</p>'}
      <div class="card-head flush"><h2 class="sec-title">Na lista de espera (${entries.length})</h2><button class="btn btn--ghost sm" data-action="wl-add">${icon('plus')} Adicionar</button></div>
      ${entries.length ? `<ul class="card-list">${entries.map((w) => `<li class="card row-card">
        <button class="opp-main" data-action="client" data-id="${esc(w.clientId)}">${avatar({ name: w.clientName }, 'sm')}<span class="opp-txt"><b>${esc(w.clientName)}</b>
          <small class="muted">${esc(w.serviceName)}${w.proName ? ` · ${esc(w.proName)}` : ' · qualquer profissional'} · ${esc(w.dateFrom.split('-').reverse().slice(0, 2).join('/'))} a ${esc(w.dateTo.split('-').reverse().slice(0, 2).join('/'))} · ${esc(w.timeFrom)}–${esc(w.timeTo)}${w.source === 'site' ? ' · pelo site' : ''}</small></span></button>
        <button class="btn btn--ghost sm" data-action="wl-remove" data-id="${esc(w.id)}" aria-label="Remover da lista">${icon('trash')}</button></li>`).join('')}</ul>` : '<p class="muted">Ninguém na lista.</p>'}`;
  } catch (err) { box.innerHTML = ''; toast(err.message, 'err'); }
}

export async function refreshBadge() {
  if (!can('crm.use')) return;
  try {
    const w = await api('/waitlist');
    shell.setBadge?.(w.offers.filter((o) => o.stillFree && o.status === 'open').length);
  } catch { /* silencioso */ }
}

async function waitlistAddSheet(clientId = null, clientName = '') {
  const meta = C.meta || await api('/crm/meta');
  const today = new Date().toISOString().slice(0, 10);
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('bell')}</span><div><h2>Lista de espera</h2><p class="muted">Quando abrir um horário compatível, aparece em "Horários liberados".</p></div></div>
    <form class="form" id="wl-form">
      ${clientId ? `<p><b>${esc(clientName)}</b></p>` : `<label class="field"><span>Cliente</span><div class="input">${icon('search')}<input id="wl-q" placeholder="Buscar por nome ou telefone" autocomplete="off" /></div></label><ul class="pick-list" id="wl-res"></ul>`}
      <div class="field-row">
        <label class="field"><span>Serviço</span><div class="input"><select id="wl-svc">${meta.services.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div></label>
        <label class="field"><span>Profissional</span><div class="input"><select id="wl-pro"><option value="">Qualquer</option>${meta.pros.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></div></label>
      </div>
      <div class="field-row">
        <label class="field"><span>De</span><div class="input"><input type="date" id="wl-from" value="${today}" /></div></label>
        <label class="field"><span>Até</span><div class="input"><input type="date" id="wl-to" value="${today}" /></div></label>
      </div>
      <div class="field-row">
        <label class="field"><span>A partir das</span><div class="input"><input type="time" id="wl-t1" value="09:00" step="900" /></div></label>
        <label class="field"><span>Até as</span><div class="input"><input type="time" id="wl-t2" value="20:00" step="900" /></div></label>
      </div>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--block" type="submit">${icon('check')} Adicionar</button></div>
    </form>`, { label: 'Lista de espera' });
  let picked = clientId;
  const q = $('#wl-q', body);
  q?.addEventListener('input', debounce(async () => {
    if (q.value.trim().length < 2) return;
    const { clients } = await api(`/clients?${new URLSearchParams({ q: q.value, limit: 6 })}`);
    $('#wl-res', body).innerHTML = clients.map((c) => `<li><button type="button" data-id="${esc(c.id)}" data-name="${esc(c.name)}">${avatar(c, 'xs')}<span><b>${esc(c.name)}</b><small class="muted">${esc(c.phone)}</small></span></button></li>`).join('');
  }, 250));
  $('#wl-res', body)?.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    picked = b.dataset.id; q.value = b.dataset.name; $('#wl-res', body).innerHTML = '';
  });
  $('#wl-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!picked) { toast('Escolha o cliente', 'err'); return; }
    await busy(e.submitter, async () => {
      try {
        await api('/waitlist', { method: 'POST', body: { clientId: picked, serviceId: $('#wl-svc', body).value, proId: $('#wl-pro', body).value || null, dateFrom: $('#wl-from', body).value, dateTo: $('#wl-to', body).value, timeFrom: $('#wl-t1', body).value, timeTo: $('#wl-t2', body).value } });
        closeSheet({ silent: true });
        toast('Adicionado à lista de espera.');
        if (P.route === 'crm' && C.tab === 'espera') renderTab();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}
export { waitlistAddSheet };

/* ───────────── Modelos ───────────── */
async function templates(box) {
  try {
    C.tpl = await api('/crm/templates');
    const editable = can('crm.templates');
    box.innerHTML = `
      <p class="muted small">Variáveis: ${Object.keys(C.tpl.variables).map((v) => `<code>[${v}]</code>`).join(' ')}</p>
      <ul class="card-list">${C.tpl.templates.map((t) => `<li class="card tpl">
        <div class="card-head flush"><h3>${esc(t.name)} <span class="st st--line">${esc(t.reasonLabel)}</span>${t.active ? '' : ' <span class="st st--muted">inativo</span>'}</h3>
          ${editable ? `<button class="btn btn--ghost sm" data-action="tpl-edit" data-id="${esc(t.id)}">Editar</button>` : ''}</div>
        <p class="tpl-body">${esc(t.body)}</p></li>`).join('')}</ul>
      ${editable ? `<button class="btn btn--ghost" data-action="tpl-edit" data-id="">${icon('plus')} Novo modelo</button>` : ''}`;
  } catch (err) { toast(err.message, 'err'); }
}

function templateSheet(t) {
  const vars = C.tpl.variables;
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('note')}</span><div><h2>${t ? 'Editar modelo' : 'Novo modelo'}</h2></div></div>
    <form class="form" id="tpl-form">
      <div class="field-row">
        <label class="field"><span>Nome</span><div class="input"><input id="t-name" value="${esc(t?.name || '')}" maxlength="80" required /></div></label>
        <label class="field"><span>Motivo</span><div class="input"><select id="t-reason">${Object.entries(C.tpl.reasons).map(([k, l]) => `<option value="${k}" ${t?.reason === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div></label>
      </div>
      <label class="field"><span>Texto</span><div class="input textarea"><textarea id="t-body" rows="6" maxlength="1500" required>${esc(t?.body || '')}</textarea></div></label>
      <div class="var-chips">${Object.entries(vars).map(([k, l]) => `<button type="button" class="chip" data-var="${k}" title="${esc(l)}">[${k}]</button>`).join('')}</div>
      <label class="check-row"><input type="checkbox" id="t-active" ${t?.active === false ? '' : 'checked'} /><span>Ativo</span></label>
      <div class="modal-actions sticky-foot">
        ${t ? '<button type="button" class="btn btn--danger" id="t-del">Excluir</button>' : ''}
        <button class="btn btn--primary" type="submit">${icon('check')} Salvar</button>
      </div>
    </form>`, { label: 'Modelo de mensagem' });
  const ta = $('#t-body', body);
  body.querySelector('.var-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-var]'); if (!b) return;
    const s = ta.selectionStart ?? ta.value.length;
    ta.value = `${ta.value.slice(0, s)}[${b.dataset.var}]${ta.value.slice(ta.selectionEnd ?? s)}`;
    ta.focus();
  });
  $('#t-del', body)?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
    try { await api(`/crm/templates/${t.id}`, { method: 'DELETE' }); closeSheet({ silent: true }); toast('Modelo excluído.'); renderTab(); } catch (err) { toast(err.message, 'err'); }
  }));
  $('#tpl-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const payload = { name: $('#t-name', body).value, reason: $('#t-reason', body).value, body: ta.value, active: $('#t-active', body).checked };
        await api(t ? `/crm/templates/${t.id}` : '/crm/templates', { method: t ? 'PUT' : 'POST', body: payload });
        closeSheet({ silent: true }); toast('Modelo salvo.'); renderTab();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

/* ───────────── Regras ───────────── */
async function rules(box) {
  if (!can('crm.templates')) { box.innerHTML = `<div class="card empty">${icon('lock')}<p>Somente gestores alteram as regras.</p></div>`; return; }
  const meta = C.meta = await api('/crm/meta');
  const r = meta.rules;
  const num = (k, label, hint, step = 1) => `<label class="field"><span>${label} <small class="muted">${hint}</small></span><div class="input"><input type="number" inputmode="decimal" step="${step}" data-rule="${k}" value="${r[k]}" /></div></label>`;
  box.innerHTML = `
    <section class="card pad form-card">
      <h2>Como o sistema classifica os clientes</h2>
      <p class="muted small">Tudo determinístico: intervalo habitual = mediana dos intervalos entre atendimentos realizados. Sem histórico suficiente, vale a frequência do serviço.</p>
      <div class="field-row three">
        ${num('minVisitsForHabit', 'Atendimentos para usar o histórico', '(mín. 2)')}
        ${num('defaultIntervalDays', 'Intervalo padrão', '(dias)')}
        ${num('dueSoonDays', '"Próximo do retorno" começa', '(dias antes)')}
        ${num('tolerancePct', 'Tolerância sobre o intervalo', '(0,25 = 25%)', 0.05)}
        ${num('toleranceMinDays', 'Tolerância mínima', '(dias)')}
        ${num('inactiveMultiplier', 'Inativo após', '(× intervalo)', 0.5)}
        ${num('inactiveMinDays', 'Inativo após no mínimo', '(dias)')}
        ${num('recoveredWindowDays', '"Recuperado" vale por', '(dias)')}
        ${num('contactCooldownDays', 'Carência entre contatos', '(dias)')}
        ${num('attributionWindowDays', 'Janela de retorno após contato', '(dias)')}
        ${num('autoCompleteHours', 'Concluir automaticamente após', '(horas)')}
      </div>
      <label class="check-row"><input type="checkbox" data-rule="requireConsentForMarketing" ${r.requireConsentForMarketing ? 'checked' : ''} /><span><b>Exigir autorização registrada</b> para mensagens de retorno, reagendamento e horário liberado (recomendado — LGPD).</span></label>
      <div class="form-actions"><button class="btn btn--primary" data-action="save-rules">${icon('check')} Salvar regras</button></div>
    </section>
    <section class="card table-card">
      <header class="card-head"><div><h2>Frequência esperada por serviço</h2><p class="muted">Usada para clientes com poucos atendimentos. Serviços esporádicos (ex.: tatuagem) ficam fora das regras de retorno.</p></div></header>
      <ul class="card-list svc-rec">${meta.services.map((s) => `<li class="row-item" data-svc="${esc(s.id)}">
        <span class="ri-main"><b>${esc(s.name)}</b><small class="muted">${s.category === 'barber' ? 'Barbearia' : 'Tatuagem'}</small></span>
        <div class="seg"><button type="button" data-rec="recurring" class="${s.recurrence === 'recurring' ? 'on' : ''}">Recorrente</button><button type="button" data-rec="sporadic" class="${s.recurrence === 'sporadic' ? 'on' : ''}">Esporádico</button></div>
        <div class="input days"><input type="number" inputmode="numeric" min="1" max="730" value="${s.expected_days ?? ''}" ${s.recurrence === 'sporadic' ? 'disabled' : ''} aria-label="Dias esperados" /><span>dias</span></div>
      </li>`).join('')}</ul>
    </section>`;
  box.querySelector('.svc-rec').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rec]'); if (!b) return;
    const li = b.closest('[data-svc]');
    $$('[data-rec]', li).forEach((x) => x.classList.toggle('on', x === b));
    li.querySelector('input').disabled = b.dataset.rec === 'sporadic';
    saveRec(li);
  });
  box.querySelector('.svc-rec').addEventListener('change', (e) => { const li = e.target.closest('[data-svc]'); if (li) saveRec(li); });
}

async function saveRec(li) {
  const rec = li.querySelector('[data-rec].on').dataset.rec;
  try {
    await api(`/crm/services/${li.dataset.svc}/recurrence`, { method: 'PUT', body: { recurrence: rec, expectedDays: li.querySelector('input').value || null } });
    toast('Frequência salva.');
    C.meta = null;
  } catch (err) { toast(err.message, 'err'); }
}

/* ───────────── Ações ───────────── */
export const actions = {
  period(el) { C.period = Number(el.dataset.p); $$('.seg--period button').forEach((b) => b.classList.toggle('on', b === el)); loadOverview(); if (C.tab === 'oportunidades') renderTab(); },
  tab(el) { C.tab = el.dataset.tab; $$('.subtabs button').forEach((b) => { b.classList.toggle('active', b === el); b.setAttribute('aria-selected', b === el); }); renderTab(); },
  'toggle-filters'() { C.showFilters = !C.showFilters; const box = $('#crm-body .filters'); box.classList.toggle('open', C.showFilters); box.querySelector('.filter-grid').hidden = !C.showFilters; box.querySelector('[data-action=toggle-filters]').setAttribute('aria-expanded', C.showFilters); },
  'more-opp'() { C.limit += 30; loadOpp(); },
  'clear-filters'() { C.filters = {}; loadOverview(); renderTab(); },
  contact(el) { contactFlow({ clientId: el.dataset.id, reason: 'recovery', onDone: () => renderTab() }); },
  client(el) { location.hash = `#clientes/${el.dataset.id}`; },
  follow(el) { C.followMode = el.dataset.v; renderTab(); },
  'update-int'(el) { resultSheet({ id: el.dataset.id, name: el.dataset.name }, () => renderTab()); },
  'offer-wa'(el) {
    const o = C.wait.offers.find((x) => x.id === el.dataset.id);
    contactFlow({ clientId: o.clientId, reason: 'slot_freed', offerId: o.id, onDone: () => renderTab() });
  },
  async 'offer-book'(el) {
    const o = C.wait.offers.find((x) => x.id === el.dataset.id);
    const { client } = await api(`/clients/${o.clientId}`).then((c) => ({ client: c })).catch(() => ({}));
    const { newBookingSheet } = await import('./agenda.js');
    const d = zdate(o.start);
    newBookingSheet({ client, proId: o.proId, serviceId: o.serviceId, date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, offerId: o.id, onDone: () => renderTab() });
  },
  async 'offer-dismiss'(el) { await busy(el, async () => { try { await api(`/waitlist/offers/${el.dataset.id}/dismiss`, { method: 'POST' }); renderTab(); refreshBadge(); } catch (err) { toast(err.message, 'err'); } }); },
  'wl-add': () => waitlistAddSheet(),
  async 'wl-remove'(el) { await busy(el, async () => { try { await api(`/waitlist/${el.dataset.id}`, { method: 'DELETE' }); renderTab(); } catch (err) { toast(err.message, 'err'); } }); },
  'tpl-edit'(el) { templateSheet(C.tpl.templates.find((t) => t.id === el.dataset.id) || null); },
  async 'save-rules'(el) {
    const body = {};
    for (const i of $$('[data-rule]')) body[i.dataset.rule] = i.type === 'checkbox' ? i.checked : Number(i.value);
    await busy(el, async () => { try { await api('/crm/rules', { method: 'PUT', body }); toast('Regras salvas. A classificação já usa os novos valores.'); C.opp = null; loadOverview(); } catch (err) { toast(err.message, 'err'); } });
  },
};

export function onInput(e) { if (e.target.dataset?.f && e.target.type === 'number') onChange(e); }

export function onChange(e) {
  const k = e.target.dataset?.f;
  if (!k) return;
  C.filters[k] = e.target.value;
  if (k === 'pro' || k === 'service') loadOverview();
  renderTabDebounced();
}
const renderTabDebounced = debounce(() => { if (C.tab === 'oportunidades') loadOpp(); }, 350);
