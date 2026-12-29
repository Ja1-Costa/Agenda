// Comissões por colaborador no período e o percentual padrão da casa.
import { addMonths, date, esc, money, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, empty, fail, field, invalid, loading, onSubmit, parseNumber, sheet, toast } from '../../shared/ui.js';
import { api, can, loadCatalog, T } from '../session.js';

let month = null;
export async function render(el) {
  month ||= todayKey();
  el.innerHTML = `<div class="page"><div class="page-head"><h1>Comissões</h1>${can('settings.manage') ? `<button class="btn" id="rate">Padrão da casa: ${T.cat.settings.defaultCommission}%</button>` : ''}</div>
    <div class="toolbar"><div class="when long"><button class="icon-btn" data-go="-1" aria-label="Mês anterior">${icon('left')}</button><span class="pick-date">${date.month(month)}</span><button class="icon-btn" data-go="1" aria-label="Próximo mês">${icon('right')}</button></div></div><div id="body">${loading(3)}</div></div>`;
  el.onclick = (e) => { const g = e.target.closest('[data-go]'); if (g) { month = addMonths(month, Number(g.dataset.go)); render(el).catch(fail); } if (e.target.closest('#rate')) rate(() => render(el).catch(fail)); };
  await load();
}
export const refresh = () => load().catch(() => {});

async function load() {
  const d = await api(`finance?${new URLSearchParams({ period: 'month', date: month })}`), box = $('#body');
  if (!box) return;
  box.innerHTML = d.pros.length ? `<div class="stack"><ul class="card list-narrow">${d.pros.map((p) => `<li><a class="row" href="#/colaboradores/${esc(p.id)}">${avatar(p)}<span class="grow"><span class="title">${esc(p.name)}</span><span class="small soft">${p.rate}% · ${plural(p.count, 'atendimento')}, ${money(p.realized)}</span>${p.forecastCommission ? `<span class="small muted">Prevista: ${money(p.forecastCommission)}</span>` : ''}</span><b class="num">${money(p.commission)}</b></a></li>`).join('')}<li class="row slim"><span class="grow">Total</span><b class="num">${money(d.commissions)}</b></li></ul>
      <div class="card table-wide"><table><thead><tr><th>Colaborador</th><th class="n">Percentual</th><th class="n">Atendimentos</th><th class="n">Em serviços</th><th class="n">Comissão</th><th class="n">Prevista</th></tr></thead>
      <tbody>${d.pros.map((p) => `<tr><td><a class="person-link" href="#/colaboradores/${esc(p.id)}">${avatar(p, 'sm')}<span>${esc(p.name)}</span></a>${p.active ? '' : ' <span class="tag">Inativo</span>'}</td><td class="n">${p.rate}%</td><td class="n">${p.count}</td><td class="n">${money(p.realized)}</td><td class="n strong">${money(p.commission)}</td><td class="n muted">${money(p.forecastCommission)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>Total</td><td></td><td></td><td></td><td class="n strong">${money(d.commissions)}</td><td></td></tr></tfoot></table></div>
    <p class="small muted">O percentual de cada um fica na ficha do colaborador. Mudar um percentual vale daqui para a frente: o que já foi realizado não muda.</p></div>` : `<div class="card">${empty('percent', 'Cadastre os colaboradores para acompanhar as comissões.')}</div>`;
}
function rate(onDone) {
  const s = sheet({ title: 'Comissão padrão da casa', form: true, body: field('defaultCommission', 'Percentual', { value: T.cat.settings.defaultCommission, suffix: '%', attrs: 'inputmode="decimal"', hint: 'Vale para quem não tem percentual próprio na ficha.' }), foot: '<button class="btn primary" type="submit">Salvar</button>' });
  onSubmit(s.el, async (f) => {
    const n = parseNumber(f.defaultCommission.value);
    if (!(n !== null && n >= 0 && n <= 100)) throw invalid({ defaultCommission: 'Use um valor de 0 a 100' });
    await api('settings', { method: 'PUT', body: { defaultCommission: n } }); await loadCatalog(); s.close(true); toast('Comissão padrão salva.'); onDone();
  });
}
