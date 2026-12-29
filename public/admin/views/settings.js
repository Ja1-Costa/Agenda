// Configurações do estabelecimento, em seções. Layout, tipografia e componentes não são editáveis aqui.
import { date, dayOf, esc, maskPhone, timeOf } from '../../shared/core.js';
import { applyBrand } from '../../shared/brand.js';
import { icon } from '../../shared/icons.js';
import { $, avatar, bindPhotos, busy, fail, field, invalid, loading, onSubmit, parseNumber, photoField, sheet, toast, toggle } from '../../shared/ui.js';
import { api, can, loadCatalog, T } from '../../shared/staff/session.js';
import { bindHours, hoursEditor, readHours } from './hours.js';

const SECTIONS = {
  marca: ['Marca e apresentação', 'Nome, logotipo, cor e textos', 'palette', brand],
  contato: ['Contato e endereço', 'Telefone, WhatsApp, endereço e redes sociais', 'pin', contact],
  horario: ['Horário de funcionamento', 'O que aparece na página do estabelecimento', 'clock', hours],
  agendamento: ['Agendamento e comissão', 'Prazo para cancelar e comissão da casa', 'calendar', booking],
  crm: ['Mensagens e retornos', 'Textos do WhatsApp e regras do CRM', 'whatsapp', crm],
  acessos: ['Acesso administrativo', 'Gerentes e recepção', 'shield', access, () => can('staff.manage')],
  registro: ['Registro de atividades', 'Quem alterou o quê', 'list', audit, () => can('audit.view')],
};
export async function render(el, id) {
  const sec = SECTIONS[id];
  if (!sec || (sec[4] && !sec[4]())) {
    el.innerHTML = `<div class="narrow page" style="gap:16px"><div class="page-head" style="margin:0"><h1>Configurações</h1></div><div class="card"><ul>${Object.entries(SECTIONS).filter(([, s]) => !s[4] || s[4]()).map(([k, [t, d, i]]) => `<li><a class="row" href="#/configuracoes/${k}">${icon(i)}<span class="grow"><span class="title">${t}</span><span class="small muted">${d}</span></span>${icon('right')}</a></li>`).join('')}</ul></div>
      <a class="btn" href="${esc(T.cat.siteUrl)}/" target="_blank" rel="noopener">${icon('external')} Ver página de agendamento</a></div>`;
    return;
  }
  el.innerHTML = `<div class="page ${id === 'marca' ? '' : 'narrow'}" style="gap:16px"><a class="link" href="#/configuracoes" style="justify-self:start">${icon('left')} Configurações</a><h1>${sec[0]}</h1><div id="sec">${loading(3)}</div></div>`;
  await sec[3]($('#sec', el), T.cat.settings);
}
const wrap = (inner) => `<form class="form" novalidate><fieldset class="card pad">${inner}</fieldset><button class="btn primary" type="submit" style="justify-self:start;min-width:160px">Salvar</button></form>`;
async function save(body, message = 'Alterações salvas.') { await api('settings', { method: 'PUT', body }); await loadCatalog(); T.chrome(); toast(message); }

