// Financeiro: realizado e previsto lado a lado, nunca somados.
import { addDays, addMonths, date, dayOf, esc, money, percent, plural, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, fail, loading, onSeg, seg } from '../../shared/ui.js';
import { api } from '../session.js';
import * as byHour from './finance-hours.js';
import { pending } from './home.js';

/** Um backup foi restaurado: entre a data dele e a restauração, o sistema pode não saber de tudo. */
export const gapNotice = (g) => (g ? `<div class="notice warn">${icon('info')}<span class="grow">Valores a conferir: de ${date.full(dayOf(g.from))}, ${timeOf(g.from)}, até ${date.full(dayOf(g.to))}, ${timeOf(g.to)}, podem faltar registros por causa da restauração de um backup. O sistema não os refaz sozinho.</span></div>` : '');
const F = { period: 'month', day: null };
/** Duas abas do mesmo módulo, com o mesmo período. */
const tabs = (cur) => seg('aba', [['', 'Resumo'], ['horarios', 'Horários']], cur);
const bindTabs = (el) => onSeg(el, 'aba', (v) => { location.hash = `#/financeiro${v ? `/${v}` : ''}`; });
let tab = '';
export async function render(el, param) {
  tab = param === 'horarios' ? param : '';
  if (tab) { const done = byHour.render(el, F, tabs(tab)); bindTabs(el); return done; }
  F.day ||= todayKey();
  el.innerHTML = `<div class="page"><div class="page-head" style="margin:0"><h1>Financeiro</h1>${tabs('')}</div><p class="small muted">Valores dos serviços da agenda. Os pagamentos recebidos não são controlados aqui.</p><div class="toolbar">${seg('period', [['month', 'Mês'], ['week', 'Semana']], F.period)}<div class="when long"><button class="icon-btn" data-go="-1" aria-label="Período anterior">${icon('left')}</button><span class="pick-date" id="label"></span><button class="icon-btn" data-go="1" aria-label="Próximo período">${icon('right')}</button></div></div><div id="body">${loading(4)}</div></div>`;
  bindTabs(el);
  onSeg(el, 'period', (v) => { F.period = v; load().catch(fail); });
  el.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) { const n = Number(g.dataset.go); F.day = F.period === 'week' ? addDays(F.day, 7 * n) : addMonths(F.day, n); load().catch(fail); } if (e.target.closest('[data-pending]')) pending(refresh); };
  await load();
}
export const refresh = () => (tab ? byHour.refresh() : load().catch(() => {}));

