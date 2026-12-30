// Colaboradores: uma ficha única com dados, serviços, horários, ausências, comissão e acesso.
import { addDays, date, dayOf, esc, plural, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, bindPhotos, busy, checkbox, empty, field, invalid, loading, onSubmit, parseNumber, photoField, toast, toggle } from '../../shared/ui.js';
import { api, can, loadCatalog, T } from '../session.js';
import { bindHours, hoursEditor, pair, readHours } from './hours.js';
import { invite } from './settings.js';

const L = { q: '', off: false };
let list = [];
export async function render(el, id) {
  if (id) { if (!list.length || id !== 'novo') list = (await api('pros')).pros; const p = list.find((x) => x.id === id); if (p || id === 'novo') return form(el, p); el.innerHTML = `<div class="card">${empty('user', 'Colaborador não encontrado.', '<a class="btn" href="#/colaboradores">Ver colaboradores</a>')}</div>`; return undefined; }
  el.innerHTML = `<div class="page"><div class="page-head"><h1>Colaboradores</h1><a class="btn primary" href="#/colaboradores/novo">${icon('user-plus')} <span>Novo<span class="hide-sm"> colaborador</span></span></a></div><div class="search">${icon('search')}<input class="input" type="search" id="q" value="${esc(L.q)}" placeholder="Nome ou especialidade" aria-label="Buscar colaborador" /></div><div class="chips" id="chips"></div><div id="list">${loading(3)}</div></div>`;
  $('#q', el).oninput = (e) => { L.q = e.target.value; draw(); };
  $('#chips', el).onclick = (e) => { if (e.target.closest('button')) { L.off = !L.off; draw(); } };
  list = (await api('pros')).pros;
  return draw();
}
const fold = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
function draw() {
  const box = $('#list');
  if (!box) return;
  const off = list.filter((p) => !p.active).length, today = todayKey();
  $('#chips').innerHTML = off || L.off ? `<button class="chip" aria-pressed="${L.off}">Inativos <span class="muted">${off}</span></button>` : '';
  const show = list.filter((p) => p.active !== L.off && fold(`${p.name} ${p.title}`).includes(fold(L.q)));
  box.innerHTML = show.length ? `<div class="card"><ul>${show.map((p) => { const away = p.timeOff.find((t) => t.from <= today && today <= t.to); return `<li><a class="row ${p.active ? '' : 'off'}" href="#/colaboradores/${esc(p.id)}">${avatar(p)}<span class="grow"><span class="title">${esc(p.name)}</span><span class="small muted">${esc(p.title || 'Sem especialidade')} · ${p.services.length ? plural(p.services.length, 'serviço') : 'sem serviços, não aparece no site'}</span></span>${away ? `<span class="tag warn">Ausente até ${date.short(away.to)}</span>` : p.canLogin && p.lastLoginAt ? '' : `<span class="tag hide-sm">${p.email ? 'Ainda não entrou' : 'Sem acesso'}</span>`}${icon('right')}</a></li>`; }).join('')}</ul></div>` : `<div class="card">${empty('users', list.length ? 'Nenhum colaborador encontrado.' : 'Cadastre quem atende para abrir a agenda.')}</div>`;
}

