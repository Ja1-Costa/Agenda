// Tabela de comissões: percentual padrão do estabelecimento, por profissional e exceções por serviço.
// No celular cada profissional vira um card; no desktop, uma matriz profissional × serviço.
import { icon } from '../../shared/icons.js';
import { $$, avatar, busy, toast } from '../../shared/ui.js';
import { esc, money } from '../../shared/utils.js';
import { api, P, shell } from '../state.js';

let view = null;
let dirty = false;

const rule = (proId, serviceId) => P.catalog.rules.find((r) => r.proId === proId && r.serviceId === serviceId)?.percent;

export function render(el) {
  view = el;
  dirty = false;
  const def = P.catalog.settings.defaultCommission;
  const pros = P.catalog.professionals.filter((p) => p.active);
  el.innerHTML = `
    <section class="page-head compact"><h1>Comissões</h1></section>
    <section class="card pad cm-default">
      <div><h2>Comissão padrão do estabelecimento</h2><p class="muted small">Vale para quem não tem percentual próprio. Campos em branco herdam o valor de cima (em cinza).</p></div>
      <span class="pct-input big"><input id="cm-global" data-cm type="number" inputmode="decimal" min="0" max="100" step="1" value="${def}" aria-label="Comissão padrão" />%</span>
    </section>
    ${['barber', 'tattoo'].map((cat) => {
      const ps = pros.filter((p) => p.category === cat);
      const svcs = P.catalog.services.filter((s) => s.category === cat && s.active);
      if (!ps.length) return '';
      return `<section class="card table-card">
        <header class="card-head"><h2>${icon(cat === 'barber' ? 'scissors' : 'needle')} ${cat === 'barber' ? 'Barbearia' : 'Tatuagem'}</h2></header>
        <div class="cm-cards">
          ${ps.map((p) => {
            const base = rule(p.id, '*');
            return `<article class="cm-card">
              <header>${avatar(p, 'sm')}<b>${esc(p.name)}</b>
                <span class="pct-input"><input data-pro="${esc(p.id)}" data-svc="*" type="number" inputmode="decimal" min="0" max="100" value="${base ?? ''}" placeholder="${def}" aria-label="Padrão de ${esc(p.name)}" />%</span></header>
              <ul>${svcs.map((s) => {
                const v = rule(p.id, s.id);
                const eff = v ?? base ?? def;
                return `<li><span>${esc(s.name)}<small class="muted">${money(s.price)} → <b>${money((s.price * eff) / 100)}</b></small></span>
                  <span class="pct-input ${v !== undefined ? 'custom' : ''}"><input data-pro="${esc(p.id)}" data-svc="${esc(s.id)}" type="number" inputmode="decimal" min="0" max="100" value="${v ?? ''}" placeholder="${base ?? def}" aria-label="${esc(s.name)} para ${esc(p.name)}" />%</span></li>`;
              }).join('')}</ul>
            </article>`;
          }).join('')}
        </div>
      </section>`;
    }).join('')}
    <div class="form-actions sticky-actions">
      <span class="muted small" id="cm-dirty"></span>
      <button class="btn btn--primary" data-action="save">${icon('check')} Salvar comissões</button>
    </div>`;
}

export function onInput(e) {
  if (e.target.dataset.pro !== undefined || e.target.dataset.cm !== undefined) {
    dirty = true;
    const d = view.querySelector('#cm-dirty');
    if (d) d.textContent = 'Alterações não salvas';
  }
}

export const actions = {
  async save(el) {
    const rules = $$('[data-pro]', view).map((i) => ({ proId: i.dataset.pro, serviceId: i.dataset.svc, percent: i.value === '' ? null : Number(i.value) }));
    const global = Number(view.querySelector('#cm-global').value);
    await busy(el, async () => {
      try {
        if (global !== P.catalog.settings.defaultCommission) await api('/settings', { method: 'PUT', body: { defaultCommission: global } });
        await api('/commissions', { method: 'PUT', body: { rules } });
        await shell.reloadCatalog();
        toast('Tabela de comissões salva. O financeiro já usa os novos valores.');
        render(view);
      } catch (err) { toast(err.message, 'err'); }
    });
  },
};

window.addEventListener('beforeunload', (e) => { if (dirty && P.route === 'comissoes') { e.preventDefault(); e.returnValue = ''; } });
