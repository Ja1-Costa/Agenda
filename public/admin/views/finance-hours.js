// Financeiro › Horários: valor dos serviços por faixa de uma hora e ocupação por dia da semana. Só informa; nada aqui altera a agenda.
import { addDays, addMonths, date, esc, money, percent, plural, todayKey, WEEK, WEEKDAYS } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, empty, fail, loading, onSeg, seg } from '../../shared/ui.js';
import { api, T } from '../session.js';
import { gapNotice } from './finance.js';
import { pending } from './home.js';

const S = { pro: '', service: '' };
let F = null, seq = 0;
const h = (n) => `${String(n).padStart(2, '0')}h`, span = (n) => `${h(n)} às ${h(n + 1)}`, wd = (w) => WEEKDAYS[w].slice(0, 3);
const time = (m) => (m % 60 ? `${m >= 60 ? `${Math.floor(m / 60)}h` : ''}${String(m % 60).padStart(m >= 60 ? 2 : 1, '0')}${m >= 60 ? '' : ' min'}` : `${m / 60}h`);

/** `state`: o mesmo período da aba Resumo, para trocar de aba sem perder o mês escolhido. */
export async function render(el, state, tabs) {
  F = state; F.day ||= todayKey();
  const opts = (list, cur, all) => `<option value="">${all}</option>${list.map((x) => `<option value="${esc(x.id)}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;
  el.innerHTML = `<div class="page"><div class="page-head" style="margin:0"><h1>Financeiro</h1>${tabs}</div><p class="small muted">Valores dos serviços da agenda. Os pagamentos recebidos não são controlados aqui.</p>
    <div class="toolbar">${seg('period', [['month', 'Mês'], ['week', 'Semana']], F.period)}<div class="when long"><button class="icon-btn" data-go="-1" aria-label="Período anterior">${icon('left')}</button><span class="pick-date" id="label"></span><button class="icon-btn" data-go="1" aria-label="Próximo período">${icon('right')}</button></div>
      <div class="cluster filters"><select class="input grow" id="hp" aria-label="Filtrar por colaborador">${opts(T.cat.pros, S.pro, 'Colaborador')}</select><select class="input grow" id="hs" aria-label="Filtrar por serviço">${opts(T.cat.services, S.service, 'Serviço')}</select></div></div>
    <div id="by-hour">${loading(4)}</div></div>`;
  onSeg(el, 'period', (v) => { F.period = v; load().catch(fail); });
  $('#hp', el).onchange = (e) => { S.pro = e.target.value; load().catch(fail); };
  $('#hs', el).onchange = (e) => { S.service = e.target.value; load().catch(fail); };
  el.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) { const n = Number(g.dataset.go); F.day = F.period === 'week' ? addDays(F.day, 7 * n) : addMonths(F.day, n); load().catch(fail); } if (e.target.closest('[data-pending]')) pending(refresh); };
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const mine = ++seq, d = await api(`finance/hours?${new URLSearchParams({ period: F.period, date: F.day, pro: S.pro, service: S.service })}`), box = $('#by-hour');
  if (!box || mine !== seq) return;
  $('#label').textContent = d.period === 'week' ? `${date.short(d.from)} a ${date.short(d.to)}` : date.month(d.from);
  box.innerHTML = `<div class="page">${gapNotice(d.gap)}
    ${d.openCount ? `<div class="notice warn">${icon('info')}<span class="grow">${plural(d.openCount, 'atendimento')} (${money(d.open)}) sem baixa. Não ${d.openCount === 1 ? 'entra' : 'entram'} no realizado nem no previsto. <button class="link" data-pending>Dar baixa</button></span></div>` : ''}
    ${facts(d)}<div class="two">${values(d)}${heat(d)}</div>
    <details class="how"><summary class="link">Como é calculado</summary><ul class="small soft">
      <li><strong>Valores:</strong> o preço de cada atendimento é dividido pelos minutos em cada faixa. A soma das faixas é igual ao total do período.</li>
      <li><strong>Atendimentos:</strong> cada um conta uma vez, na faixa em que começa.</li>
      <li><strong>Ocupação:</strong> tempo reservado dividido pelo tempo disponível. Disponível é o expediente sem intervalos, ausências e bloqueios. Cancelados não contam; faltas contam, porque o horário ficou reservado.</li>
      <li><strong>Com um serviço escolhido:</strong> a parte do tempo disponível, de quem faz esse serviço, que ele ocupou.</li></ul></details></div>`;
  tip($('.heat-box', box), d);
}

