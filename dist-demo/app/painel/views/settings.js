// Administração do estabelecimento: aparência, serviços, profissionais, equipe e permissões, segurança e auditoria.
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, closeSheet, confirmSheet, openSheet, toast } from '../../shared/ui.js';
import { duration, esc } from '../../shared/utils.js';
import { api, can, P, shell } from '../state.js';

const TABS = [
  ['aparencia', 'Aparência', 'palette', 'settings.manage'],
  ['servicos', 'Serviços e preços', 'tag', 'catalog.manage'],
  ['profissionais', 'Profissionais', 'scissors', 'catalog.manage'],
  ['equipe', 'Equipe e permissões', 'users', 'staff.manage'],
  ['seguranca', 'Segurança', 'shield', 'staff.manage'],
  ['auditoria', 'Auditoria', 'list', 'audit.view'],
];
const A = { tab: null, draft: null, team: null };
let view = null;
const DAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function render(el) {
  view = el;
  const tabs = TABS.filter(([, , , perm]) => can(perm));
  if (!tabs.some(([id]) => id === A.tab)) A.tab = tabs[0]?.[0];
  el.innerHTML = `
    <section class="page-head compact"><h1>Administração</h1></section>
    <nav class="subtabs scroll-x no-swipe" role="tablist">${tabs.map(([id, label, ico]) => `<button role="tab" aria-selected="${A.tab === id}" class="${A.tab === id ? 'active' : ''}" data-action="tab" data-tab="${id}">${icon(ico)} ${label}</button>`).join('')}</nav>
    <div id="adm-body"></div>`;
  draw();
}

function draw() {
  const box = $('#adm-body');
  if (!box) return;
  ({ aparencia: appearance, servicos: services, profissionais: pros, equipe: team, seguranca: security, auditoria: auditLog })[A.tab]?.(box);
}

/* ───────────── Aparência ───────────── */
function appearance(box) {
  const s = A.draft = A.draft || structuredClone(P.catalog.settings);
  const seg = (key, opts) => `<div class="seg seg--wide">${opts.map(([v, l]) => `<button type="button" class="${s[key] === v ? 'on' : ''}" data-set-seg="${key}" data-value="${v}">${l}</button>`).join('')}</div>`;
  const text = (key, label, max, hint = '') => `<label class="field"><span>${label}${hint ? ` <small class="muted">${hint}</small>` : ''}</span><div class="input"><input data-set="${key}" maxlength="${max}" value="${esc(s[key])}" /></div></label>`;
  box.innerHTML = `<div class="admin-grid">
    <section class="card form-card">
      <h2>Marca e textos</h2>
      <div class="field-row">${text('studioName', 'Nome do estabelecimento', 80)}${text('monogram', 'Monograma', 4, 'até 4 letras')}</div>
      ${text('heroTitle', 'Título da página inicial', 80)}
      ${text('heroHighlight', 'Trecho destacado no título', 40, 'precisa aparecer no título')}
      <label class="field"><span>Subtítulo</span><div class="input textarea"><textarea data-set="heroSubtitle" maxlength="240" rows="2">${esc(s.heroSubtitle)}</textarea></div></label>
      <h2>Visual</h2>
      <div class="field"><span>Tema</span>${seg('theme', [['dark', 'Escuro'], ['light', 'Claro']])}</div>
      <div class="field-row">
        <label class="field"><span>Cor da barbearia</span><div class="input color"><input type="color" data-set="accentBarber" value="${s.accentBarber}" /><code>${s.accentBarber}</code></div></label>
        <label class="field"><span>Cor da tatuagem</span><div class="input color"><input type="color" data-set="accentTattoo" value="${s.accentTattoo}" /><code>${s.accentTattoo}</code></div></label>
      </div>
      <div class="field"><span>Cantos</span>${seg('radius', [['sharp', 'Retos'], ['soft', 'Suaves'], ['round', 'Arredondados']])}</div>
      <div class="field"><span>Tipografia</span>${seg('font', [['classic', 'Clássica'], ['modern', 'Moderna'], ['bold', 'Marcante']])}</div>
      <h2>Funcionamento</h2>
      <div class="toggles">
        <label class="switch-row"><span>Barbearia no site</span><span class="switch"><input type="checkbox" data-cat="barber" ${s.categories.barber ? 'checked' : ''} /><span></span></span></label>
        <label class="switch-row"><span>Tatuagem no site</span><span class="switch"><input type="checkbox" data-cat="tattoo" ${s.categories.tattoo ? 'checked' : ''} /><span></span></span></label>
        <label class="switch-row"><span>Aviso de sinal de 30% na tatuagem</span><span class="switch"><input type="checkbox" data-set-bool="tattooDepositNote" ${s.tattooDepositNote ? 'checked' : ''} /><span></span></span></label>
      </div>
      <label class="field"><span>Cliente pode cancelar/remarcar pelo site até <small class="muted">(horas antes)</small></span><div class="input"><input type="number" inputmode="numeric" min="0" max="168" data-set-num="cancelNoticeHours" value="${s.cancelNoticeHours}" /></div></label>
      <div class="form-actions">
        <button class="btn btn--ghost" data-action="appearance-reset">Descartar</button>
        <button class="btn btn--primary" data-action="appearance-save">${icon('check')} Salvar</button>
      </div>
    </section>
    <aside class="card preview-card">${preview()}</aside>
  </div>`;
}

