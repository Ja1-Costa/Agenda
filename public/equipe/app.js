// Área do COLABORADOR: o próximo cliente em primeiro lugar, agenda própria, histórico e comissões.
// Só fala com rotas que devolvem os dados da própria pessoa.
import { addDays, addMonths, date, dayOf, esc, first, money, monday, plural, priceLabel, timeOf, todayKey } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { $, busy, empty, fail, loading, swipe, toast } from '../shared/ui.js';
import * as account from '../shared/staff/account.js';
import { blockSheet, dayList, detail, greet, mainActions, row, setStatus, unblock } from '../shared/staff/appointments.js';
import { api, start, T } from '../shared/staff/session.js';

/** Liga os toques nas linhas de atendimento de uma lista. */
const bindAppts = (el, find, onChange) => el.addEventListener('click', (e) => { const b = e.target.closest('[data-appt]'); if (b) detail(find(b.dataset.appt), { onChange }); });

/* ── Próximos ── */
const next = {
  async render(el) {
    el.innerHTML = `<div class="narrow page"><div class="page-head" style="margin:0"><h1>Próximos atendimentos</h1></div><div id="body">${loading(3)}</div></div>`;
    await next.load(el);
  },
  async load(el) {
    const d = await api('my/day'), box = $('#body', el);
    if (!box) return;
    const [n, ...rest] = d.next, reload = () => next.load(el).catch(fail), all = [...d.next, ...d.pending];
    const live = n && n.start <= Date.now();
    box.innerHTML = `<div class="page">
      ${n ? `<article class="card next-card stack"><div class="between"><span class="tag ${live ? 'ok' : 'brand'}">${live ? 'Em atendimento' : 'A seguir'}</span><span class="small muted">${date.near(dayOf(n.start))}</span></div>
        <div><p class="big">${timeOf(n.start)}</p><p class="strong" style="font-size:18px">${esc(n.clientName)}</p><p class="soft">${esc(n.serviceName)} · até ${timeOf(n.end)} · ${priceLabel(n.price)}</p></div>
        ${n.notes ? `<div class="notice plain">${icon('note')}<span>${esc(n.notes)}</span></div>` : ''}
        <div class="actions" data-next>${mainActions(n)}${n.clientPhone ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(greet(n))}">${icon('whatsapp')} WhatsApp</a>` : ''}<button class="btn" data-appt="${esc(n.id)}">Detalhes</button></div></article>` : `<div class="card">${empty('calendar', 'Nenhum atendimento marcado pela frente.')}</div>`}
      ${d.pending.length ? `<div class="card"><div class="head"><h2>${plural(d.pending.length, 'atendimento')} para dar baixa</h2></div><ul>${d.pending.map((b) => `<li class="row"><span class="grow"><span class="title">${esc(b.clientName)}</span><span class="small soft">${date.near(dayOf(b.start))}, ${timeOf(b.start)} · ${esc(b.serviceName)}</span></span><button class="btn" data-close-appt="${esc(b.id)}">Concluir</button><button class="icon-btn" data-appt="${esc(b.id)}" aria-label="Outras opções">${icon('more')}</button></li>`).join('')}</ul></div>` : ''}
      ${rest.length ? `<section class="card"><div class="head"><h2>Depois</h2><a class="link" href="#/agenda">Ver agenda</a></div><ul>${rest.map((b, i) => `${i === 0 || dayOf(rest[i - 1].start) !== dayOf(b.start) ? `<li class="row small muted" style="min-height:36px;padding-block:6px">${date.near(dayOf(b.start))}</li>` : ''}<li>${row(b)}</li>`).join('')}</ul></section>` : ''}</div>`;
    const page = $('.page', box);
    bindAppts(page, (id) => all.find((b) => b.id === id), reload);
    page.addEventListener('click', (e) => {
      const c = e.target.closest('[data-close-appt]'), a = e.target.closest('[data-next] [data-do]');
      const run = (btn, b, status) => busy(btn, async () => { try { await setStatus(b, status); toast(status === 'completed' ? 'Atendimento concluído.' : 'Falta registrada.'); await next.load(el); } catch (err) { fail(err); } });
      if (c) run(c, all.find((b) => b.id === c.dataset.closeAppt), 'completed');
      if (a) run(a, n, a.dataset.do);
    });
  },
  refresh() { next.load($('#view')).catch(() => {}); },
};

/* ── Agenda ── */
let day = null, data = null;
const agenda = {
  async render(el) {
    day ||= todayKey();
    const week = Array.from({ length: 7 }, (_, i) => addDays(monday(day), i));
    el.innerHTML = `<div class="narrow page"><div class="page-head" style="margin:0"><h1>Minha agenda</h1><button class="btn" data-new>${icon('ban')} Bloquear</button></div>
      <div class="toolbar"><div class="when"><button class="icon-btn" data-go="-7" aria-label="Semana anterior">${icon('left')}</button><label class="pick-date">${date.month(day)}<input type="date" value="${day}" aria-label="Escolher data" /></label><button class="icon-btn" data-go="7" aria-label="Próxima semana">${icon('right')}</button></div>${day === todayKey() ? '' : '<button class="btn" data-today>Hoje</button>'}</div>
      <div class="strip">${week.map((k) => `<button class="day ${k === todayKey() ? 'today' : ''}" data-day="${k}" aria-pressed="${k === day}" aria-label="${date.long(k)}"><small>${date.wd(k)}</small><b>${date.num(k)}</b></button>`).join('')}</div>
      <h2>${date.long(day)}</h2><div id="list">${loading(3)}</div></div>`;
    const set = (k) => { day = k; agenda.render(el).catch(fail); };
    el.onclick = (e) => {
      const g = e.target.closest('[data-go]'), k = e.target.closest('[data-day]'), a = e.target.closest('[data-appt]'), x = e.target.closest('[data-block]');
      if (g) set(addDays(day, Number(g.dataset.go)));
      if (k) set(k.dataset.day);
      if (e.target.closest('[data-today]')) set(todayKey());
      if (e.target.closest('[data-new]')) blockSheet({ day, pros: [{ id: T.me.proId, name: T.me.name }], onChange: agenda.refresh });
      if (a) detail(data.bookings.find((b) => b.id === a.dataset.appt), { onChange: agenda.refresh });
      if (x) unblock(data.blocks.find((b) => b.id === x.dataset.block), agenda.refresh);
    };
    $('input[type=date]', el).onchange = (e) => { if (e.target.value) set(e.target.value); };
    swipe($('#list', el), { left: () => set(addDays(day, 1)), right: () => set(addDays(day, -1)) });
    await agenda.load();
  },
  async load() {
    const want = day;
    data = await api(`agenda?date=${want}`);
    const box = $('#list');
    if (!box || want !== day) return;
    const off = data.timeOff[0];
    box.innerHTML = `${off ? `<div class="notice plain">${icon('info')}<span>Você está ausente neste dia${off.reason ? ` (${esc(off.reason)})` : ''}.</span></div>` : ''}${dayList(data, day, {}) || (off ? '' : `<div class="card">${empty('calendar', 'Nenhum atendimento neste dia.')}</div>`)}`;
  },
  refresh() { agenda.load().catch(fail); },
};

/* ── Histórico ── */
const history = {
  async render(el) {
    el.innerHTML = `<div class="narrow page"><div class="page-head" style="margin:0"><h1>Histórico</h1></div><div id="body">${loading(4)}</div></div>`;
    let items = [];
    const load = async () => {
      const r = await api(`my/history?offset=${items.length}`), box = $('#body', el);
      if (!box) return;
      items = [...items, ...r.items];
      let last = '';
      box.innerHTML = items.length ? `<div class="card"><ul>${items.map((b) => { const k = dayOf(b.start), h = k === last ? '' : `<li class="row small muted" style="min-height:36px;padding-block:6px">${date.near(k)}</li>`; last = k; return `${h}<li>${row(b)}</li>`; }).join('')}</ul></div>${items.length < r.total ? '<button class="btn block" data-more style="margin-top:16px">Mostrar mais</button>' : ''}` : `<div class="card">${empty('clock', 'Seus atendimentos realizados aparecem aqui.')}</div>`;
      $('[data-more]', box)?.addEventListener('click', (e) => busy(e.currentTarget, () => load().catch(fail)));
    };
    $('#body', el).addEventListener('click', (e) => { const b = e.target.closest('[data-appt]'); if (b) detail(items.find((x) => x.id === b.dataset.appt), { onChange: () => history.render(el) }); });
    await load();
  },
};

/* ── Comissões ── */
let month = null;
const commissions = {
  async render(el) {
    month ||= `${todayKey().slice(0, 7)}-01`;
    const now = month.slice(0, 7) === todayKey().slice(0, 7);
    el.innerHTML = `<div class="narrow page"><div class="page-head" style="margin:0"><h1>Minhas comissões</h1></div>
      <div class="toolbar"><div class="when"><button class="icon-btn" data-m="-1" aria-label="Mês anterior">${icon('left')}</button><span class="pick-date">${date.month(month)}</span><button class="icon-btn" data-m="1" aria-label="Próximo mês" ${now ? 'disabled style="opacity:.3"' : ''}>${icon('right')}</button></div></div><div id="body">${loading(3)}</div></div>`;
    el.onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) { month = addMonths(month, Number(b.dataset.m)); commissions.render(el).catch(fail); } };
    const d = await api(`my/commissions?date=${month}`), box = $('#body', el);
    if (!box) return;
    box.innerHTML = `<div class="page"><div class="split"><div class="card amount"><span class="soft small">Comissão realizada</span><b>${money(d.realized)}</b><span class="small muted">${plural(d.count, 'atendimento')} · ${money(d.services)} em serviços</span></div>
      ${now ? `<div class="card amount dashed"><span class="soft small">Ainda previsto neste mês</span><b class="soft">${money(d.forecast)}</b><span class="small muted">${plural(d.forecastCount, 'horário marcado', 'horários marcados')}</span></div>` : ''}</div>
      ${d.open ? `<div class="notice warn">${icon('info')}<span class="grow">${plural(d.open, 'atendimento')} sem baixa não ${d.open === 1 ? 'entrou' : 'entraram'} na conta. <a href="#/proximos">Dar baixa</a></span></div>` : ''}
      ${d.items.length ? `<div class="card"><ul>${d.items.map((i) => `<li class="row"><span class="grow"><span class="title">${esc(i.serviceName)}</span><span class="small soft">${date.short(dayOf(i.start))} · ${esc(first(i.clientName))} · ${i.pct}% de ${money(i.price)}</span></span><span class="strong num">${money(i.value)}</span></li>`).join('')}</ul></div>` : `<div class="card">${empty('percent', 'Nenhuma comissão neste mês.')}</div>`}</div>`;
  },
};

start({
  area: 'equipe', groups: ['a'], home: { route: 'proximos', account: 'perfil' },
  routes: {
    agenda: { view: agenda, label: 'Minha agenda', short: 'Agenda', icon: 'calendar', group: 'a', bottom: true },
    proximos: { view: next, label: 'Próximos atendimentos', short: 'Próximos', icon: 'clock', group: 'a', bottom: true },
    historico: { view: history, label: 'Histórico', icon: 'list', group: 'a', bottom: true },
    comissoes: { view: commissions, label: 'Minhas comissões', short: 'Comissões', icon: 'percent', group: 'a', bottom: true },
    perfil: { view: account, label: 'Perfil', icon: 'user', bottom: true },
  },
});
