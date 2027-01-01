// Agenda: dia (padrão) ou semana, com filtros por colaborador e serviço.
// Celular: lista do dia em ordem. Computador: colunas por colaborador no dia; sete colunas na semana.
import { addDays, date, dayOf, esc, first, monday, plural, timeOf, todayKey, toMin, weekday } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { orderTag } from '../../shared/order.js';
import { $, avatar, empty, fail, loading, onSeg, seg, swipe } from '../../shared/ui.js';
import { blockSheet, dayList, detail, mark, unblock } from '../appointments.js';
import { contact } from '../contact.js';
import { api, can, T } from '../session.js';
import { newBooking, reschedule } from './booking-form.js';

const A = { day: null, mode: 'day', pro: '', service: '', cancelled: false, data: null, seq: 0 };
const wide = matchMedia('(min-width: 1024px)');

/** Quem só vê a própria agenda conclui, remarca, cancela e bloqueia o que é dele; marcar é da recepção para cima. */
const all = () => can('agenda.all'), edits = () => can('clients.edit');
export const openAppt = (b, onChange) => detail(b, {
  onChange, extra: !edits() ? { reschedule: (x) => reschedule(x, onChange) } : {
    client: true, reschedule: (x) => reschedule(x, onChange),
    remind: (x, s) => { s.close(true); contact({ clientId: x.customerId, reason: 'confirmation', bookingId: x.id, onDone: onChange }); },
  },
});

