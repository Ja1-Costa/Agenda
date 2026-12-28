// Administração: aparência do site, serviços e preços, equipe (vínculo com Google) e tabela de comissões.
import { api } from '../api.js';
import { googleLogo, icon } from '../icons.js';
import { $, $$, app, avatar, state, toast } from '../ui.js';
import { duration, esc, money } from '../utils.js';

const TABS = [
  ['appearance', 'Aparência', 'palette'],
  ['services', 'Serviços e preços', 'tag'],
  ['team', 'Equipe', 'users'],
  ['commissions', 'Comissões', 'percent'],
];
const A = { tab: 'appearance', data: null, draft: null };
let view = null;

export async function render(el) {
  view = el;
  const wanted = sessionStorage.getItem('nt.adminTab');
  if (wanted) { A.tab = wanted; sessionStorage.removeItem('nt.adminTab'); }
  el.innerHTML = `
    <section class="page-head">
      <span class="eyebrow">${icon('settings')} Administração</span>
      <h1>Configurações do estúdio</h1>
      <p class="muted">Mudanças valem na hora para todo mundo que estiver com o site aberto.</p>
    </section>
    <nav class="subtabs" role="tablist">
      ${TABS.map(([id, label, ico]) => `<button role="tab" class="${A.tab === id ? 'active' : ''}" data-action="admin-tab" data-tab="${id}">${icon(ico)} ${label}</button>`).join('')}
    </nav>
    <div id="admin-body">${A.data ? tab() : '<div class="card"><span class="sk" style="height:240px"></span></div>'}</div>`;
  await load();
}

async function load() {
  try {
    A.data = await api('/api/admin');
    A.draft = structuredClone(A.data.settings);
    if (state.route === 'admin') $('#admin-body').innerHTML = tab();
  } catch (err) { toast(err.message, 'err'); }
}

export const refresh = () => { if (state.route === 'admin' && A.tab !== 'appearance') load(); };

function tab() {
  if (A.tab === 'appearance') return appearance();
  if (A.tab === 'services') return services();
  if (A.tab === 'team') return team();
  return commissions();
}

/* ───────────── Aparência ───────────── */
function appearance() {
  const s = A.draft;
  const seg = (key, opts) => `<div class="seg seg--wide">${opts.map(([v, l]) => `<button type="button" class="${s[key] === v ? 'on' : ''}" data-action="set" data-key="${key}" data-value="${v}">${l}</button>`).join('')}</div>`;
  const text = (key, label, max, hint = '') => `<label class="field"><span>${label}${hint ? ` <small class="muted">${hint}</small>` : ''}</span>
    <div class="input"><input id="set-${key}" data-set="${key}" maxlength="${max}" value="${esc(s[key])}" /></div></label>`;
  return `<div class="admin-grid">
    <section class="card form-card">
      <h2>Marca e textos</h2>
      <div class="field-row">${text('studioName', 'Nome do estúdio', 80)}${text('monogram', 'Monograma', 4, 'até 4 letras')}</div>
      ${text('heroTitle', 'Título da página inicial', 80)}
      ${text('heroHighlight', 'Trecho destacado no título', 40, 'precisa aparecer no título')}
      <label class="field"><span>Subtítulo</span><div class="input textarea"><textarea id="set-heroSubtitle" data-set="heroSubtitle" maxlength="240" rows="2">${esc(s.heroSubtitle)}</textarea></div></label>

      <h2>Visual</h2>
      <div class="field"><span>Tema</span>${seg('theme', [['dark', 'Escuro'], ['light', 'Claro']])}</div>
      <div class="field-row">
        <label class="field"><span>Cor da barbearia</span><div class="input color"><input type="color" id="set-accentBarber" data-set="accentBarber" value="${s.accentBarber}" /><code>${s.accentBarber}</code></div></label>
        <label class="field"><span>Cor da tatuagem</span><div class="input color"><input type="color" id="set-accentTattoo" data-set="accentTattoo" value="${s.accentTattoo}" /><code>${s.accentTattoo}</code></div></label>
      </div>
      <div class="field"><span>Cantos</span>${seg('radius', [['sharp', 'Retos'], ['soft', 'Suaves'], ['round', 'Arredondados']])}</div>
      <div class="field"><span>Tipografia</span>${seg('font', [['classic', 'Clássica'], ['modern', 'Moderna'], ['bold', 'Marcante']])}</div>

      <h2>Funcionamento</h2>
      <div class="toggles">
        <label class="switch-row"><span>Barbearia no site</span><label class="switch"><input type="checkbox" data-cat="barber" ${s.categories.barber ? 'checked' : ''} /><span></span></label></label>
        <label class="switch-row"><span>Tatuagem no site</span><label class="switch"><input type="checkbox" data-cat="tattoo" ${s.categories.tattoo ? 'checked' : ''} /><span></span></label></label>
        <label class="switch-row"><span>Aviso de sinal de 30% na tatuagem</span><label class="switch"><input type="checkbox" data-set-bool="tattooDepositNote" ${s.tattooDepositNote ? 'checked' : ''} /><span></span></label></label>
      </div>
      <div class="form-actions">
        <button class="btn btn--ghost" data-action="appearance-reset">Descartar</button>
        <button class="btn btn--primary" data-action="appearance-save">${icon('check')} Salvar aparência</button>
      </div>
    </section>
    ${previewCard()}
  </div>`;
}

