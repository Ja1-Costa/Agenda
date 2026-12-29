// Financeiro e comissões: realizado e previsto lado a lado, nunca somados.
import { addDays, addMonths, date, esc, money, percent, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, fail, loading, onSeg, seg } from '../../shared/ui.js';
import { api } from '../../shared/staff/session.js';
import { pending } from './dashboard.js';

const F = { period: 'month', day: null };
export async function render(el) {
  F.day ||= todayKey();
  el.innerHTML = `<div class="page"><div class="page-head" style="margin:0"><h1>Financeiro e comissões</h1></div><div class="toolbar">${seg('period', [['month', 'Mês'], ['week', 'Semana']], F.period)}<div class="when long"><button class="icon-btn" data-go="-1" aria-label="Período anterior">${icon('left')}</button><span class="pick-date" id="label"></span><button class="icon-btn" data-go="1" aria-label="Próximo período">${icon('right')}</button></div></div><div id="body">${loading(4)}</div></div>`;
  onSeg(el, 'period', (v) => { F.period = v; load().catch(fail); });
  el.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) { const n = Number(g.dataset.go); F.day = F.period === 'week' ? addDays(F.day, 7 * n) : addMonths(F.day, n); load().catch(fail); } if (e.target.closest('[data-pending]')) pending(refresh); };
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const d = await api(`finance?${new URLSearchParams({ period: F.period, date: F.day })}`), box = $('#body');
  if (!box || !$('#label')) return;
  const week = d.period === 'week';
  $('#label').textContent = week ? `${date.short(d.from)} a ${date.short(d.to)}` : date.month(d.from);
  const max = Math.max(1, ...d.days.map((x) => Math.max(x.realized + x.forecast, x.previous))), pct = (v) => `${(v / max) * 100}%`;
  const vs = d.previous ? `${d.realized >= d.previous ? '+' : '−'}${percent(Math.abs(d.realized / d.previous - 1))} sobre ${week ? 'a semana' : 'o mês'} anterior (${money(d.previous)})` : `Sem valores ${week ? 'na semana' : 'no mês'} anterior`;
  const step = d.days.length > 14 ? 5 : 1;
  box.innerHTML = `<div class="page">
    <div class="split"><div class="card amount"><span class="soft small">Realizado</span><b>${money(d.realized)}</b><span class="small muted">${plural(d.realizedCount, 'atendimento')}. ${vs}</span></div>
      <div class="card amount dashed"><span class="soft small">Previsto pelos agendamentos</span><b class="soft">${money(d.forecast)}</b><span class="small muted">${plural(d.forecastCount, 'horário marcado', 'horários marcados')}, ainda não atendidos</span></div></div>
    ${d.openCount ? `<div class="notice warn">${icon('info')}<span class="grow">${plural(d.openCount, 'atendimento')} (${money(d.open)}) sem baixa. Não ${d.openCount === 1 ? 'entra' : 'entram'} no realizado nem no previsto. <button class="link" data-pending>Dar baixa</button></span></div>` : ''}
    <div class="stats"><div class="stat"><span>Ticket médio</span><b>${money(d.ticket)}</b></div><div class="stat"><span>Comissões realizadas</span><b>${money(d.commissions)}</b></div><div class="stat"><span>Fica para a casa</span><b>${money(d.house)}</b></div><div class="stat"><span>Ocupação</span><b>${percent(d.occupancy)}</b></div><div class="stat"><span>Faltas</span><b>${d.noShow}</b></div></div>
    <section class="card pad stack"><h2>Faturamento por dia</h2><div class="bars" role="img" aria-label="Realizado ${money(d.realized)}, previsto ${money(d.forecast)}">${d.days.map((x, i) => `<div class="b" title="${date.long(x.date)}: ${money(x.realized)} realizado, ${money(x.forecast)} previsto, ${money(x.previous)} no período anterior"><i class="fore" style="height:${pct(x.forecast)}"></i><i class="real" style="height:${pct(x.realized)};${x.forecast ? 'border-radius:0' : ''}"></i>${x.previous ? `<i class="prev" style="bottom:calc(20px + (100% - 20px) * ${x.previous / max})"></i>` : ''}${i % step === 0 ? `<small>${week ? date.wd(x.date) : date.num(x.date)}</small>` : ''}</div>`).join('')}</div>
      <div class="legend"><span><i class="real"></i>Realizado</span><span><i class="fore"></i>Previsto</span><span><i class="line"></i>${week ? 'Semana' : 'Mês'} anterior</span></div>${d.projection !== null && d.to >= todayKey() ? `<p class="small soft">No ritmo da semana anterior, esta semana fecharia em cerca de <strong>${money(d.projection)}</strong>. É uma estimativa, não um valor garantido.</p>` : ''}</section>
    <section class="card"><div class="head"><h2>Comissões por colaborador</h2></div><table class="cardy"><thead><tr><th>Colaborador</th><th class="n">Atendimentos</th><th class="n">Realizado</th><th class="n">Comissão</th><th class="n">Comissão prevista</th></tr></thead><tbody>${d.pros.map((p) => `<tr><td><span style="display:flex;align-items:center;gap:10px">${avatar(p, 'sm')}<a href="#/colaboradores/${esc(p.id)}" style="color:inherit">${esc(p.name)}</a>${p.active ? '' : '<span class="tag">Inativo</span>'}</span></td><td class="n" data-l="Atendimentos">${p.count}</td><td class="n" data-l="Realizado">${money(p.realized)}</td><td class="n strong" data-l="Comissão">${money(p.commission)}</td><td class="n muted" data-l="Comissão prevista">${money(p.forecastCommission)}</td></tr>`).join('')}</tbody></table></section>
    ${d.services.length ? `<section class="card"><div class="head"><h2>Serviços mais realizados</h2></div><ul>${d.services.map((s) => `<li class="row"><span class="grow"><span class="title">${esc(s.name)}</span><span class="small muted">${plural(s.count, 'atendimento')}</span></span><span class="strong num">${money(s.realized)}</span></li>`).join('')}</ul></section>` : ''}
    <p class="small muted">A comissão é gravada quando o atendimento é marcado como realizado. Mudar o percentual depois não altera o que já passou.</p></div>`;
}