function preview() {
  const s = A.draft;
  return `<h3>Prévia</h3>
    <div class="preview">
      <div class="pv-top"><span class="brand-mark">${esc(s.monogram)}</span><b>${esc(s.studioName)}</b></div>
      <p class="pv-title">${esc(s.heroTitle).replace(esc(s.heroHighlight), `<em>${esc(s.heroHighlight)}</em>`)}</p>
      <div class="pv-row"><span class="slot">10:00</span><span class="slot selected">10:30</span><span class="slot" aria-disabled="true">11:00</span></div>
      <span class="btn btn--primary sm">Reservar</span>
    </div>
    <p class="muted small">O painel também mostra as mudanças enquanto você edita. Os clientes só veem depois de salvar.</p>`;
}

function livePreview() {
  P.catalog.settings = { ...P.catalog.settings, ...A.draft };
  shell.applyTheme();
  const pv = $('.preview-card');
  if (pv) pv.innerHTML = preview();
}

/* ───────────── Serviços ───────────── */
function services(box) {
  const durations = Array.from({ length: 40 }, (_, i) => (i + 1) * 15);
  box.innerHTML = `<p class="hint">${icon('info')} Salvo ao sair do campo. Agendamentos feitos mantêm o preço da época.</p>
    ${['barber', 'tattoo'].map((cat) => `<section class="card table-card">
      <header class="card-head"><h2>${icon(cat === 'barber' ? 'scissors' : 'needle')} ${cat === 'barber' ? 'Barbearia' : 'Tatuagem'}</h2>
        <button class="btn btn--ghost sm" data-action="svc-new" data-cat="${cat}">${icon('plus')} Novo</button></header>
      <ul class="edit-cards">${P.catalog.services.filter((s) => s.category === cat).map((s) => `<li class="edit-card ${s.active ? '' : 'inactive'}" data-svc="${esc(s.id)}">
        <div class="ec-row">
          <div class="input grow"><input data-f="name" value="${esc(s.name)}" maxlength="80" aria-label="Nome" /></div>
          <label class="switch" title="Ativo"><input type="checkbox" data-f="active" ${s.active ? 'checked' : ''} aria-label="Ativo" /><span></span></label>
        </div>
        <div class="input"><input data-f="description" value="${esc(s.description)}" maxlength="240" placeholder="Descrição" aria-label="Descrição" /></div>
        <div class="ec-row">
          <div class="input"><select data-f="duration" aria-label="Duração">${durations.map((d) => `<option value="${d}" ${d === s.duration ? 'selected' : ''}>${duration(d)}</option>`).join('')}</select></div>
          <div class="input money">R$<input data-f="price" type="number" inputmode="decimal" min="0" step="5" value="${s.price}" aria-label="Preço" /></div>
          <div class="input"><select data-f="recurrence" aria-label="Recorrência"><option value="recurring" ${s.recurrence === 'recurring' ? 'selected' : ''}>Recorrente</option><option value="sporadic" ${s.recurrence === 'sporadic' ? 'selected' : ''}>Esporádico</option></select></div>
          <div class="input days"><input data-f="expectedDays" type="number" inputmode="numeric" min="1" max="730" value="${s.expected_days ?? ''}" ${s.recurrence === 'sporadic' ? 'disabled' : ''} aria-label="Volta a cada (dias)" /><span>dias</span></div>
        </div>
      </li>`).join('')}</ul>
    </section>`).join('')}`;
}