function previewCard() {
  const s = A.draft;
  return `<aside class="card preview-card">
      <h3>Prévia</h3>
      <div class="preview">
        <div class="pv-top"><span class="brand-mark">${esc(s.monogram)}</span><b>${esc(s.studioName)}</b></div>
        <p class="pv-title">${esc(s.heroTitle).replace(esc(s.heroHighlight), `<em>${esc(s.heroHighlight)}</em>`)}</p>
        <div class="pv-row"><span class="slot">10:00</span><span class="slot selected">10:30</span><span class="slot" disabled>11:00</span></div>
        <button class="btn btn--primary sm">Reservar</button>
      </div>
      <p class="muted small">A prévia usa a cor da categoria que está aberta no site. A página inteira já mostra as mudanças enquanto você edita.</p>
    </aside>`;
}

function previewAppearance() {
  state.catalog.settings = { ...state.catalog.settings, ...A.draft };
  app.applyTheme();
  const pv = $('.preview-card');
  if (pv) pv.outerHTML = previewCard();
}

/* ───────────── Serviços ───────────── */
function services() {
  const durations = Array.from({ length: 40 }, (_, i) => (i + 1) * 15);
  const group = (cat, label) => `<section class="card table-card">
    <header class="card-head"><h2>${icon(cat === 'barber' ? 'scissors' : 'needle')} ${label}</h2>
      <button class="btn btn--ghost sm" data-action="svc-new" data-cat="${cat}">${icon('plus')} Novo serviço</button></header>
    <div class="scroll"><table class="data edit">
      <thead><tr><th>Serviço</th><th>Duração</th><th class="num">Preço (R$)</th><th>Ativo</th></tr></thead>
      <tbody>${A.data.services.filter((s) => s.category === cat).map((s) => `<tr data-svc="${esc(s.id)}" class="${s.active ? '' : 'inactive'}">
        <td><input class="cell" id="svc-name-${esc(s.id)}" data-svc-field="name" value="${esc(s.name)}" maxlength="80" />
            <input class="cell sub" id="svc-desc-${esc(s.id)}" data-svc-field="description" value="${esc(s.description)}" maxlength="240" placeholder="Descrição" /></td>
        <td><select class="cell" id="svc-dur-${esc(s.id)}" data-svc-field="duration">${durations.map((d) => `<option value="${d}" ${d === s.duration ? 'selected' : ''}>${duration(d)}</option>`).join('')}</select></td>
        <td class="num"><input class="cell num" id="svc-price-${esc(s.id)}" data-svc-field="price" type="number" min="0" step="5" value="${s.price}" /></td>
        <td><label class="switch"><input type="checkbox" data-svc-field="active" ${s.active ? 'checked' : ''} /><span></span></label></td>
      </tr>`).join('')}</tbody>
    </table></div>
  </section>`;
  return `<p class="hint">${icon('info')} As alterações são salvas ao sair do campo. Agendamentos já feitos mantêm o preço da época; o painel recalcula receita e projeção com os novos valores daqui em diante.</p>
    ${group('barber', 'Barbearia')}${group('tattoo', 'Tatuagem')}`;
}