/** Três leituras diretas dos mesmos números. Empate é dito, não escondido. */
function facts(d) {
  if (!d.count) return '';
  const best = (list, value, low = false) => { const v = low ? Math.min(...list.map(value)) : Math.max(...list.map(value)); return [list.filter((x) => value(x) === v), v]; };
  const more = (l) => (l.length > 1 ? ` · mais ${l.length - 1} com o mesmo valor` : ''), key = d.realized ? 'realized' : 'forecast';
  const [top, value] = best(d.hours, (x) => x[key]);
  const cells = d.hours.flatMap((x) => x.cells.map((c, w) => ({ hour: x.hour, w, pct: c.available ? c.booked / c.available : -1 }))), [full, pct] = best(cells, (c) => c.pct);
  const [quiet, n] = best(d.hours.filter((x) => x.cells.some((c) => c.available)).concat(d.hours.every((x) => x.cells.every((c) => !c.available)) ? d.hours : []), (x) => x.count, true);
  const card = (title, big, text) => `<div class="stat"><span>${title}</span><b>${big}</b><span class="muted">${text}</span></div>`;
  return `<div class="stats three">${card('Maior faturamento', span(top[0].hour), `${money(value)} ${key === 'realized' ? 'em serviços realizados' : 'previstos'}${more(top)}`)}
    ${pct > 0 ? card(`Maior ocupação${d.occupancy.status === 'estimated' ? ' (estimada)' : ''}`, `${wd(full[0].w)}, ${span(full[0].hour)}`, `${percent(pct)} do tempo disponível${more(full)}`) : card('Maior ocupação', '—', 'Indisponível neste filtro')}
    ${card('Menor volume', span(quiet[0].hour), `${plural(n, 'atendimento')}${more(quiet)}`)}</div>`;
}

/** Barras deitadas: cada linha é uma faixa, com os valores escritos ao lado. Os papéis são explícitos porque no celular a tabela vira grade. */
function values(d) {
  if (!d.count) return `<section class="card">${empty('chart', 'Nenhum atendimento realizado ou marcado neste período.')}</section>`;
  const max = Math.max(...d.hours.map((x) => x.realized + x.forecast), 1), w = (v) => `width:${((v / max) * 100).toFixed(2)}%`, cash = (v) => (v ? money(v) : '<span class="muted">—</span>');
  return `<section class="card pad stack"><h2>Faturamento por horário</h2><table class="by-hour" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Faixa</th><th class="bar" aria-hidden="true"></th><th role="columnheader" class="n">Realizado</th><th role="columnheader" class="n">Previsto</th><th role="columnheader" class="n"><abbr title="Atendimentos">Atend.</abbr></th></tr></thead>
    <tbody role="rowgroup">${d.hours.map((x) => `<tr role="row"><th role="rowheader">${h(x.hour)}</th><td class="bar" aria-hidden="true"><i class="real" style="${w(x.realized)}"></i><i class="fore" style="${w(x.forecast)}"></i></td><td role="cell" class="n">${cash(x.realized)}</td><td role="cell" class="n soft">${cash(x.forecast)}</td><td role="cell" class="n">${x.count || '<span class="muted">0</span>'}</td></tr>`).join('')}</tbody>
    <tfoot role="rowgroup"><tr role="row"><th role="rowheader">Total</th><td class="bar" aria-hidden="true"></td><td role="cell" class="n">${money(d.realized)}</td><td role="cell" class="n">${money(d.forecast)}</td><td role="cell" class="n">${d.count}</td></tr></tfoot></table>
    <div class="legend"><span><i class="real"></i>Realizado</span><span><i class="fore"></i>Previsto</span></div></section>`;
}