/* ───────────── Profissionais ───────────── */
function pros(box) {
  box.innerHTML = `<div class="card-head flush"><p class="hint">${icon('info')} Para ligar um profissional à conta Google dele, convide-o em "Equipe e permissões".</p>
    <button class="btn btn--ghost sm" data-action="pro-new">${icon('plus')} Novo profissional</button></div>
    <ul class="edit-cards">${P.catalog.professionals.map((p) => `<li class="card edit-card ${p.active ? '' : 'inactive'}" data-pro="${esc(p.id)}">
      <div class="ec-row">${avatar(p, 'sm')}
        <div class="input grow"><input data-pf="name" value="${esc(p.name)}" maxlength="80" aria-label="Nome" /></div>
        <label class="switch" title="Ativo"><input type="checkbox" data-pf="active" ${p.active ? 'checked' : ''} aria-label="Ativo" /><span></span></label>
      </div>
      <div class="ec-row">
        <div class="input grow"><input data-pf="title" value="${esc(p.title)}" maxlength="60" placeholder="Cargo" aria-label="Cargo" /></div>
        <div class="input"><select data-pf="slotStep" aria-label="Grade de horários">${[15, 30, 45, 60].map((n) => `<option value="${n}" ${p.slot_step === n ? 'selected' : ''}>Grade de ${n} min</option>`).join('')}</select></div>
      </div>
      <details><summary>Horário de funcionamento</summary>
        <ul class="hours">${DAYS.map((d, i) => { const h = p.hours[i]; return `<li data-day="${i}">
          <label class="check-row"><input type="checkbox" data-open ${h ? 'checked' : ''} /><span>${d}</span></label>
          <input type="time" step="900" data-h="0" value="${h ? h[0] : '09:00'}" ${h ? '' : 'disabled'} aria-label="${d} abre" />
          <input type="time" step="900" data-h="1" value="${h ? h[1] : '18:00'}" ${h ? '' : 'disabled'} aria-label="${d} fecha" /></li>`; }).join('')}</ul>
        <button class="btn btn--ghost sm" data-action="save-hours">${icon('check')} Salvar horários</button>
      </details>
    </li>`).join('')}</ul>`;
}