async function load() {
  const d = await api(`finance?${new URLSearchParams({ period: F.period, date: F.day })}`), box = $('#body');
  if (!box || !$('#label')) return;
  const week = d.period === 'week';
  $('#label').textContent = week ? `${date.short(d.from)} a ${date.short(d.to)}` : date.month(d.from);
  const max = Math.max(1, ...d.days.map((x) => Math.max(x.realized + x.forecast, x.previous))), pct = (v) => `${(v / max) * 100}%`;
  const base = d.previousToDate ?? d.previous, until = d.previousToDate === null ? '' : ' até este ponto'; // período em andamento: compara com o mesmo trecho do anterior
  const vs = base ? `${d.realized >= base ? '+' : '−'}${percent(Math.abs(d.realized / base - 1))} sobre ${week ? 'a semana' : 'o mês'} anterior${until} (${money(base)})` : d.previous ? `${week ? 'A semana' : 'O mês'} anterior não tinha valores até este ponto` : `Sem valores ${week ? 'na semana' : 'no mês'} anterior`;
  const step = d.days.length > 14 ? 5 : 1;
  box.innerHTML = `<div class="page">${gapNotice(d.gap)}
    <div class="stats"><div class="stat amount"><span>Serviços realizados</span><b>${money(d.realized)}</b><span class="muted">${plural(d.realizedCount, 'atendimento')}. ${vs}</span></div>
      <div class="stat amount"><span>Previsto</span><b class="soft">${money(d.forecast)}</b><span class="muted">${plural(d.forecastCount, 'horário marcado', 'horários marcados')}, ainda não atendidos</span></div></div>
    ${d.openCount ? `<div class="notice warn">${icon('info')}<span class="grow">${plural(d.openCount, 'atendimento')} (${money(d.open)}) sem baixa. Não ${d.openCount === 1 ? 'entra' : 'entram'} no realizado nem no previsto. <button class="link" data-pending>Dar baixa</button></span></div>` : ''}
    <div class="stats six"><div class="stat"><span>Ticket médio</span><b>${money(d.ticket)}</b></div><a class="stat" href="#/comissoes"><span>Comissões</span><b>${money(d.commissions)}</b></a><div class="stat"><span>Líquido de comissão</span><b>${money(d.house)}</b></div><div class="stat"><span>Ocupação</span><b>${percent(d.occupancy)}</b></div><div class="stat"><span>Faltas</span><b>${d.noShow}</b></div><div class="stat"><span>Cancelamentos</span><b>${d.cancelled}</b></div></div>
    <section class="card pad stack"><h2>Serviços por dia</h2><div class="bars" role="img" aria-label="Realizado ${money(d.realized)}, previsto ${money(d.forecast)}. Os valores de cada dia estão na tabela abaixo."><span class="top small muted num" aria-hidden="true">${money(max)}</span>${d.days.map((x, i) => `<div class="b" data-i="${i}"><i class="fore" style="height:${pct(x.forecast)}"></i><i class="real" style="height:${pct(x.realized)};${x.forecast ? 'border-radius:0' : ''}"></i>${x.previous ? `<i class="prev" style="bottom:calc(20px + (100% - 20px) * ${x.previous / max})"></i>` : ''}${i % step === 0 ? `<small>${week ? date.wd(x.date) : date.num(x.date)}</small>` : ''}</div>`).join('')}</div>
      <div class="legend"><span><i class="real"></i>Realizado</span><span><i class="fore"></i>Previsto</span><span><i class="line"></i>${week ? 'Semana' : 'Mês'} anterior</span></div>
      <details class="as-table"><summary class="link">Ver valores por dia</summary><div class="scroll"><table><thead><tr><th>Dia</th><th class="n">Realizado</th><th class="n">Previsto</th><th class="n">Anterior</th></tr></thead><tbody>${d.days.map((x) => `<tr><td>${date.wd(x.date)} ${date.num(x.date)}</td><td class="n">${money(x.realized)}</td><td class="n">${money(x.forecast)}</td><td class="n">${money(x.previous)}</td></tr>`).join('')}</tbody></table></div></details>${d.projection !== null && d.to >= todayKey() ? `<p class="small soft">No ritmo da semana anterior, esta semana fecharia em cerca de <strong>${money(d.projection)}</strong>. É uma estimativa, não um valor garantido.</p>` : ''}</section>
    ${d.services.length ? `<section><h2>Serviços mais realizados</h2><ul class="card">${d.services.map((s) => `<li class="row"><span class="grow"><span class="title">${esc(s.name)}</span><span class="small muted">${plural(s.count, 'atendimento')}</span></span><span class="strong num">${money(s.realized)}</span></li>`).join('')}</ul></section>` : ''}</div>`;
  tips($('.bars', box), d.days);
}

/** Dica ao passar, tocar ou arrastar o dedo sobre um dia. Os mesmos números estão em "Ver valores por dia". */
function tips(bars, days) {
  const tip = document.createElement('div');
  tip.className = 'tip'; tip.hidden = true; bars.append(tip);
  const hide = () => { tip.hidden = true; $('.b.on', bars)?.classList.remove('on'); };
  const show = (e) => {
    const b = e.target.closest('.b');
    if (!b || b.classList.contains('on')) return;
    hide(); b.classList.add('on');
    const x = days[b.dataset.i];
    tip.innerHTML = `${date.long(x.date)}<br /><b>${money(x.realized)}</b> realizado${x.forecast ? `<br /><b>${money(x.forecast)}</b> previsto` : ''}<br /><b>${money(x.previous)}</b> no período anterior`;
    tip.hidden = false;
    tip.style.left = `${Math.max(0, Math.min(bars.clientWidth - tip.offsetWidth, b.offsetLeft + b.offsetWidth / 2 - tip.offsetWidth / 2))}px`;
  };
  bars.addEventListener('pointermove', show); bars.addEventListener('pointerdown', show); bars.addEventListener('pointerleave', hide);
}