const level = (p) => (p === 0 ? 0 : p < 0.25 ? 1 : p < 0.5 ? 2 : p < 0.75 ? 3 : 4);
function heat(d) {
  const o = d.occupancy, some = d.hours.filter((x) => x.cells.some((c) => c.available));
  if (o.status === 'unavailable') return `<section class="card"><div class="head"><h2>Ocupação</h2><span class="tag">Indisponível</span></div>${empty('clock', 'Não há expediente cadastrado para calcular a ocupação neste filtro.')}</section>`;
  const list = (n) => esc(n.length > 3 ? `${n.slice(0, 3).join(', ')} e mais ${n.length - 3}` : n.join(', ').replace(/, ([^,]*)$/, ' e $1'));
  const why = [o.changed.length && `O cadastro de ${list(o.changed)} mudou depois do início deste período, e o sistema guarda só o expediente atual.`, o.outside && 'Há atendimentos fora do expediente atual.', o.inactive.length && `${list(o.inactive)} não ${o.inactive.length > 1 ? 'atendem' : 'atende'} mais e ${o.inactive.length > 1 ? 'ficaram' : 'ficou'} fora desta conta.`].filter(Boolean).join(' ');
  const cell = (c, w, hour) => { if (!c.available) return '<td class="none"><span class="sr">Sem expediente</span></td>'; const p = c.booked / c.available; return `<td class="h${level(p)}" data-w="${w}" data-h="${hour}">${percent(p)}</td>`; };
  return `<section class="card pad stack"><div class="between"><h2>Ocupação por dia e horário</h2>${o.status === 'estimated' ? '<span class="tag warn">Estimada</span>' : ''}</div>
    <div class="heat-box"><table class="heat"><thead><tr><th scope="col"><span class="sr">Faixa</span></th>${WEEK.map((w) => `<th scope="col"><abbr title="${WEEKDAYS[w]}">${wd(w)}</abbr></th>`).join('')}</tr></thead>
      <tbody>${some.map((x) => `<tr><th scope="row">${h(x.hour)}</th>${WEEK.map((w) => cell(x.cells[w], w, x.hour)).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><th scope="row"><abbr title="Atendimentos realizados e previstos">Atend.</abbr></th>${WEEK.map((w) => `<td>${d.weekdays[w]}</td>`).join('')}</tr></tfoot></table></div>
    <div class="legend heat-key"><span>0%</span>${[0, 1, 2, 3, 4].map((n) => `<i class="h${n}"></i>`).join('')}<span>100%</span><span class="off"><i class="none"></i>Sem expediente</span></div>${why ? `<p class="small muted">${why}</p>` : ''}</section>`;
}

/** Toque ou passe o cursor em uma célula: o tempo por trás da porcentagem. */
function tip(box, d) {
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'tip'; el.hidden = true; box.append(el);
  const show = (e) => {
    const td = e.target.closest('td[data-w]');
    if (!td) { el.hidden = true; return; }
    const c = d.hours.find((x) => x.hour === Number(td.dataset.h)).cells[td.dataset.w];
    el.innerHTML = `${WEEKDAYS[td.dataset.w]}, ${span(Number(td.dataset.h))}<br /><b>${time(c.booked)}</b> de ${time(c.available)} disponíveis`;
    el.hidden = false;
    el.style.left = `${Math.max(0, Math.min(box.clientWidth - el.offsetWidth, td.offsetLeft + td.offsetWidth / 2 - el.offsetWidth / 2))}px`;
    el.style.bottom = `${box.clientHeight - td.offsetTop + 4}px`;
  };
  box.addEventListener('pointermove', show); box.addEventListener('pointerdown', show); box.addEventListener('pointerleave', () => { el.hidden = true; });
}