export async function render(el) {
  A.day ||= todayKey();
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday(A.day), i)), today = todayKey();
  const label = A.mode === 'week' ? `${date.num(week[0])} ${week[0].slice(0, 7) === week[6].slice(0, 7) ? '' : `${date.mon(week[0])} `}a ${date.num(week[6])} ${date.mon(week[6])}` : date.near(A.day);
  const opts = (list, cur, all) => `<option value="">${all}</option>${list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  el.innerHTML = `<div class="page tight has-fab">
    <div class="page-head"><h1>Agenda</h1><div class="cluster">${A.day === today ? '' : '<button class="btn only-sm" data-today>Hoje</button>'}<button class="btn" data-block-new>${icon('ban')} Bloquear</button></div></div>
    <div class="toolbar"><div class="when"><button class="icon-btn" data-go="-1" aria-label="Anterior">${icon('left')}</button><button class="btn hide-sm" data-today ${A.day === today ? 'disabled' : ''}>Hoje</button><label class="pick-date">${label}<input type="date" value="${A.day}" aria-label="Escolher data" /></label><button class="icon-btn" data-go="1" aria-label="Próximo">${icon('right')}</button></div>${seg('mode', [['day', 'Dia'], ['week', 'Semana']], A.mode)}
      ${all() ? `<div class="cluster filters"><select class="input grow" id="fp" aria-label="Filtrar por colaborador">${opts(T.cat.pros.filter((p) => p.active || p.id === A.pro), A.pro, 'Colaborador')}</select><select class="input grow" id="fs" aria-label="Filtrar por serviço">${opts(T.cat.services, A.service, 'Serviço')}</select></div>` : ''}</div>
    ${A.mode === 'day' ? `<div class="strip">${week.map((k) => `<button class="day ${k === today ? 'today' : ''}" data-day="${k}" aria-pressed="${k === A.day}" aria-label="${date.long(k)}"><small>${date.wd(k)}</small><b>${date.num(k)}</b></button>`).join('')}</div>` : ''}
    <div id="body">${loading(4)}</div></div>${edits() ? `<button class="fab" data-new aria-label="Novo agendamento">${icon('plus')}</button>` : ''}`;
  const again = () => render(el).catch(fail), step = A.mode === 'week' ? 7 : 1;
  onSeg(el, 'mode', (v) => { A.mode = v; again(); });
  if (all()) { $('#fp', el).onchange = (e) => { A.pro = e.target.value; load(); }; $('#fs', el).onchange = (e) => { A.service = e.target.value; load(); }; }
  $('input[type=date]', el).onchange = (e) => { if (e.target.value) { A.day = e.target.value; again(); } };
  el.onclick = (e) => {
    const hit = (s) => e.target.closest(`[data-${s}]`);
    if (hit('go')) { A.day = addDays(A.day, step * Number(hit('go').dataset.go)); again(); }
    if (hit('today')) { A.day = today; again(); }
    if (hit('day')) { A.day = hit('day').dataset.day; A.mode = 'day'; again(); }
    if (hit('new')) create();
    if (hit('block-new')) blockSheet({ day: A.day, proId: A.pro, pros: all() ? T.cat.pros.filter((p) => p.active) : [{ id: T.me.proId, name: T.me.name }], onChange: refresh });
    if (hit('appt')) openAppt(A.data.bookings.find((b) => b.id === hit('appt').dataset.appt), refresh);
    if (hit('block')) unblock(A.data.blocks.find((b) => b.id === hit('block').dataset.block), refresh);
    if (hit('cancelled')) { A.cancelled = !A.cancelled; draw(); }
  };
  if (A.mode === 'day') swipe($('#body', el), { left: () => { A.day = addDays(A.day, 1); again(); }, right: () => { A.day = addDays(A.day, -1); again(); } });
  await load();
}
export const refresh = () => load().catch(fail);
/** Agendar a partir daqui já leva o dia e os filtros escolhidos. */
export const create = () => { const today = todayKey(); newBooking({ day: !A.day || A.day < today ? today : A.day, proId: A.pro || null, serviceId: A.service || null, onDone: refresh }); };
wide.addEventListener('change', () => { if (A.data && $('#body') && $('.strip, .toolbar')) draw(); });

async function load() {
  const mine = ++A.seq, q = new URLSearchParams({ date: A.mode === 'week' ? monday(A.day) : A.day, days: A.mode === 'week' ? 7 : 1 });
  if (A.pro) q.set('pro', A.pro);
  if (A.service) q.set('service', A.service);
  const data = await api(`agenda?${q}`);
  if (mine !== A.seq || !$('.toolbar')) return;
  A.data = data;
  draw();
}

function draw() {
  const d = A.data, box = $('#body'), top = $('.grid-day', box)?.scrollTop;
  const gone = d.bookings.filter((b) => b.status === 'cancelled').length, live = d.bookings.length - gone;
  const off = A.mode === 'day' ? d.timeOff.map((t) => `${first(T.cat.pros.find((p) => p.id === t.proId)?.name)}${t.reason ? ` (${t.reason})` : ''}`) : [];
  const foot = `<div class="between small muted" style="flex-wrap:wrap;margin-top:12px"><span>${plural(live, 'atendimento')}${off.length ? ` · Ausente: ${esc(off.join(', '))}` : ''}</span>${gone ? `<button class="link" data-cancelled>${A.cancelled ? 'Ocultar' : 'Mostrar'} ${plural(gone, 'cancelado')}</button>` : ''}</div>`;
  const opts = { showPro: all() && !A.pro, cancelled: A.cancelled };
  if (A.mode === 'week') box.innerHTML = (wide.matches ? weekGrid(d) : weekList(d, opts)) + foot;
  else if (wide.matches && d.pros.length) { box.innerHTML = dayGrid(d) + foot; const g = $('.grid-day', box); g.scrollTop = top ?? Math.max(0, ($('.now-line', g)?.offsetTop || $('.ev', g)?.offsetTop || 0) - 120); } else box.innerHTML = (dayList(d, A.day, opts) || `<div class="card">${empty('calendar', 'Nenhum atendimento neste dia.')}</div>`) + foot;
}

const HOUR = 72;
function dayGrid(d) {
  const wd = weekday(A.day), shown = d.bookings.filter((b) => A.cancelled || b.status !== 'cancelled');
  const mins = (ms) => toMin(timeOf(ms)), open = d.pros.map((p) => p.hours[wd]).filter(Boolean);
  const from = Math.floor(Math.min(...open.map((h) => toMin(h[0])), ...shown.map((b) => mins(b.start)), 540) / 60), to = Math.ceil(Math.max(...open.map((h) => toMin(h[1])), ...shown.map((b) => mins(b.end)), 1080) / 60);
  const y = (m) => ((m - from * 60) / 60) * HOUR, H = (to - from) * HOUR;
  const shade = (a, b, t = '') => (b > a ? `<div class="off" style="top:${y(a)}px;height:${y(b) - y(a)}px">${t}</div>` : '');
  const col = (p) => {
    const h = p.hours[wd], away = d.timeOff.some((t) => t.proId === p.id);
    const bg = !h || away ? shade(from * 60, to * 60, away ? 'Ausente' : 'Não atende') : shade(from * 60, toMin(h[0])) + shade(toMin(h[1]), to * 60) + p.breaks.map(([a, b]) => shade(toMin(a), toMin(b), 'Intervalo')).join('');
    const ev = shown.filter((b) => b.proId === p.id).map((b) => { const ht = Math.max(24, y(mins(b.start) + (b.end - b.start) / 60000) - y(mins(b.start)) - 3), [st, label] = mark(b); return `<button class="ev ${st}" ${label ? `title="${label}"` : ''} data-appt="${esc(b.id)}" style="top:${y(mins(b.start)) + 1}px;height:${ht}px"><b>${timeOf(b.start)} ${esc(b.clientName)}${b.items?.length && b.status !== 'cancelled' && ht <= 62 ? ` ${orderTag(b.items)}` : ''}</b>${ht > 40 ? `<span>${label ? `<span class="st">${label}</span> · ` : ''}${esc(b.serviceName)}</span>` : label ? `<span class="sr">${label}</span>` : ''}${b.status === 'cancelled' || ht <= 62 ? '' : orderTag(b.items)}</button>`; }).join('');
    const bl = d.blocks.filter((x) => x.proId === p.id).map((x) => { const a = Math.max(from * 60, mins(x.start)); return `<button class="ev block" data-block="${esc(x.id)}" style="top:${y(a) + 1}px;height:${Math.max(24, Math.min(H, ((x.end - x.start) / 3600_000) * HOUR) - 3)}px"><b>Bloqueado</b>${x.reason ? `<span>${esc(x.reason)}</span>` : ''}</button>`; }).join('');
    const n = mins(Date.now());
    return `<div class="col" style="height:${H}px;--hour:${HOUR}px">${bg}${ev}${bl}${A.day === todayKey() && n > from * 60 && n < to * 60 ? `<div class="now-line" style="top:${y(n)}px"></div>` : ''}</div>`;
  };
  return `<div class="card grid-day" style="grid-template-columns:56px repeat(${d.pros.length}, minmax(150px, 1fr))"><div class="corner"></div>${d.pros.map((p) => `<div class="who">${avatar(p, 'sm')}${esc(first(p.name))}</div>`).join('')}
    <div class="hours" style="height:${H}px">${Array.from({ length: to - from }, (_, i) => (i ? `<span style="top:${i * HOUR}px">${String(from + i).padStart(2, '0')}:00</span>` : '')).join('')}</div>${d.pros.map(col).join('')}</div>`;
}
const weekDays = (d) => Array.from({ length: 7 }, (_, i) => { const k = addDays(d.date, i); return [k, d.bookings.filter((b) => dayOf(b.start) === k && (A.cancelled || b.status !== 'cancelled'))]; });
const weekGrid = (d) => `<div class="week">${weekDays(d).map(([k, list]) => `<div class="wday ${k === todayKey() ? 'today' : ''}"><button class="whead" data-day="${k}"><span>${date.wd(k)} ${date.num(k)}</span><span class="small muted">${list.length || ''}</span></button>${list.map((b) => `<button class="wev ${mark(b)[0]}" data-appt="${esc(b.id)}"><span class="soft num">${timeOf(b.start)}${A.pro || !all() ? '' : ` · ${esc(first(T.cat.pros.find((p) => p.id === b.proId)?.name))}`}</span><b>${esc(b.clientName)}</b><span class="soft">${esc(b.serviceName)}</span>${b.status === 'cancelled' ? '' : orderTag(b.items)}${mark(b)[1] ? `<span class="tag ${{ late: 'warn', no_show: 'warn', completed: 'ok', cancelled: '' }[mark(b)[0]]}">${mark(b)[1]}</span>` : ''}</button>`).join('')}</div>`).join('')}</div>`;
const weekList = (d, o) => { const h = weekDays(d).filter(([, l]) => l.length).map(([k]) => `<section class="stack tight"><h2>${date.near(k)}</h2>${dayList(d, k, o)}</section>`).join(''); return h ? `<div class="stack">${h}</div>` : `<div class="card">${empty('calendar', 'Nenhum atendimento nesta semana.')}</div>`; };