function brand(el, s) {
  el.innerHTML = `<div class="two">${wrap(`${photoField('logo', 'Logotipo', { name: s.name, photo: s.logo }, { shape: 'sq', hint: 'De preferência quadrado. JPG, PNG ou WebP, até 2 MB.' })}${field('name', 'Nome do estabelecimento', { value: s.name, attrs: 'maxlength="60"' })}
      <div class="field" data-field="brandColor"><label for="bc">Cor da marca</label><div class="cluster"><input id="bc" name="brandColor" type="color" value="${s.brandColor}" style="width:64px;height:48px;padding:2px;border:1px solid var(--line-strong);border-radius:8px;background:none" /><code id="hex">${s.brandColor}</code></div><p class="hint">Usada em botões e destaques. O contraste do texto é ajustado sozinho.</p></div>
      ${field('headline', 'Título da página inicial', { value: s.headline, attrs: 'maxlength="80"' })}${field('about', 'Apresentação', { type: 'textarea', value: s.about, attrs: 'maxlength="400"' })}${photoField('cover', 'Foto de capa', { name: '+', photo: s.cover }, { shape: 'sq', hint: 'Opcional. Foto horizontal do espaço ou da equipe.' })}`)}
    <aside class="card preview" aria-label="Prévia"><div class="bar-top" id="pt"></div><div class="in"><h3 id="ph"></h3><p class="soft small" id="pa"></p><span class="btn primary" style="justify-self:start">Agendar horário</span></div></aside></div>`;
  const f = $('form', el).elements;
  const show = () => { $('#hex', el).textContent = f.brandColor.value; $('#pt', el).innerHTML = `${avatar({ name: f.name.value, photo: f.logo.value }, 'sq')}<span>${esc(f.name.value)}</span>`; $('#ph', el).textContent = f.headline.value; $('#pa', el).textContent = f.about.value; applyBrand(f.brandColor.value, $('.preview', el)); };
  bindPhotos(el, 'logo', { max: 512, onChange: show }); bindPhotos(el, 'cover', { max: 1600 });
  el.addEventListener('input', show); show();
  onSubmit(el, (x) => save({ name: x.name.value, brandColor: x.brandColor.value, headline: x.headline.value, about: x.about.value, logo: x.logo.value || null, cover: x.cover.value || null }, 'Marca atualizada. A página do cliente já mudou.'));
}
function contact(el, s) {
  const user = (u) => esc(u.replace(/^https:\/\/(www\.)?(instagram|facebook|tiktok)\.com\/@?/, '').replace(/\/$/, ''));
  el.innerHTML = wrap(`${field('whatsapp', 'WhatsApp', { type: 'tel', value: s.whatsapp ? maskPhone(s.whatsapp.replace(/^\+55/, '')) : '', attrs: 'inputmode="tel" placeholder="(11) 90000-0000"' })}${field('phone', 'Telefone', { type: 'tel', value: s.phone, optional: true, attrs: 'maxlength="30"' })}${field('email', 'E-mail', { type: 'email', value: s.email, optional: true })}${field('address', 'Endereço', { value: s.address, attrs: 'maxlength="160" placeholder="Rua, número"' })}${field('city', 'Cidade', { value: s.city, attrs: 'maxlength="80" placeholder="Cidade, UF"' })}${field('mapUrl', 'Link do mapa', { type: 'url', value: s.mapUrl, optional: true, hint: 'Se vazio, o mapa é aberto pelo endereço.' })}
    ${field('instagram', 'Instagram', { value: s.instagram ? user(s.instagram) : '', optional: true, prefix: '@', attrs: 'autocapitalize="off"' })}${field('facebook', 'Facebook', { value: s.facebook ? user(s.facebook) : '', optional: true, attrs: 'autocapitalize="off"' })}${field('tiktok', 'TikTok', { value: s.tiktok ? user(s.tiktok) : '', optional: true, prefix: '@', attrs: 'autocapitalize="off"' })}${field('website', 'Site', { type: 'url', value: s.website, optional: true, attrs: 'placeholder="https://"' })}`);
  const w = $('[name=whatsapp]', el); w.addEventListener('input', () => { w.value = maskPhone(w.value); });
  onSubmit(el, (f) => save(Object.fromEntries(['whatsapp', 'phone', 'email', 'address', 'city', 'mapUrl', 'instagram', 'facebook', 'tiktok', 'website'].map((k) => [k, f[k].value.trim()]))));
}
function hours(el, s) {
  el.innerHTML = wrap(`<p class="small soft">Informativo para os clientes. Os horários oferecidos no site vêm do expediente de cada colaborador.</p>${hoursEditor(s.hours)}`);
  bindHours(el);
  onSubmit(el, () => save({ hours: readHours(el) }));
}
function booking(el, s) {
  el.innerHTML = wrap(`${field('cancelNoticeHours', 'O cliente pode cancelar ou remarcar até', { value: s.cancelNoticeHours, suffix: 'horas antes', attrs: 'inputmode="numeric"' })}${can('commissions.manage') ? field('defaultCommission', 'Comissão padrão da casa', { value: s.defaultCommission, suffix: '%', attrs: 'inputmode="decimal"', hint: 'Vale para quem não tem comissão própria na ficha. Não altera atendimentos já realizados.' }) : ''}`);
  onSubmit(el, (f) => {
    const n = parseNumber(f.cancelNoticeHours.value), c = f.defaultCommission && parseNumber(f.defaultCommission.value);
    if (!Number.isInteger(n)) throw invalid({ cancelNoticeHours: 'Informe um número de horas' });
    if (f.defaultCommission && !(c !== null && c >= 0 && c <= 100)) throw invalid({ defaultCommission: 'Use um valor de 0 a 100' });
    return save({ cancelNoticeHours: n, ...(f.defaultCommission ? { defaultCommission: c } : {}) });
  });
}
async function crm(el) {
  const d = await api('crm/templates');
  const num = (k, label, hint) => field(k, label, { value: d.rules[k], suffix: 'dias', attrs: 'inputmode="numeric"', hint });
  el.innerHTML = `<div class="stack"><section class="card"><div class="head"><h2>Mensagens do WhatsApp</h2></div><ul>${d.templates.map((t) => `<li><button class="row" data-t="${esc(t.id)}"><span class="grow"><span class="title">${esc(t.name)}</span><span class="small muted">${esc(t.body)}</span></span>${icon('right')}</button></li>`).join('')}</ul></section>
    ${wrap(`<h2>Quando chamar o cliente</h2><p class="small soft">O intervalo de cada serviço é definido no cadastro do serviço. Com histórico, vale a frequência do próprio cliente.</p>
      ${field('minVisitsForHabit', 'Usar a frequência do cliente a partir de', { value: d.rules.minVisitsForHabit, suffix: 'atendimentos', attrs: 'inputmode="numeric"' })}${num('dueSoonDays', '“Retorno próximo” começa', 'Dias antes da data esperada.')}${num('toleranceDays', '“Retorno atrasado” começa', 'Dias depois da data esperada.')}${num('inactiveDays', '“Cliente inativo” depois de', 'Dias sem voltar.')}${num('contactCooldownDays', 'Avisar se já houve contato há menos de', '')}
      ${toggle('requireConsent', 'Convidar só quem autorizou', d.rules.requireConsent, 'Recomendado pela LGPD para mensagens de divulgação.')}`)}</div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) template(d.templates.find((t) => t.id === b.dataset.t), d.variables, () => crm(el).catch(fail)); };
  onSubmit(el, async (f) => {
    const keys = ['minVisitsForHabit', 'dueSoonDays', 'toleranceDays', 'inactiveDays', 'contactCooldownDays'], body = Object.fromEntries(keys.map((k) => [k, parseNumber(f[k].value)]));
    const bad = Object.fromEntries(keys.filter((k) => !Number.isInteger(body[k])).map((k) => [k, 'Informe um número']));
    if (Object.keys(bad).length) throw invalid(bad);
    await api('crm/rules', { method: 'PUT', body: { ...body, requireConsent: f.requireConsent.checked } }); toast('Regras salvas.');
  });
}
function template(t, vars, onDone) {
  const s = sheet({ title: t.name, form: true, body: `${field('body', 'Mensagem', { type: 'textarea', value: t.body, attrs: 'rows="6" maxlength="1000"' })}<div class="stack tight"><p class="small muted">Toque para inserir um dado do cliente:</p><div class="cluster">${Object.entries(vars).map(([k, l]) => `<button type="button" class="chip" data-v="${k}">${esc(l)}</button>`).join('')}</div></div>`, foot: '<button class="btn primary" type="submit">Salvar</button>' });
  const x = $('[name=body]', s.el);
  s.el.addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) { x.setRangeText(`[${b.dataset.v}]`, x.selectionStart, x.selectionEnd, 'end'); x.focus(); } });
  onSubmit(s.el, async (f) => { await api(`crm/templates/${t.id}`, { method: 'PUT', body: { body: f.body.value } }); s.close(true); toast('Mensagem salva.'); onDone(); });
}
async function access(el) {
  const { access: list } = await api('access');
  el.innerHTML = `<div class="stack"><p class="soft">Quem entra na área administrativa, com o e-mail Google. Colaboradores que só atendem têm o acesso na própria ficha.</p><section class="card"><ul>${list.map((a) => `<li class="row ${a.active ? '' : 'off'}"><span class="grow"><span class="title">${esc(a.name || a.email)}</span><span class="small muted">${a.name ? `${esc(a.email)} · ` : ''}${a.lastLoginAt ? `último acesso em ${date.full(dayOf(a.lastLoginAt))}` : 'ainda não entrou'}</span></span><span class="tag ${a.active ? 'brand' : ''}">${a.active ? esc(a.roleLabel) : 'Sem acesso'}</span>${a.self || a.role === 'owner' ? '' : `<button class="icon-btn" data-e="${esc(a.id)}" aria-label="Editar acesso">${icon('edit')}</button>`}</li>`).join('')}</ul></section><button class="btn" id="add" style="justify-self:start">${icon('user-plus')} Liberar acesso</button></div>`;
  const roles = [['manager', 'Gerente: tudo, menos liberar acessos'], ['receptionist', 'Recepção: agenda, clientes e CRM, sem financeiro']], again = () => access(el).catch(fail);
  $('#add', el).onclick = () => { const s = sheet({ title: 'Liberar acesso', form: true, body: `${field('email', 'E-mail Google', { type: 'email', attrs: 'autocomplete="off"' })}${field('role', 'Perfil', { type: 'select', options: roles })}`, foot: '<button class="btn primary" type="submit">Liberar</button>' }); onSubmit(s.el, async (f) => { await api('access', { method: 'POST', body: { email: f.email.value, role: f.role.value } }); s.close(true); toast('Acesso liberado. A pessoa já pode entrar com o Google.'); again(); }); };
  el.onclick = (e) => { const b = e.target.closest('[data-e]'); if (!b) return; const a = list.find((x) => x.id === b.dataset.e); const s = sheet({ title: a.name || a.email, sub: esc(a.email), form: true, body: `${field('role', 'Perfil', { type: 'select', options: a.proId ? [...roles, ['professional', 'Só colaborador: a própria agenda']] : roles, value: a.role })}${toggle('active', 'Pode entrar', a.active, 'Ao desligar, a pessoa sai na hora.')}`, foot: '<button class="btn primary" type="submit">Salvar</button>' }); onSubmit(s.el, async (f) => { await api(`access/${a.id}`, { method: 'PATCH', body: { role: f.role.value, active: f.active.checked } }); s.close(true); toast('Acesso atualizado.'); again(); }); };
}
const ACTIONS = {
  login: 'Entrou', logout: 'Saiu', 'login.denied': 'Tentou entrar sem acesso', 'booking.created': 'Criou um agendamento', 'booking.cancelled': 'Cancelou um atendimento', 'booking.rescheduled': 'Remarcou um atendimento', 'booking.completed': 'Marcou como realizado', 'booking.no_show': 'Registrou falta', 'booking.confirmed': 'Desfez uma baixa', 'booking.completed_bulk': 'Deu baixa em vários atendimentos', 'block.created': 'Bloqueou horário', 'block.deleted': 'Liberou horário',
  'client.created': 'Cadastrou um cliente', 'client.updated': 'Alterou um cliente', 'client.do_not_contact': 'Marcou para não contatar', 'service.created': 'Criou um serviço', 'service.updated': 'Alterou um serviço', 'product.created': 'Criou um produto', 'product.updated': 'Alterou um produto', 'category.saved': 'Alterou uma categoria', 'professional.created': 'Cadastrou um colaborador', 'professional.updated': 'Alterou um colaborador', 'staff.email_changed': 'Mudou o e-mail de acesso', 'staff.granted': 'Liberou um acesso', 'staff.changed': 'Alterou um acesso', 'settings.updated': 'Alterou configurações', 'crm.rules_saved': 'Alterou regras do CRM', 'crm.template_saved': 'Alterou uma mensagem', 'waitlist.removed': 'Tirou da lista de espera', 'mfa.enabled': 'Ativou a verificação em duas etapas', 'mfa.disabled': 'Desativou a verificação em duas etapas', 'session.revoked_others': 'Desconectou outros aparelhos', 'user.created': 'Conta criada no site',
};
async function audit(el) {
  let items = [], done = false;
  const load = async () => {
    const r = (await api(`audit?before=${items.at(-1)?.id || ''}`)).items;
    items = [...items, ...r]; done = r.length < 60;
    el.innerHTML = `<section class="card"><ul>${items.map((i) => `<li class="row"><span class="grow"><span class="title">${esc(ACTIONS[i.action] || i.action)}</span><span class="small muted">${esc(i.actor_name || 'Sistema')} · ${date.near(dayOf(i.created_at))}, ${timeOf(i.created_at)}</span></span></li>`).join('') || '<li class="row muted">Nada registrado ainda.</li>'}</ul></section>${done ? '' : '<button class="btn block" id="more" style="margin-top:16px">Mostrar mais</button>'}`;
    $('#more', el)?.addEventListener('click', (e) => busy(e.currentTarget, () => load().catch(fail)));
  };
  await load();
}
