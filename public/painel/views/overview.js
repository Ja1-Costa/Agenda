// Visão geral (início do painel): o dia de hoje primeiro; detalhes sob demanda.
import { icon } from '../../shared/icons.js';
import { $, debounce, delta, pct, toast } from '../../shared/ui.js';
import { esc, longDate, money, timeOf, weekdayShort, zdate, znow } from '../../shared/utils.js';
import { api, can, P, proById } from '../state.js';

let view = null;
const O = { dash: null, today: null, crm: null, wait: null };
const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const m0 = (v) => (v === null || v === undefined ? '—' : money(Math.round(v)).replace('Grátis', 'R$ 0'));

export function render(el) {
  view = el;
  const hour = znow().getHours();
  el.innerHTML = `
    <section class="page-head compact">
      <div><h1>${hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'}, ${esc(P.me.user.name.split(' ')[0])}</h1>
      <p class="muted">${longDate(znow())}</p></div>
      ${can('agenda.manage') ? `<a class="btn btn--primary sm hide-sm" href="#agenda/novo">${icon('plus')} Novo atendimento</a>` : ''}
    </section>
    <div id="ov">${content()}</div>`;
  load();
}

export const refresh = debounce(() => { if (P.route === 'inicio') load(); }, 600);

async function load() {
  const tasks = [
    api(`/agenda?date=${keyOf(znow())}`).then((r) => { O.today = r; }),
    api('/dashboard?pro=all').then((r) => { O.dash = r; }).catch(() => {}),
  ];
  if (can('crm.use')) {
    tasks.push(api('/crm/overview?period=30').then((r) => { O.crm = r; }).catch(() => {}));
    tasks.push(api('/waitlist').then((r) => { O.wait = r; }).catch(() => {}));
  }
  try { await Promise.all(tasks); } catch (err) { toast(err.message, 'err'); }
  if (P.route === 'inicio' && $('#ov')) $('#ov').innerHTML = content();
}

function content() {
  if (!O.today) return `<div class="kpis mini">${'<div class="card kpi"><span class="sk sk-line w60"></span><span class="sk sk-big"></span></div>'.repeat(4)}</div>`;
  const now = Date.now();
  const active = O.today.bookings.filter((b) => b.status !== 'cancelled');
  const left = active.filter((b) => b.end > now && b.status === 'confirmed');
  const todayRev = active.reduce((s, b) => s + (b.price || 0), 0);
  const t = O.dash?.totals;
  const fin = O.dash?.finance;
  const day = O.dash?.days.find((d) => d.today);
  const occToday = day && day.openMin ? day.bookedMin / day.openMin : null;
  const offers = O.wait?.offers.filter((o) => o.stillFree && o.status === 'open') || [];
  const m = O.crm?.metrics;
  const card = (ico, label, value, sub = '', href = '') => `<${href ? `a href="${href}"` : 'div'} class="card kpi">${`<span class="kpi-label">${icon(ico)} ${label}</span><span class="kpi-value">${value}</span>${sub ? `<span class="kpi-sub">${sub}</span>` : ''}`}</${href ? 'a' : 'div'}>`;

  return `
    <section class="kpis mini">
      ${card('calendar', 'Hoje', active.length, left.length ? `${left.length} pela frente` : 'nenhum restante', '#agenda')}
      ${fin ? card('wallet', 'Faturamento de hoje', m0(todayRev), `semana: ${m0(t?.revenue)} ${delta(t?.revenueDelta)}`, '#financeiro') : card('check-circle', 'Confirmados hoje', active.filter((b) => b.confirmation === 'confirmed').length, 'pelo cliente')}
      ${card('gauge', 'Ocupação hoje', occToday === null ? '—' : `${Math.round(occToday * 100)}<small>%</small>`, t ? `semana ${pct(t.occupancy)}` : '')}
      ${fin ? card('trend-up', 'Projeção da semana', m0(t?.projected), delta(t?.projectedDelta), '#financeiro') : card('users', 'Atendimentos na semana', t?.count ?? '—', `${t?.prevCount ?? '—'} na anterior`)}
    </section>

    ${offers.length || (m && (m.overdue || m.potential)) ? `<section class="alert-cards">
      ${offers.length ? `<a class="card alert" href="#crm">${icon('bell')}<span><b>${offers.length} horário(s) liberado(s) com interessados</b><small class="muted">Avise pelo WhatsApp antes que alguém reserve.</small></span>${icon('right')}</a>` : ''}
      ${m && m.overdue ? `<a class="card alert" href="#crm">${icon('whatsapp')}<span><b>${m.overdue} cliente(s) com retorno atrasado</b><small class="muted">Potencial de recuperação: ${m0(m.potential)} (não é faturamento)</small></span>${icon('right')}</a>` : ''}
    </section>` : ''}

    <section class="card">
      <header class="card-head"><h2>Próximos horários</h2><a class="linklike sm" href="#agenda">Ver agenda</a></header>
      ${left.length ? `<ul class="appt-list compact">${left.slice(0, 6).map((b) => {
        const pro = proById(b.proId);
        return `<li><a class="appt" href="#agenda">
          <span class="appt-time"><b>${timeOf(zdate(b.start))}</b><small>${timeOf(zdate(b.end))}</small></span>
          <span class="appt-main"><b>${esc(b.clientName)}</b><span class="muted">${esc(b.serviceName)}${pro ? ` · ${esc(pro.name.split(' ')[0])}` : ''}</span></span>
          <span class="appt-side"><span class="st st--${b.confirmation === 'confirmed' ? 'ok' : 'wait'}">${b.confirmation === 'confirmed' ? 'Confirmado' : 'A confirmar'}</span></span>
        </a></li>`;
      }).join('')}</ul>` : `<div class="empty">${icon('check-circle')}<p>Sem mais atendimentos hoje.</p></div>`}
    </section>

    ${O.dash ? `<details class="card more-card"><summary>${icon('chart')} Semana em números</summary>
      <div class="mini-bars" role="img" aria-label="Atendimentos por dia na semana">
        ${O.dash.days.map((d) => { const max = Math.max(1, ...O.dash.days.map((x) => Math.max(x.count, x.prevCount))); return `<span class="mb ${d.today ? 'today' : ''}" title="${d.count} atendimentos (semana anterior: ${d.prevCount})">
          <i class="prev" style="height:${(d.prevCount / max) * 100}%"></i><i class="now" style="height:${(d.count / max) * 100}%"></i><small>${weekdayShort(new Date(`${d.date}T00:00:00`)).slice(0, 3)}</small></span>`; }).join('')}
      </div>
      <p class="legend"><span><i class="lgd now"></i>Esta semana</span><span><i class="lgd prev"></i>Semana anterior</span></p>
      ${fin ? `<a class="btn btn--ghost sm" href="#financeiro">${icon('chart')} Abrir financeiro</a>` : ''}
    </details>` : ''}

    ${can('agenda.manage') ? `<div class="quick-grid">
      <a class="card quick" href="#agenda/novo">${icon('plus')}<span>Novo atendimento</span></a>
      ${can('clients.edit') ? `<a class="card quick" href="#clientes">${icon('user-plus')}<span>Clientes</span></a>` : ''}
      ${can('crm.use') ? `<a class="card quick" href="#crm">${icon('whatsapp')}<span>Oportunidades</span></a>` : ''}
    </div>` : ''}
`;
}

export const actions = {};
