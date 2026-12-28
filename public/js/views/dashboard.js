// Painel da equipe: métricas que reagem aos dados, projeção pela semana anterior,
// agenda semanal, próximos atendimentos e comissões. Os blocos são personalizáveis por usuário.
import { api } from '../api.js';
import { icon } from '../icons.js';
import { $, app, avatar, closeModal, debounce, delta, isAdmin, openModal, pct, proById, serviceById, state, toast } from '../ui.js';
import {
  addDays, dayKey, duration, esc, longDate, minutesOfDay, money, monthYear, sameDay, shortDate, startOfWeek, timeOf, toMin, weekdayLong, weekdayShort, zdate, znow,
} from '../utils.js';

const WIDGETS = {
  kpis: 'Indicadores',
  chart: 'Receita × semana anterior e projeção',
  week: 'Agenda da semana',
  upcoming: 'Próximos atendimentos',
  commissions: 'Comissões',
};
const DEFAULT_ORDER = Object.keys(WIDGETS);
const HOUR_H = 52;

const D = { scope: null, weekStart: startOfWeek(znow()), data: null, loading: false, seq: 0 };
let view = null;

const prefs = () => {
  const p = state.me?.prefs?.dashboard || {};
  const order = [...(p.order || []).filter((k) => WIDGETS[k]), ...DEFAULT_ORDER.filter((k) => !(p.order || []).includes(k))];
  return { order, hidden: new Set(p.hidden || []) };
};

export function render(el) {
  view = el;
  if (state.me.role === 'professional') D.scope = state.me.proId;
  else if (!D.scope) D.scope = 'all';
  const single = D.scope !== 'all' && proById(D.scope);
  if (single) { state.mode = single.category; app.applyTheme(); }

  el.innerHTML = `
    <section class="dash-head">
      <div>
        <span class="eyebrow">${icon('grid')} Painel ${state.me.role === 'admin' ? 'do estúdio' : 'do profissional'}</span>
        <h1>Olá, ${esc(state.me.name.split(' ')[0])}</h1>
        <p class="muted" id="dash-sub">${single ? esc(single.name) : 'Todos os profissionais'} · semana de ${shortDate(D.weekStart)} a ${shortDate(addDays(D.weekStart, 6))}</p>
      </div>
      <div class="dash-tools">
        ${isAdmin() ? `<div class="pro-switch" role="tablist">
          <button class="pro-chip ${D.scope === 'all' ? 'active' : ''}" data-action="dash-scope" data-id="all">${icon('users')}<span>Todos</span></button>
          ${state.catalog.professionals.map((p) => `
            <button class="pro-chip ${p.id === D.scope ? 'active' : ''}" data-action="dash-scope" data-id="${esc(p.id)}" title="${esc(p.name)}">
              ${avatar(p, 'xs')}<span>${esc(p.name.split(' ')[0])}</span><span class="cat-dot ${p.category}"></span>
            </button>`).join('')}
        </div>` : ''}
        <div class="week-nav">
          <button class="icon-btn" data-action="week-prev" aria-label="Semana anterior">${icon('left')}</button>
          <button class="btn btn--ghost sm" data-action="week-today">Esta semana</button>
          <button class="icon-btn" data-action="week-next" aria-label="Próxima semana">${icon('right')}</button>
          <button class="btn btn--ghost sm" data-action="customize">${icon('sliders')} Personalizar</button>
        </div>
      </div>
    </section>
    <div id="dash-body" class="dash-widgets">${D.data ? widgets() : skeleton()}</div>`;
  load();
}

export const refresh = debounce(() => { if (state.route === 'painel') load(true); }, 300);

async function load(silent = false) {
  const seq = ++D.seq;
  D.loading = true;
  try {
    const q = new URLSearchParams({ week: dayKey(D.weekStart), pro: D.scope });
    const data = await api(`/api/dashboard?${q}`);
    if (seq !== D.seq || state.route !== 'painel') return;
    D.data = data;
    $('#dash-body').innerHTML = widgets();
    if (!silent) scrollWeekToNow();
  } catch (err) {
    if (seq === D.seq) toast(err.message, 'err');
  } finally {
    D.loading = false;
  }
}