/* ───────────── Equipe ───────────── */
function team() {
  const users = A.data.users;
  return `<section class="card table-card">
    <header class="card-head"><div><h2>Profissionais</h2>
      <p class="muted">O e-mail Google de cada profissional faz o vínculo: quando ele entra no site com esse e-mail, a agenda dele fica conectada e os agendamentos passam a cair lá.</p></div></header>
    <div class="scroll"><table class="data edit">
      <thead><tr><th>Profissional</th><th>Cargo</th><th>E-mail Google</th><th>Agenda</th><th>Ativo</th></tr></thead>
      <tbody>${A.data.professionals.map((p) => {
        const u = users.find((x) => x.proId === p.id);
        const status = !state.catalog.auth.google ? '<span class="tag-muted">Google não configurado</span>'
          : u?.linked ? `<span class="tag-ok">${googleLogo} vinculada</span>`
          : u && !u.demo ? '<span class="tag-muted">entrou sem permitir a agenda</span>' : '<span class="tag-muted">aguardando 1º login</span>';
        return `<tr data-pro="${esc(p.id)}">
          <td>${avatar(p, 'xs')} <input class="cell inline" id="pro-name-${esc(p.id)}" data-pro-field="name" value="${esc(p.name)}" maxlength="80" /></td>
          <td><input class="cell" id="pro-title-${esc(p.id)}" data-pro-field="title" value="${esc(p.title)}" maxlength="60" /></td>
          <td><input class="cell" id="pro-email-${esc(p.id)}" data-pro-field="email" type="email" value="${esc(p.email || '')}" placeholder="nome@gmail.com" /></td>
          <td>${status}</td>
          <td><label class="switch"><input type="checkbox" data-pro-field="active" ${p.active ? 'checked' : ''} /><span></span></label></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>
  </section>
  <section class="card table-card">
    <header class="card-head"><div><h2>Contas</h2><p class="muted">Quem já entrou no site. Promova alguém a administrador por aqui.</p></div></header>
    <div class="scroll"><table class="data">
      <thead><tr><th>Nome</th><th>E-mail</th><th>Papel</th><th>Google Agenda</th><th></th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <td>${esc(u.name)}${u.demo ? ' <span class="tag-muted">demo</span>' : ''}</td><td>${esc(u.email)}</td>
        <td><span class="role role--${u.role}">${{ admin: 'Administrador', professional: 'Profissional', client: 'Cliente' }[u.role]}</span></td>
        <td>${u.linked ? `<span class="tag-ok">${googleLogo} vinculada</span>` : '—'}</td>
        <td class="num">${u.id === state.me.id ? '<span class="muted small">você</span>'
          : u.role === 'admin' ? `<button class="btn btn--ghost sm" data-action="set-role" data-id="${esc(u.id)}" data-role="client">Remover admin</button>`
          : `<button class="btn btn--ghost sm" data-action="set-role" data-id="${esc(u.id)}" data-role="admin">Tornar admin</button>`}</td>
      </tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}

/* ───────────── Comissões ───────────── */
function rule(proId, serviceId) {
  return A.data.rules.find((r) => r.proId === proId && r.serviceId === serviceId)?.percent;
}

function commissions() {
  const def = A.data.settings.defaultCommission;
  const group = (cat, label) => {
    const pros = A.data.professionals.filter((p) => p.category === cat);
    const svcs = A.data.services.filter((s) => s.category === cat && s.active);
    if (!pros.length) return '';
    return `<section class="card table-card">
      <header class="card-head"><h2>${icon(cat === 'barber' ? 'scissors' : 'needle')} ${label}</h2></header>
      <div class="scroll"><table class="data matrix">
        <thead><tr><th>Profissional</th><th class="num">Padrão</th>${svcs.map((s) => `<th class="num" title="${esc(s.name)} · ${money(s.price)}">${esc(s.name)}<small>${money(s.price)}</small></th>`).join('')}</tr></thead>
        <tbody>${pros.map((p) => {
          const base = rule(p.id, '*');
          return `<tr><td>${avatar(p, 'xs')} ${esc(p.name)}</td>
            <td class="num"><span class="pct-input"><input id="cm-${esc(p.id)}-default" data-rule-pro="${esc(p.id)}" data-rule-svc="*" type="number" min="0" max="100" step="1" value="${base ?? ''}" placeholder="${def}" />%</span></td>
            ${svcs.map((s) => {
              const v = rule(p.id, s.id);
              const eff = v ?? base ?? def;
              return `<td class="num"><span class="pct-input ${v !== undefined ? 'custom' : ''}"><input id="cm-${esc(p.id)}-${esc(s.id)}" data-rule-pro="${esc(p.id)}" data-rule-svc="${esc(s.id)}" type="number" min="0" max="100" step="1" value="${v ?? ''}" placeholder="${base ?? def}" />%</span>
                <small class="cm-val">${money((s.price * eff) / 100)}</small></td>`;
            }).join('')}
          </tr>`;
        }).join('')}</tbody>
      </table></div>
    </section>`;
  };
  return `<section class="card form-card cm-default">
      <div><h2>Comissão padrão do estúdio</h2><p class="muted">Vale para quem não tem percentual próprio. Campos em branco herdam o valor da esquerda (mostrado em cinza).</p></div>
      <span class="pct-input big"><input id="cm-global" data-global-commission type="number" min="0" max="100" step="1" value="${def}" />%</span>
    </section>
    ${group('barber', 'Barbearia')}${group('tattoo', 'Tatuagem')}
    <div class="form-actions sticky-actions">
      <span class="muted small" id="cm-dirty"></span>
      <button class="btn btn--primary" data-action="commissions-save">${icon('check')} Salvar comissões</button>
    </div>`;
}

