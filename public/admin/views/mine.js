// Colaborador sem acesso à agenda geral: o próprio dia, o próprio histórico e as próprias comissões.
import { addMonths, date, dayOf, esc, first, money, plural, priceLabel, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { orderTag } from '../../shared/order.js';
import { $, busy, empty, fail, loading, toast } from '../../shared/ui.js';
import { detail, greet, mainActions, row, setStatus } from '../appointments.js';
import { api } from '../session.js';
import { reschedule } from './booking-form.js';

const dayHead = (list, i) => (i === 0 || dayOf(list[i - 1].start) !== dayOf(list[i].start) ? `<li class="day-head">${date.near(dayOf(list[i].start))}</li>` : '');
const bindAppts = (el, find, onChange) => el.addEventListener('click', (e) => { const b = e.target.closest('[data-appt]'); if (b) detail(find(b.dataset.appt), { onChange, extra: { reschedule: (x) => reschedule(x, onChange) } }); });

/* ── Início ── */
export const today = {
  async render(el) {
    el.innerHTML = `<div class="narrow page"><div class="page-head"><div><h1>Início</h1><p class="small muted">${date.long(todayKey())}</p></div></div><div id="body">${loading(3)}</div></div>`;
    await today.load(el);
  },
  async load(el) {
    const d = await api('my/day'), box = $('#body', el);
    if (!box) return;
    const [n, ...rest] = d.next, reload = () => today.load(el).catch(fail), all = [...d.next, ...d.pending], live = n && n.start <= Date.now();
    box.innerHTML = `<div class="page">
      ${n ? `<article class="card pad stack next-up"><div class="between"><span class="small strong">${live ? 'Em atendimento' : 'Próximo atendimento'}</span><span class="small muted">${date.near(dayOf(n.start))}</span></div>
        <div class="who"><b class="num">${timeOf(n.start)}</b><div class="grow"><p class="strong">${esc(n.clientName)}</p><p class="small soft">${esc(n.serviceName)} · até ${timeOf(n.end)} · ${priceLabel(n.price)}</p></div></div>
        ${orderTag(n.items)}
        ${n.notes ? `<p class="small soft">${icon('note')} ${esc(n.notes)}</p>` : ''}
        <div class="actions" data-next>${mainActions(n)}${n.clientPhone && n.status === 'confirmed' ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(greet(n))}">${icon('whatsapp')} WhatsApp</a>` : ''}<button class="btn" data-appt="${esc(n.id)}">Detalhes</button></div></article>` : `<div class="card">${empty('calendar', 'Nenhum atendimento marcado.')}</div>`}
      ${d.pending.length ? `<section><h2>Falta dar baixa</h2><ul class="card">${d.pending.map((b) => `<li class="row"><span class="grow"><span class="title">${esc(b.clientName)}</span><span class="small soft">${date.near(dayOf(b.start))}, ${timeOf(b.start)} · ${esc(b.serviceName)}</span></span><button class="btn" data-close-appt="${esc(b.id)}">Concluir</button><button class="icon-btn" data-appt="${esc(b.id)}" aria-label="Outras opções">${icon('more')}</button></li>`).join('')}</ul></section>` : ''}
      ${rest.length ? `<section><h2>Depois</h2><ul class="card">${rest.map((b, i) => `${dayHead(rest, i)}<li>${row(b)}</li>`).join('')}</ul></section>` : ''}</div>`;
    const page = $('.page', box);
    bindAppts(page, (id) => all.find((b) => b.id === id), reload);
    page.addEventListener('click', (e) => {
      const c = e.target.closest('[data-close-appt]'), a = e.target.closest('[data-next] [data-do]');
      const run = (btn, b, status) => busy(btn, async () => { try { await setStatus(b, status); toast(status === 'completed' ? 'Atendimento concluído.' : 'Falta registrada.'); await today.load(el); } catch (err) { fail(err); } });
      if (c) run(c, all.find((b) => b.id === c.dataset.closeAppt), 'completed');
      if (a) run(a, n, a.dataset.do);
    });
  },
  refresh() { today.load($('#view')).catch(() => {}); },
};

/* ── Histórico ── */
export const history = {
  async render(el) {
    el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Histórico</h1></div><div id="body">${loading(4)}</div></div>`;
    let items = [];
    const load = async () => {
      const r = await api(`my/history?offset=${items.length}`), box = $('#body', el);
      if (!box) return;
      items = [...items, ...r.items];
      box.innerHTML = items.length ? `<ul class="card">${items.map((b, i) => `${dayHead(items, i)}<li>${row(b)}</li>`).join('')}</ul>${items.length < r.total ? '<button class="btn block" data-more style="margin-top:16px">Mostrar mais</button>' : ''}` : `<div class="card">${empty('clock', 'Seus atendimentos realizados aparecem aqui.')}</div>`;
      $('[data-more]', box)?.addEventListener('click', (e) => busy(e.currentTarget, () => load().catch(fail)));
    };
    $('#body', el).addEventListener('click', (e) => { const b = e.target.closest('[data-appt]'); if (b) detail(items.find((x) => x.id === b.dataset.appt), { onChange: () => history.render(el) }); });
    await load();
  },
};

/* ── Comissões ── */
let month = null;
export const commissions = {
  async render(el) {
    month ||= `${todayKey().slice(0, 7)}-01`;
    const now = month.slice(0, 7) === todayKey().slice(0, 7);
    el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Comissões</h1></div>
      <div class="toolbar"><div class="when"><button class="icon-btn" data-m="-1" aria-label="Mês anterior">${icon('left')}</button><span class="pick-date">${date.month(month)}</span><button class="icon-btn" data-m="1" aria-label="Próximo mês" ${now ? 'disabled style="opacity:.3"' : ''}>${icon('right')}</button></div></div><div id="body">${loading(3)}</div></div>`;
    el.onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) { month = addMonths(month, Number(b.dataset.m)); commissions.render(el).catch(fail); } };
    const d = await api(`my/commissions?date=${month}`), box = $('#body', el);
    if (!box) return;
    box.innerHTML = `<div class="page"><div class="stats"><div class="stat amount"><span>Realizada</span><b>${money(d.realized)}</b><span class="muted">${plural(d.count, 'atendimento')}, ${money(d.services)} em serviços</span></div>
      ${now ? `<div class="stat"><span>Prevista</span><b class="soft">${money(d.forecast)}</b><span class="muted">${plural(d.forecastCount, 'horário marcado', 'horários marcados')}</span></div>` : ''}</div>
      ${d.open ? `<div class="notice warn">${icon('info')}<span class="grow">${plural(d.open, 'atendimento')} sem baixa não ${d.open === 1 ? 'entrou' : 'entraram'} na conta. <a href="#/inicio">Dar baixa</a></span></div>` : ''}
      ${d.items.length ? `<ul class="card">${d.items.map((i) => `<li class="row"><span class="grow"><span class="title">${esc(i.serviceName)}</span><span class="small soft">${date.short(dayOf(i.start))} · ${esc(first(i.clientName))} · ${i.pct}% de ${money(i.price)}</span></span><span class="strong num">${money(i.value)}</span></li>`).join('')}</ul>` : `<div class="card">${empty('percent', 'Nenhuma comissão neste mês.')}</div>`}</div>`;
  },
};