function skeleton() {
  return `<section class="kpis">${Array.from({ length: 6 }, () => '<div class="card kpi"><span class="sk sk-line w60"></span><span class="sk sk-big"></span></div>').join('')}</section>
    <div class="card chart-card"><span class="sk" style="height:220px"></span></div>`;
}

function widgets() {
  const { order, hidden } = prefs();
  const visible = order.filter((k) => !hidden.has(k));
  const out = [];
  for (let i = 0; i < visible.length; i++) {
    const k = visible[i], n = visible[i + 1];
    if ((k === 'week' && n === 'upcoming') || (k === 'upcoming' && n === 'week')) {
      out.push(`<div class="dash-pair">${block('week')}${block('upcoming')}</div>`);
      i++;
    } else out.push(block(k, true));
  }
  return out.join('') || `<div class="card empty big">${icon('sliders')}<p>Todos os blocos estão ocultos.</p><button class="btn btn--ghost" data-action="customize">Personalizar painel</button></div>`;
}

function block(k, alone = false) {
  if (k === 'kpis') return kpis();
  if (k === 'chart') return chart();
  if (k === 'week') return weekBlock();
  if (k === 'upcoming') return upcoming(alone);
  if (k === 'commissions') return commissions();
  return '';
}

/* ───────────── Indicadores ───────────── */
function kpis() {
  const t = D.data.totals;
  const own = state.me.role === 'professional';
  const card = (ico, label, value, sub) => `<div class="card kpi"><span class="kpi-label">${icon(ico)} ${label}</span><span class="kpi-value">${value}</span><span class="kpi-sub">${sub}</span></div>`;
  return `<section class="kpis">
    ${card('wallet', 'Receita agendada', money0(t.revenue), `${delta(t.revenueDelta)} vs ${money0(t.prevRevenue)} na anterior`)}
    ${card('trend-up', 'Projeção da semana', money0(t.projected), `${delta(t.projectedDelta)} sobre a semana anterior`)}
    ${card('user', 'Atendimentos', t.count, `${t.prevCount} na anterior${t.todayCount !== null ? ` · <b>${t.todayCount}</b> hoje` : ''}`)}
    <div class="card kpi">
      <span class="kpi-label">${icon('gauge')} Ocupação</span>
      <span class="kpi-value">${Math.round(t.occupancy * 100)}<small>%</small></span>
      <span class="meter" title="Semana anterior: ${pct(t.prevOccupancy)}"><i style="width:${Math.min(100, t.occupancy * 100)}%"></i><b style="left:${Math.min(100, t.prevOccupancy * 100)}%"></b></span>
      <span class="kpi-sub">marcador = semana anterior (${pct(t.prevOccupancy)})</span>
    </div>
    ${card('tag', 'Ticket médio', money0(t.ticket), 'por atendimento na semana')}
    ${card('percent', own ? 'Sua comissão' : 'Comissões a pagar', money0(t.commission), own ? 'pelos atendimentos da semana' : `casa fica com ${money0(t.revenue - t.commission)}`)}
  </section>`;
}