/* ───────────── Equipe e permissões ───────────── */
async function team(box) {
  box.innerHTML = '<div class="card sk-card"><span class="sk sk-line"></span></div>';
  try { A.team = await api('/team'); } catch (err) { toast(err.message, 'err'); return; }
  const t = A.team;
  const assignable = t.roles.filter((r) => r.assignable);
  box.innerHTML = `
    <section class="card pad">
      <h2>${icon('user-plus')} Convidar para a equipe</h2>
      <p class="muted small">A pessoa recebe um link pessoal (válido por 7 dias) e entra com a conta Google do e-mail convidado. Ninguém escolhe o próprio papel.</p>
      <form class="form" id="inv-form">
        <div class="field-row three">
          <label class="field"><span>E-mail Google</span><div class="input">${icon('mail')}<input id="inv-email" type="email" required autocomplete="off" /></div></label>
          <label class="field"><span>Papel</span><div class="input"><select id="inv-role">${assignable.map((r) => `<option value="${r.id}">${esc(r.label)}</option>`).join('')}</select></div></label>
          <label class="field" id="inv-pro-box"><span>Profissional da agenda</span><div class="input"><select id="inv-pro"><option value="">—</option>${P.catalog.professionals.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></div></label>
        </div>
        <div class="form-actions"><button class="btn btn--primary" type="submit">${icon('user-plus')} Gerar convite</button></div>
      </form>
      ${t.invites.length ? `<h3>Convites pendentes</h3><ul class="card-list">${t.invites.map((i) => `<li class="row-item">${icon('mail')}<span class="ri-main"><b>${esc(i.email)}</b><small class="muted">${esc(i.roleLabel)} · expira ${new Date(i.expiresAt).toLocaleDateString('pt-BR')}</small></span>
        <button class="btn btn--ghost sm" data-action="inv-revoke" data-id="${esc(i.id)}">Revogar</button></li>`).join('')}</ul>` : ''}
    </section>
    <section class="card pad">
      <h2>${icon('users')} Equipe (${t.members.filter((m) => m.status === 'active').length})</h2>
      <ul class="card-list">${t.members.filter((m) => m.status === 'active').map((m) => `<li class="member">
        <div class="row-item">${avatar(m, 'sm')}<span class="ri-main"><b>${esc(m.name)}${m.self ? ' <span class="tag-muted">você</span>' : ''}</b>
          <small class="muted">${esc(m.email)} · ${esc(m.roleLabel)}${m.mfa ? ' · 2 etapas ✓' : ''}${m.calendarLinked ? ' · agenda Google ✓' : ''}</small></span>
          ${m.manageable ? `<button class="btn btn--ghost sm" data-action="member" data-id="${esc(m.userId)}">Editar</button>` : ''}</div>
      </li>`).join('')}</ul>
    </section>`;
  const role = $('#inv-role', box), proBox = $('#inv-pro-box', box);
  const sync = () => { proBox.hidden = role.value !== 'professional'; };
  role.addEventListener('change', sync); sync();
  $('#inv-form', box).addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const r = await api('/team/invites', { method: 'POST', body: { email: $('#inv-email', box).value, role: role.value, proId: $('#inv-pro', box).value || null } });
        inviteLinkSheet(r.url, $('#inv-email', box).value);
        draw();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

function inviteLinkSheet(url, email) {
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('user-plus')}</span><div><h2>Convite criado</h2><p class="muted">Envie este link para ${esc(email)}. Ele aparece só agora.</p></div></div>
    <div class="input"><input id="inv-url" value="${esc(url)}" readonly aria-label="Link do convite" /></div>
    <div class="modal-actions sticky-foot">
      <a class="btn btn--wa" href="https://wa.me/?text=${encodeURIComponent(`Convite para a equipe: ${url}`)}" target="_blank" rel="noopener">${icon('whatsapp')} Enviar pelo WhatsApp</a>
      <button class="btn btn--primary" id="inv-copy">${icon('note')} Copiar link</button>
    </div>`, { label: 'Convite' });
  $('#inv-copy', body).onclick = async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copiado.'); } catch { $('#inv-url', body).select(); toast('Selecione e copie o link.', 'info'); }
  };
}

function memberSheet(m) {
  const t = A.team;
  const assignable = t.roles.filter((r) => r.assignable);
  const defaults = new Set(t.roles.find((r) => r.id === m.role)?.defaults || []);
  const add = new Set(m.permsAdd), remove = new Set(m.permsRemove);
  const body = openSheet(`
    <div class="modal-head">${avatar(m, 'lg')}<div><h2>${esc(m.name)}</h2><p class="muted">${esc(m.email)}</p></div></div>
    <form class="form" id="mem-form">
      <div class="field-row">
        <label class="field"><span>Papel</span><div class="input"><select id="m-role">${assignable.map((r) => `<option value="${r.id}" ${r.id === m.role ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select></div></label>
        <label class="field"><span>Profissional da agenda</span><div class="input"><select id="m-pro"><option value="">—</option>${P.catalog.professionals.map((p) => `<option value="${esc(p.id)}" ${p.id === m.proId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></label>
      </div>
      <h3>Permissões</h3>
      <p class="muted small">Marcadas pelo papel por padrão; ajuste o que for preciso. "Convidar equipe" é exclusiva do proprietário.</p>
      <ul class="perm-list">${t.perms.filter((p) => p.grantable).map((p) => {
        const on = (defaults.has(p.id) && !remove.has(p.id)) || add.has(p.id);
        return `<li><label class="switch-row"><span>${esc(p.label)}${defaults.has(p.id) ? ' <small class="muted">(padrão)</small>' : ''}</span><span class="switch"><input type="checkbox" data-perm="${p.id}" ${on ? 'checked' : ''} /><span></span></span></label></li>`;
      }).join('')}</ul>
      <div class="modal-actions sticky-foot">
        <button type="button" class="btn btn--ghost" id="m-sessions">${icon('logout')} Encerrar sessões</button>
        <button type="button" class="btn btn--danger" id="m-remove">${icon('trash')} Remover</button>
        <button class="btn btn--primary" type="submit">${icon('check')} Salvar</button>
      </div>
    </form>`, { label: 'Membro da equipe' });
  $('#mem-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const role = $('#m-role', body).value;
    const def = new Set(t.roles.find((r) => r.id === role)?.defaults || []);
    const checked = new Set($$('[data-perm]', body).filter((i) => i.checked).map((i) => i.dataset.perm));
    const permsAdd = [...checked].filter((p) => !def.has(p));
    const permsRemove = [...def].filter((p) => !checked.has(p) && p !== 'staff.manage');
    await busy(e.submitter, async () => {
      try { await api(`/team/members/${m.userId}`, { method: 'PATCH', body: { role, proId: $('#m-pro', body).value || null, permsAdd, permsRemove } }); closeSheet({ silent: true }); toast('Permissões atualizadas.'); draw(); } catch (err) { toast(err.message, 'err'); }
    });
  });
  $('#m-sessions', body).onclick = (e) => busy(e.currentTarget, async () => { try { const r = await api(`/team/members/${m.userId}/revoke-sessions`, { method: 'POST' }); toast(`${r.count} sessão(ões) encerrada(s).`); } catch (err) { toast(err.message, 'err'); } });
  $('#m-remove', body).onclick = async () => {
    if (!await confirmSheet({ title: `Remover ${m.name}?`, text: 'O acesso ao painel é encerrado na hora. Os atendimentos e registros continuam.', confirm: 'Remover da equipe', danger: true })) return;
    try { await api(`/team/members/${m.userId}`, { method: 'DELETE' }); toast('Membro removido.'); draw(); } catch (err) { toast(err.message, 'err'); }
  };
  // Papel novo muda os padrões marcados
  $('#m-role', body).addEventListener('change', (e) => {
    const def = new Set(t.roles.find((r) => r.id === e.target.value)?.defaults || []);
    $$('[data-perm]', body).forEach((i) => { i.checked = def.has(i.dataset.perm); });
  });
}

/* ───────────── Segurança ───────────── */
function security(box) {
  const s = P.catalog.settings;
  box.innerHTML = `<section class="card pad form-card">
    <h2>${icon('shield')} Política de acesso</h2>
    <label class="switch-row big"><span><b>Exigir verificação em duas etapas</b><small class="muted">Proprietário e gerentes precisarão de um código do aplicativo autenticador ao entrar. Ative primeiro na sua conta (Minha conta).</small></span>
      <span class="switch"><input type="checkbox" id="req-mfa" ${s.requireMfaPrivileged ? 'checked' : ''} /><span></span></span></label>
    <ul class="checklist">
      <li>${icon('check')} Sessões do painel separadas das do site, expiram após 2 h sem uso (12 h no máximo).</li>
      <li>${icon('check')} Cookies HttpOnly, SameSite=Strict, restritos à API do painel.</li>
      <li>${icon('check')} Toda ação é verificada no servidor de acordo com o papel e as permissões.</li>
      <li>${icon('check')} Operações importantes ficam registradas na auditoria.</li>
    </ul>
  </section>`;
  $('#req-mfa', box).addEventListener('change', async (e) => {
    e.target.disabled = true;
    try { await api('/settings', { method: 'PUT', body: { requireMfaPrivileged: e.target.checked } }); await shell.reloadCatalog(); toast('Política atualizada.'); } catch (err) { toast(err.message, 'err'); e.target.checked = !e.target.checked; }
    e.target.disabled = false;
  });
}

/* ───────────── Auditoria ───────────── */
const ACTION_LABEL = {
  login: 'Entrou no painel', logout: 'Saiu', 'login.denied': 'Login recusado', 'invite.created': 'Convite criado', 'invite.accepted': 'Convite aceito', 'invite.revoked': 'Convite revogado',
  'member.updated': 'Permissões alteradas', 'member.removed': 'Membro removido', 'member.sessions_revoked': 'Sessões encerradas', 'settings.updated': 'Configurações alteradas',
  'service.updated': 'Serviço alterado', 'service.created': 'Serviço criado', 'professional.updated': 'Profissional alterado', 'professional.created': 'Profissional criado',
  'commissions.updated': 'Comissões alteradas', 'booking.created': 'Atendimento criado', 'booking.cancelled': 'Atendimento cancelado', 'booking.rescheduled': 'Atendimento remarcado',
  'booking.completed': 'Atendimento concluído', 'booking.no_show': 'Falta registrada', 'block.created': 'Horário bloqueado', 'block.deleted': 'Bloqueio removido',
  'client.created': 'Cliente cadastrado', 'client.updated': 'Cliente alterado', 'client.do_not_contact': 'Marcado "não contatar"', 'client.consent_self': 'Cliente mudou preferência',
  'crm.template_saved': 'Modelo salvo', 'crm.rules_saved': 'Regras do CRM salvas', 'crm.cooldown_override': 'Contato antes da carência', 'mfa.enabled': 'Ativou 2 etapas', 'mfa.disabled': 'Desativou 2 etapas',
};
async function auditLog(box) {
  box.innerHTML = '<div class="card sk-card"><span class="sk sk-line"></span></div>';
  try {
    const { items } = await api('/audit');
    box.innerHTML = `<section class="card pad"><ul class="history-list">${items.map((i) => `<li><span class="hl-date">${new Date(i.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}<small>${new Date(i.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small></span>
      <span class="hl-main"><b>${esc(ACTION_LABEL[i.action] || i.action)}</b><small class="muted">${esc(i.actor_name || 'sistema')}${i.ip ? ` · ${esc(i.ip)}` : ''}</small></span></li>`).join('') || '<li class="muted">Sem registros.</li>'}</ul></section>`;
  } catch (err) { toast(err.message, 'err'); }
}

/* ───────────── Ações ───────────── */
async function reload() { await shell.reloadCatalog(); draw(); }

export const actions = {
  tab(el) {
    if (A.tab === 'aparencia') { A.draft = null; shell.reloadCatalog().then(() => shell.applyTheme()); }
    A.tab = el.dataset.tab;
    $$('.subtabs button').forEach((b) => { b.classList.toggle('active', b === el); b.setAttribute('aria-selected', b === el); });
    draw();
  },
  'appearance-reset'() { A.draft = null; shell.reloadCatalog().then(() => { shell.applyTheme(); draw(); }); },
  async 'appearance-save'(el) {
    await busy(el, async () => {
      try { await api('/settings', { method: 'PUT', body: A.draft }); A.draft = null; await reload(); shell.applyTheme(); shell.render(); toast('Aparência salva. O site já mostra as mudanças.'); } catch (err) { toast(err.message, 'err'); }
    });
  },
  async 'svc-new'(el) {
    await busy(el, async () => { try { await api('/services', { method: 'POST', body: { category: el.dataset.cat, name: 'Novo serviço', duration: 30, price: 0 } }); await reload(); toast('Serviço criado. Ajuste nome, duração e preço.'); } catch (err) { toast(err.message, 'err'); } });
  },
  async 'pro-new'(el) {
    const cat = P.catalog.settings.categories.barber ? 'barber' : 'tattoo';
    await busy(el, async () => { try { await api('/professionals', { method: 'POST', body: { name: 'Novo profissional', category: cat } }); await reload(); toast('Profissional criado.'); } catch (err) { toast(err.message, 'err'); } });
  },
  async 'save-hours'(el) {
    const li = el.closest('[data-pro]');
    const hours = {};
    for (const row of $$('[data-day]', li)) hours[row.dataset.day] = row.querySelector('[data-open]').checked ? [row.querySelector('[data-h="0"]').value, row.querySelector('[data-h="1"]').value] : null;
    await busy(el, async () => { try { await api(`/professionals/${li.dataset.pro}`, { method: 'PUT', body: { hours } }); await shell.reloadCatalog(); toast('Horários salvos.'); } catch (err) { toast(err.message, 'err'); } });
  },
  async 'inv-revoke'(el) { await busy(el, async () => { try { await api(`/team/invites/${el.dataset.id}`, { method: 'DELETE' }); draw(); } catch (err) { toast(err.message, 'err'); } }); },
  member(el) { const m = A.team.members.find((x) => x.userId === el.dataset.id); if (m) memberSheet(m); },
};

export function onInput(e) {
  const t = e.target;
  if (A.tab !== 'aparencia' || !A.draft) return;
  if (t.dataset.set) { A.draft[t.dataset.set] = t.value; if (t.type === 'color') t.nextElementSibling.textContent = t.value; livePreview(); }
  if (t.dataset.setNum) A.draft[t.dataset.setNum] = Number(t.value);
}

export async function onChange(e) {
  const t = e.target;
  if (A.tab === 'aparencia' && A.draft) {
    if (t.dataset.cat) A.draft.categories = { ...A.draft.categories, [t.dataset.cat]: t.checked };
    if (t.dataset.setBool) A.draft[t.dataset.setBool] = t.checked;
    return;
  }
  const row = t.closest('[data-svc]');
  if (row && t.dataset.f) {
    const f = t.dataset.f;
    const value = f === 'active' ? t.checked : ['price', 'duration'].includes(f) ? Number(t.value) : f === 'expectedDays' ? (t.value ? Number(t.value) : null) : t.value;
    if (f === 'recurrence') row.querySelector('[data-f=expectedDays]').disabled = value === 'sporadic';
    try { await api(`/services/${row.dataset.svc}`, { method: 'PUT', body: { [f]: value } }); row.classList.toggle('inactive', f === 'active' ? !value : row.classList.contains('inactive')); await shell.reloadCatalog(); toast('Serviço salvo.'); } catch (err) { toast(err.message, 'err'); }
    return;
  }
  const prow = t.closest('[data-pro]');
  if (prow && t.dataset.pf) {
    const f = t.dataset.pf;
    try { await api(`/professionals/${prow.dataset.pro}`, { method: 'PUT', body: { [f]: f === 'active' ? t.checked : f === 'slotStep' ? Number(t.value) : t.value } }); await shell.reloadCatalog(); toast('Profissional salvo.'); } catch (err) { toast(err.message, 'err'); }
    return;
  }
  if (t.dataset.open !== undefined) {
    const row2 = t.closest('[data-day]');
    row2.querySelectorAll('input[type=time]').forEach((i) => { i.disabled = !t.checked; });
  }
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-set-seg]');
  if (!b || P.route !== 'admin' || !A.draft) return;
  A.draft[b.dataset.setSeg] = b.dataset.value;
  $$(`[data-set-seg="${b.dataset.setSeg}"]`).forEach((x) => x.classList.toggle('on', x === b));
  livePreview();
});