/* ───────────── Ações ───────────── */
export const actions = {
  'admin-tab'(el) {
    if (A.tab === 'appearance') { state.catalog.settings = structuredClone(A.data.settings); app.applyTheme(); }
    A.tab = el.dataset.tab;
    if (A.data) A.draft = structuredClone(A.data.settings);
    $$('.subtabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === A.tab));
    $('#admin-body').innerHTML = A.data ? tab() : '';
  },
  set(el) {
    A.draft[el.dataset.key] = el.dataset.value;
    $$(`[data-key="${el.dataset.key}"]`).forEach((b) => b.classList.toggle('on', b.dataset.value === el.dataset.value));
    previewAppearance();
  },
  'appearance-reset'() {
    A.draft = structuredClone(A.data.settings);
    state.catalog.settings = structuredClone(A.data.settings);
    app.applyTheme();
    $('#admin-body').innerHTML = tab();
  },
  async 'appearance-save'(el) {
    el.disabled = true;
    try {
      const saved = await api('/api/admin/settings', { method: 'PUT', body: A.draft });
      A.data.settings = saved;
      A.draft = structuredClone(saved);
      state.catalog.settings = structuredClone(saved);
      app.applyTheme();
      app.render();
      toast('Aparência salva.');
    } catch (err) { toast(err.message, 'err'); el.disabled = false; }
  },
  async 'svc-new'(el) {
    try {
      await api('/api/admin/services', { method: 'POST', body: { category: el.dataset.cat, name: 'Novo serviço', duration: 30, price: 0 } });
      await load();
      toast('Serviço criado. Ajuste nome, duração e preço.');
    } catch (err) { toast(err.message, 'err'); }
  },
  async 'set-role'(el) {
    try {
      await api(`/api/admin/users/${el.dataset.id}/role`, { method: 'PUT', body: { role: el.dataset.role } });
      await load();
      toast('Papel atualizado.');
    } catch (err) { toast(err.message, 'err'); }
  },
  async 'commissions-save'(el) {
    const rules = $$('[data-rule-pro]').map((i) => ({ proId: i.dataset.rulePro, serviceId: i.dataset.ruleSvc, percent: i.value === '' ? null : Number(i.value) }));
    const global = Number($('#cm-global').value);
    el.disabled = true;
    try {
      if (global !== A.data.settings.defaultCommission) {
        A.data.settings = await api('/api/admin/settings', { method: 'PUT', body: { defaultCommission: global } });
        state.catalog.settings = structuredClone(A.data.settings);
      }
      A.data.rules = await api('/api/admin/commissions', { method: 'PUT', body: { rules } });
      $('#admin-body').innerHTML = tab();
      toast('Tabela de comissões salva. O painel já usa os novos valores.');
    } catch (err) { toast(err.message, 'err'); }
    el.disabled = false;
  },
};

export function onInput(e) {
  const t = e.target;
  if (t.dataset.set) {
    A.draft[t.dataset.set] = t.value;
    if (t.type === 'color') t.nextElementSibling.textContent = t.value;
    previewAppearance();
  } else if (t.dataset.cat) {
    A.draft.categories = { ...A.draft.categories, [t.dataset.cat]: t.checked };
  } else if (t.dataset.setBool) {
    A.draft[t.dataset.setBool] = t.checked;
  } else if (t.dataset.rulePro || t.dataset.globalCommission !== undefined) {
    const dirty = $('#cm-dirty');
    if (dirty) dirty.textContent = 'Alterações não salvas';
  }
}

/** Serviços e equipe salvam ao sair do campo (change). */
export async function onChange(e) {
  const t = e.target;
  const svcRow = t.closest('[data-svc]');
  const proRow = t.closest('[data-pro]');
  try {
    if (svcRow && t.dataset.svcField) {
      const f = t.dataset.svcField;
      const value = f === 'active' ? t.checked : f === 'price' || f === 'duration' ? Number(t.value) : t.value;
      const saved = await api(`/api/admin/services/${svcRow.dataset.svc}`, { method: 'PUT', body: { [f]: value } });
      Object.assign(A.data.services.find((s) => s.id === saved.id), saved);
      svcRow.classList.toggle('inactive', !saved.active);
      toast(`${saved.name} salvo.`);
    } else if (proRow && t.dataset.proField) {
      const f = t.dataset.proField;
      const saved = await api(`/api/admin/professionals/${proRow.dataset.pro}`, { method: 'PUT', body: { [f]: f === 'active' ? t.checked : t.value } });
      Object.assign(A.data.professionals.find((p) => p.id === saved.id), saved);
      toast(`${saved.name} salvo.`);
      if (f === 'email') load();
    }
  } catch (err) {
    toast(err.message, 'err');
    load();
  }
}