const money0 = (v) => (v ? money(Math.round(v)) : 'R$ 0');
const short = (v) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1).replace('.', ',')} mil` : String(Math.round(v)));

/* ───────────── Gráfico ───────────── */
function chart() {
  const days = D.data.days;
  const max = Math.max(1, ...days.map((d) => Math.max(d.prevRevenue, d.projected)));
  const t = D.data.totals;
  return `<section class="card chart-card">
    <header class="card-head">
      <div><h2>Receita por dia</h2><p class="muted">Projeção: dias que já passaram contam o realizado; nos próximos, vale o maior entre o já agendado e o mesmo dia da semana anterior.</p></div>
      <div class="chart-total"><small>Projeção</small><b>${money0(t.projected)}</b>${delta(t.projectedDelta)}</div>
    </header>
    <div class="bars" role="img" aria-label="Receita por dia comparada à semana anterior">
      ${days.map((d) => {
        const date = new Date(`${d.date}T00:00:00`);
        const extra = Math.max(0, d.projected - d.revenue);
        const tip = `${weekdayLong(date)}: agendado ${money0(d.revenue)}${extra ? ` + projetado ${money0(extra)}` : ''} · semana anterior ${money0(d.prevRevenue)}`;
        return `<div class="bar-col ${d.today ? 'today' : ''} ${d.past ? 'past' : ''}" title="${esc(tip)}">
          <span class="bar-val">${short(d.projected)}</span>
          <div class="bar-track">
            <span class="bar prev" style="height:${(d.prevRevenue / max) * 100}%"></span>
            <span class="bar stack">
              <span class="bar proj" style="height:${(extra / max) * 100}%"></span>
              <span class="bar now" style="height:${(d.revenue / max) * 100}%"></span>
            </span>
          </div>
          <span class="bar-day">${weekdayShort(date)} <small>${date.getDate()}</small></span>
        </div>`;
      }).join('')}
    </div>
    <p class="legend"><span><i class="lgd now"></i>Agendado / realizado</span><span><i class="lgd proj"></i>Projeção</span><span><i class="lgd prev"></i>Semana anterior</span></p>
  </section>`;
}

/* ───────────── Agenda semanal ───────────── */
function weekBlock() {
  const pro = D.scope !== 'all' && proById(D.scope);
  return `<section class="card week">
    <div class="week-head">
      <h2>${pro ? 'Agenda da semana' : 'Semana por profissional'} <span class="muted">${monthYear(D.weekStart)}</span></h2>
      <button class="icon-btn" data-action="refresh" aria-label="Atualizar" title="Atualizar">${icon('sync')}</button>
    </div>
    ${pro ? `<div class="week-scroll" id="week-scroll">${weekGrid(pro)}</div>` : teamGrid()}
  </section>`;
}

function teamGrid() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(D.weekStart, i));
  const appts = D.data.appointments;
  const now = znow();
  return `<div class="scroll"><table class="team-grid">
    <thead><tr><th>Profissional</th>${days.map((d) => `<th class="${sameDay(d, now) ? 'today' : ''}">${weekdayShort(d)} <b>${d.getDate()}</b></th>`).join('')}<th>Semana</th></tr></thead>
    <tbody>
      ${state.catalog.professionals.map((p) => {
        const mine = appts.filter((a) => a.proId === p.id);
        return `<tr>
          <td><button class="linklike plain" data-action="dash-scope" data-id="${esc(p.id)}">${avatar(p, 'xs')} ${esc(p.name)}</button></td>
          ${days.map((d) => {
            if (!p.hours[d.getDay()]) return '<td class="closed">—</td>';
            const list = mine.filter((a) => sameDay(zdate(a.start), d));
            const rev = list.reduce((s, a) => s + a.price, 0);
            return `<td class="${sameDay(d, now) ? 'today' : ''}"><b>${list.length}</b><small>${list.length ? money0(rev) : ''}</small></td>`;
          }).join('')}
          <td class="tot"><b>${mine.length}</b><small>${money0(mine.reduce((s, a) => s + a.price, 0))}</small></td>
        </tr>`;
      }).join('')}
    </tbody></table></div>`;
}

function gridRange(pro) {
  const hours = Object.values(pro.hours).filter(Boolean);
  return {
    startH: Math.floor(Math.min(...hours.map(([a]) => toMin(a))) / 60),
    endH: Math.ceil(Math.max(...hours.map(([, b]) => toMin(b))) / 60),
  };
}

function weekGrid(pro) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(D.weekStart, i));
  const { startH, endH } = gridRange(pro);
  const total = endH - startH;
  const now = znow();
  const items = [
    ...D.data.appointments.map((a) => ({ ...a, s: zdate(a.start), e: zdate(a.end) })),
    ...D.data.external.map((x, i) => ({ id: `ext-${i}`, external: true, title: x.title, s: zdate(x.start), e: zdate(x.end) })),
  ];
  const head = days.map((d) => `<div class="wg-day-head ${sameDay(d, now) ? 'today' : ''} ${pro.hours[d.getDay()] ? '' : 'closed'}"><span>${weekdayShort(d)}</span><b>${d.getDate()}</b></div>`).join('');
  const hoursCol = Array.from({ length: total }, (_, i) => `<span style="top:${i * HOUR_H}px">${String(startH + i).padStart(2, '0')}:00</span>`).join('');
  const cols = days.map((d) => {
    const h = pro.hours[d.getDay()];
    let shade = '';
    if (!h) shade = '<div class="wg-closed" style="top:0;height:100%"><span>Fechado</span></div>';
    else {
      const top = (toMin(h[0]) / 60 - startH) * HOUR_H, bottom = (toMin(h[1]) / 60 - startH) * HOUR_H;
      if (top > 0) shade += `<div class="wg-off" style="top:0;height:${top}px"></div>`;
      if (bottom < total * HOUR_H) shade += `<div class="wg-off" style="top:${bottom}px;height:${total * HOUR_H - bottom}px"></div>`;
      shade += pro.breaks.map(([a, b]) => `<div class="wg-break" style="top:${(toMin(a) / 60 - startH) * HOUR_H}px;height:${((toMin(b) - toMin(a)) / 60) * HOUR_H}px"><span>Intervalo</span></div>`).join('');
    }
    const events = items.filter((a) => sameDay(a.s, d)).map((a) => {
      const s = minutesOfDay(a.s), e = sameDay(a.e, d) ? minutesOfDay(a.e) : 24 * 60;
      const top = Math.max(0, (s / 60 - startH) * HOUR_H);
      const height = Math.max(22, ((e - s) / 60) * HOUR_H - 3);
      const compact = height < 44;
      return `<button class="ev ${a.external ? 'ev--ext' : ''} ${a.e < now ? 'ev--past' : ''} ${compact ? 'ev--compact' : ''}"
        style="top:${top}px;height:${height}px" ${a.external ? 'disabled title="Compromisso no Google Agenda"' : `data-action="open-appt" data-id="${esc(a.id)}"`}>
        <span class="ev-time">${timeOf(a.s)}</span><b>${esc(a.external ? a.title : a.clientName)}</b>
        ${compact ? '' : `<span class="ev-svc">${esc(a.external ? 'Google Agenda' : a.serviceName)}</span>`}
      </button>`;
    }).join('');
    const m = minutesOfDay(now) / 60;
    const line = sameDay(d, now) && m >= startH && m <= endH ? `<div class="now-line" style="top:${(m - startH) * HOUR_H}px"></div>` : '';
    return `<div class="wg-col ${sameDay(d, now) ? 'today' : ''}">${shade}${events}${line}</div>`;
  }).join('');
  return `<div class="wg" style="--rows:${total};--hour:${HOUR_H}px"><div class="wg-corner"></div>${head}<div class="wg-hours">${hoursCol}</div>${cols}</div>`;
}

function scrollWeekToNow() {
  const grid = $('#week-scroll');
  const pro = D.scope !== 'all' && proById(D.scope);
  if (!grid || !pro) return;
  const now = znow();
  const inWeek = now >= D.weekStart && now < addDays(D.weekStart, 7);
  grid.scrollTop = inWeek ? Math.max(0, (minutesOfDay(now) / 60 - gridRange(pro).startH - 1.5) * HOUR_H) : 0;
}

/* ───────────── Próximos ───────────── */
function upcoming(alone) {
  const list = D.data.upcoming;
  const now = znow();
  let last = '';
  return `<aside class="card upcoming ${alone ? 'alone' : ''}">
    <h3>Próximos atendimentos</h3>
    ${list.length ? `<ul class="up-list">${list.map((a) => {
      const s = zdate(a.start);
      const k = dayKey(s);
      const label = sameDay(s, now) ? 'Hoje' : sameDay(s, addDays(now, 1)) ? 'Amanhã' : longDate(s);
      const sep = k !== last ? `<li class="up-day">${label}</li>` : '';
      last = k;
      const live = a.start <= Date.now() && a.end > Date.now();
      const pro = proById(a.proId);
      return `${sep}<li><button class="up-item ${live ? 'live' : ''}" data-action="open-appt" data-id="${esc(a.id)}" data-src="upcoming">
        <span class="up-time"><b>${timeOf(s)}</b><small>${duration(Math.round((a.end - a.start) / 60000))}</small></span>
        <span class="up-main"><b>${esc(a.clientName)}</b><span class="muted">${esc(a.serviceName)}${D.scope === 'all' && pro ? ` · ${esc(pro.name.split(' ')[0])}` : ''}</span></span>
        ${live ? '<span class="live-tag">agora</span>' : `<span class="up-price">${money(a.price)}</span>`}
      </button></li>`;
    }).join('')}</ul>` : `<div class="empty">${icon('calendar')}<p>Nenhum atendimento futuro.</p></div>`}
  </aside>`;
}

/* ───────────── Comissões ───────────── */
function commissions() {
  const rows = D.data.commissions;
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  return `<section class="card table-card">
    <header class="card-head">
      <div><h2>Comissões da semana</h2><p class="muted">Calculadas sobre o valor de cada atendimento, pela tabela definida pelo administrador.</p></div>
      ${isAdmin() ? `<a class="btn btn--ghost sm" href="#admin" data-action="goto-commissions">${icon('percent')} Editar tabela</a>` : ''}
    </header>
    <div class="scroll"><table class="data">
      <thead><tr><th>Profissional</th><th class="num">Atend.</th><th class="num">Receita</th><th class="num">% efetivo</th><th class="num">Comissão</th><th class="num">Casa</th></tr></thead>
      <tbody>${rows.map((r) => {
        const p = proById(r.proId);
        return `<tr><td>${p ? avatar(p, 'xs') : ''} ${esc(r.name)}</td><td class="num">${r.count}</td><td class="num">${money0(r.revenue)}</td>
          <td class="num">${String(r.effectivePct).replace('.', ',')}%</td><td class="num strong">${money0(r.commission)}</td><td class="num">${money0(r.house)}</td></tr>`;
      }).join('')}</tbody>
      ${rows.length > 1 ? `<tfoot><tr><td>Total</td><td class="num">${sum('count')}</td><td class="num">${money0(sum('revenue'))}</td><td></td><td class="num strong">${money0(sum('commission'))}</td><td class="num">${money0(sum('house'))}</td></tr></tfoot>` : ''}
    </table></div>
  </section>`;
}

/* ───────────── Detalhe e personalização ───────────── */
function apptModal(a) {
  const pro = proById(a.proId);
  const svc = serviceById(a.serviceId);
  const s = zdate(a.start), e = zdate(a.end);
  const rows = [
    ['clock', 'Horário', `${weekdayLong(s)}, ${shortDate(s)} · ${timeOf(s)} – ${timeOf(e)}`],
    ['user', 'Profissional', pro ? esc(pro.name) : ''],
    ['phone', 'WhatsApp', a.clientPhone ? `<a href="https://wa.me/55${a.clientPhone.replace(/\D/g, '')}" target="_blank" rel="noopener">${esc(a.clientPhone)}</a>` : ''],
    ['mail', 'E-mail', esc(a.clientEmail || '')],
    ['pin', 'Local do corpo', esc(a.placement || '')],
    ['sparkle', 'Tamanho', esc(a.size || '')],
    ['wallet', 'Valor', money(a.price)],
    ['note', 'Observações', esc(a.notes || '')],
  ].filter((r) => r[2]);
  openModal(`
    <div class="modal-head">${avatar({ name: a.clientName, hue: pro?.hue }, 'lg')}
      <div><h2>${esc(a.clientName)}</h2><p class="muted">${esc(svc?.name || a.serviceName)}</p></div></div>
    <ul class="detail-list">${rows.map(([ic, l, v]) => `<li>${icon(ic)}<span><small>${l}</small>${v}</span></li>`).join('')}</ul>
    <div class="modal-actions">${a.end > Date.now() ? `<button class="btn btn--danger" data-action="cancel-appt" data-id="${esc(a.id)}">${icon('trash')} Cancelar horário</button>` : ''}</div>`);
}

function customizeModal() {
  const { order, hidden } = prefs();
  openModal(`
    <div class="modal-head"><span class="modal-icon">${icon('sliders')}</span>
      <div><h2>Personalizar painel</h2><p class="muted">Escolha os blocos e a ordem. Fica salvo na sua conta.</p></div></div>
    <ul class="widget-list" id="widget-list">
      ${order.map((k) => `<li data-key="${k}">
        <label class="switch"><input type="checkbox" ${hidden.has(k) ? '' : 'checked'} /><span></span></label>
        <span class="wl-name">${WIDGETS[k]}</span>
        <button class="icon-btn sm" data-action="wl-move" data-dir="-1" aria-label="Subir">${icon('up')}</button>
        <button class="icon-btn sm" data-action="wl-move" data-dir="1" aria-label="Descer">${icon('down')}</button>
      </li>`).join('')}
    </ul>
    <div class="modal-actions">
      <button class="btn btn--ghost" data-action="wl-reset">Restaurar padrão</button>
      <button class="btn btn--primary" data-action="wl-save">${icon('check')} Salvar</button>
    </div>`);
}

async function savePrefs(dashboard) {
  state.me.prefs = { ...(state.me.prefs || {}), dashboard };
  try { await api('/api/me/prefs', { method: 'PUT', body: { prefs: state.me.prefs } }); } catch (err) { toast(err.message, 'err'); }
}

export const actions = {
  'dash-scope'(el) { D.scope = el.dataset.id; D.data = null; render(view); },
  'week-prev'() { D.weekStart = addDays(D.weekStart, -7); D.data = null; render(view); },
  'week-next'() { D.weekStart = addDays(D.weekStart, 7); D.data = null; render(view); },
  'week-today'() { D.weekStart = startOfWeek(znow()); D.data = null; render(view); },
  refresh() { load(); },
  'open-appt'(el) {
    const list = el.dataset.src === 'upcoming' ? D.data.upcoming : D.data.appointments;
    const a = list.find((x) => x.id === el.dataset.id);
    if (a) apptModal(a);
  },
  async 'cancel-appt'(el) {
    if (el.dataset.confirm !== '1') { el.dataset.confirm = '1'; el.innerHTML = `${icon('trash')} Toque de novo para confirmar`; return; }
    el.disabled = true;
    try {
      await api(`/api/bookings/${el.dataset.id}`, { method: 'DELETE' });
      closeModal();
      toast('Agendamento cancelado. O horário voltou a ficar livre.');
      load(true);
    } catch (err) { toast(err.message, 'err'); el.disabled = false; }
  },
  customize: customizeModal,
  'wl-move'(el) {
    const li = el.closest('li');
    const sib = Number(el.dataset.dir) < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (sib) Number(el.dataset.dir) < 0 ? li.parentNode.insertBefore(li, sib) : li.parentNode.insertBefore(sib, li);
  },
  async 'wl-reset'() { await savePrefs({}); closeModal(); $('#dash-body').innerHTML = widgets(); scrollWeekToNow(); },
  async 'wl-save'() {
    const items = [...$('#widget-list').children];
    const cfg = { order: items.map((li) => li.dataset.key), hidden: items.filter((li) => !li.querySelector('input').checked).map((li) => li.dataset.key) };
    await savePrefs(cfg);
    closeModal();
    $('#dash-body').innerHTML = widgets();
    scrollWeekToNow();
    toast('Painel personalizado.');
  },
  'goto-commissions'() { sessionStorage.setItem('nt.adminTab', 'commissions'); },
};