function form(el, p) {
  const pct = can('commissions.manage'), services = T.cat.services.filter((s) => s.active || p?.services.includes(s.id)), dflt = T.cat.settings.defaultCommission;
  const section = (title, body, hint = '') => `<fieldset class="card pad"><h2>${title}</h2>${hint ? `<p class="small muted" style="margin-top:-8px">${hint}</p>` : ''}${body}</fieldset>`;
  const breakLine = ([a, b] = ['12:00', '13:00']) => `<div class="line" data-break>${pair(a, b, 'Intervalo')}<button type="button" class="icon-btn" data-rm aria-label="Remover intervalo">${icon('trash')}</button></div>`;
  const offLine = (t = { from: addDays(todayKey(), 1), to: addDays(todayKey(), 1), reason: '' }) => `<div class="card pad stack tight" data-off><div class="cols" style="grid-template-columns:1fr 1fr;gap:8px"><input class="input" type="date" value="${t.from}" aria-label="Ausente de" /><input class="input" type="date" value="${t.to}" aria-label="Ausente até" /></div><div class="line"><input class="input" value="${esc(t.reason)}" maxlength="80" placeholder="Motivo (opcional)" aria-label="Motivo da ausência" /><button type="button" class="icon-btn" data-rm aria-label="Remover ausência">${icon('trash')}</button></div></div>`;
  const groups = T.cat.categories.map((c) => [c, services.filter((s) => s.category_id === c.id)]).filter(([, l]) => l.length);
  el.innerHTML = `<div class="narrow page" style="gap:16px"><a class="link" href="#/colaboradores" style="justify-self:start">${icon('left')} Colaboradores</a><h1>${p ? esc(p.name) : 'Novo colaborador'}</h1>
    <form class="form" novalidate>
    ${section('Dados', `${photoField('photo', 'Foto', { name: p?.name || '', photo: p?.photo })}${field('name', 'Nome', { value: p?.name, attrs: 'maxlength="80" autocomplete="off"' })}${field('title', 'Especialidade', { value: p?.title, attrs: 'maxlength="60" ' })}${field('bio', 'Descrição', { type: 'textarea', value: p?.bio, optional: true, attrs: 'maxlength="400"', hint: 'Aparece na página do estabelecimento.' })}`)}
    ${section('Serviços que realiza', groups.length ? `<div data-field="services">${groups.map(([c, l]) => `<h3 class="small muted" style="margin-top:8px">${esc(c.name)}</h3>${l.map((s) => checkbox('service', esc(s.name), p ? p.services.includes(s.id) : groups.length === 1, { value: s.id })).join('')}`).join('')}</div>` : '<p class="small muted">Nenhum serviço cadastrado ainda.</p>')}
    ${section('Horário de trabalho', `${hoursEditor(p?.hours || T.cat.settings.hours || {})}<div class="field" data-field="breaks"><span class="label">Intervalos</span><div class="lines" id="breaks">${(p?.breaks || []).map(breakLine).join('')}</div><button type="button" class="link" id="add-break" style="justify-self:start">${icon('plus')} Adicionar intervalo</button></div>${field('slotStep', 'Mostrar horários a cada', { type: 'select', options: [[15, '15 minutos'], [30, '30 minutos'], [45, '45 minutos'], [60, '1 hora']], value: p?.slot_step || 30 })}`)}
    ${section('Dias de indisponibilidade', `<div class="field" data-field="timeOff"><div class="lines" id="off">${(p?.timeOff || []).map(offLine).join('')}</div><button type="button" class="link" id="add-off" style="justify-self:start">${icon('plus')} Adicionar folga ou férias</button></div>`, 'Folgas, férias, cursos. O site deixa de oferecer horários nesses dias.')}
    ${pct ? section('Comissão', `${field('commission', 'Comissão padrão', { value: p?.commission ?? '', suffix: '%', attrs: `inputmode="decimal" autocomplete="off" placeholder="${dflt}"`, hint: `Em branco, vale a da casa (${dflt}%).` })}<details ${Object.keys(p?.commissions || {}).length ? 'open' : ''}><summary class="link" style="cursor:pointer">Comissão diferente por serviço</summary><div data-field="commissions">${services.map((s) => `<label class="pct-row"><span>${esc(s.name)}</span><span class="with-prefix"><input class="input" data-pct="${esc(s.id)}" inputmode="decimal" autocomplete="off" value="${p?.commissions?.[s.id] ?? ''}" placeholder="padrão" aria-label="Comissão de ${esc(s.name)}" /><span>%</span></span></label>`).join('')}</div></details>`, 'Vale para os próximos atendimentos. O que já foi realizado não muda.') : ''}
    ${section('Acesso à Gestão', `${field('email', T.cat.localLogin ? 'E-mail' : 'E-mail Google', { type: 'email', value: p?.email, optional: true, attrs: 'autocomplete="off"', hint: 'Opcional. Com este e-mail a pessoa entra na Gestão e vê só a própria agenda e as próprias comissões.' })}${p?.email ? `<p class="small muted">${p.lastLoginAt ? `Último acesso em ${date.full(dayOf(p.lastLoginAt))}` : 'Ainda não entrou'}${p.calendar === 'linked' ? ' · Google Agenda conectada' : p.calendar === 'error' ? ' · Google Agenda precisa ser reconectada' : ''}</p>${T.cat.localLogin && can('staff.manage') ? `<div><button type="button" class="btn" id="invite">${icon('key')} Link de acesso</button></div>` : ''}` : ''}`)}
    ${p ? section('Situação', toggle('active', 'Ativo', p.active, 'Inativo sai do site e perde o acesso. O histórico é mantido.')) : ''}
    <button class="btn primary" type="submit">Salvar colaborador</button></form></div>`;
  bindPhotos(el, 'photo', { max: 600 }); bindHours(el);
  $('#add-break', el).onclick = () => $('#breaks', el).insertAdjacentHTML('beforeend', breakLine());
  $('#add-off', el).onclick = () => $('#off', el).insertAdjacentHTML('beforeend', offLine());
  el.addEventListener('click', (e) => { if (e.target.closest('[data-rm]')) e.target.closest('[data-break], [data-off]').remove(); });
  if ($('#invite', el)) $('#invite', el).onclick = (e) => busy(e.currentTarget, () => invite(`pros/${p.id}/invite`, p.name));
  onSubmit(el, async (f) => {
    const bad = {}, num = (v) => { const n = parseNumber(v); return n !== null && !(n >= 0 && n <= 100) ? undefined : n; };
    if (f.name.value.trim().length < 2) bad.name = 'Informe o nome';
    const body = { name: f.name.value, title: f.title.value, bio: f.bio.value, photo: f.photo.value || null, email: f.email.value.trim() || null, slotStep: Number(f.slotStep.value), hours: readHours(el), services: $$('[name=service]:checked', el).map((i) => i.value),
      breaks: $$('[data-break]', el).map((l) => $$('select', l).map((s) => s.value)), timeOff: $$('[data-off]', el).map((l) => { const [a, b, r] = $$('input', l); return { from: a.value, to: b.value, reason: r.value }; }) };
    if (body.breaks.some(([a, b]) => b <= a)) bad.breaks = 'O fim do intervalo precisa ser depois do início';
    if (body.timeOff.some((t) => !t.from || !t.to || t.to < t.from)) bad.timeOff = 'Confira as datas de ausência';
    if (pct) {
      body.commission = num(f.commission.value); body.commissions = Object.fromEntries($$('[data-pct]', el).map((i) => [i.dataset.pct, num(i.value)]));
      if (body.commission === undefined) bad.commission = 'Use um valor de 0 a 100';
      if (Object.values(body.commissions).includes(undefined)) bad.commissions = 'Use valores de 0 a 100';
    }
    if (p) body.active = f.active.checked;
    if (Object.keys(bad).length) throw invalid(bad);
    const r = await api(p ? `pros/${p.id}` : 'pros', { method: p ? 'PATCH' : 'POST', body });
    await loadCatalog(); list = [];
    location.hash = '#/colaboradores';
    toast(r.conflicts ? `Salvo. ${plural(r.conflicts, 'atendimento marcado ficou', 'atendimentos marcados ficaram')} fora do novo horário: remarque na agenda.` : 'Colaborador salvo.', r.conflicts ? 'bad' : 'ok');
  });
}
