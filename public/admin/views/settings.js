// Configurações do estabelecimento. Layout, tipografia e componentes não são editáveis aqui.
import { date, dayOf, esc, maskPhone, timeOf } from '../../shared/core.js';
import { applyBrand } from '../../shared/brand.js';
import { bindCalendar, calendarCard } from '../../shared/calendar-card.js';
import { icon } from '../../shared/icons.js';
import { arcs } from '../../shared/logo.js';
import { $, $$, avatar, bindPhotos, busy, fail, field, invalid, loading, onSubmit, parseNumber, photoField, sheet, toast, toggle } from '../../shared/ui.js';
import { api, can, loadCatalog, T } from '../session.js';
import { backupNotice, bindBackup } from './home.js';
import { bindHours, hoursEditor, readHours } from './hours.js';

async function save(body, message = 'Alterações salvas.') { await api('settings', { method: 'PUT', body }); await loadCatalog(); T.chrome(); toast(message); }
const box = (title, inner) => `<fieldset class="card pad"><h2>${title}</h2>${inner}</fieldset>`;
const submit = '<button class="btn primary" type="submit" style="justify-self:start;min-width:160px">Salvar</button>';

/* ── Identidade ── */
const TEXT = ['headline', 'about', 'whatsapp', 'phone', 'email', 'address', 'city', 'mapUrl', 'instagram', 'facebook', 'tiktok', 'website'];
export const identity = {
  render(el) {
    const s = T.cat.settings, user = (u) => esc((u || '').replace(/^https:\/\/(www\.)?(instagram|facebook|tiktok)\.com\/@?/, '').replace(/\/$/, ''));
    el.innerHTML = `<div class="page"><div class="page-head"><h1>Identidade</h1><a class="btn" href="${esc(T.cat.siteUrl)}/" target="_blank" rel="noopener">${icon('external')} Abrir página</a></div><div><form class="form id-form" novalidate>
      ${box('Marca', `${field('name', 'Nome', { value: s.name, attrs: 'maxlength="60"' })}${photoField('logo', 'Logotipo', { name: s.name, photo: s.logo }, { shape: 'sq', hint: 'De preferência quadrado. JPG, PNG ou WebP, até 2 MB.' })}
        <div class="field" data-field="brandColor"><label for="bc">Cor</label><div class="cluster"><input id="bc" class="color" name="brandColor" type="color" value="${s.brandColor}" /><code id="hex">${s.brandColor}</code></div><p class="hint">Usada nos botões e destaques do aplicativo de agendamento. O contraste do texto é ajustado sozinho.</p></div>
        ${photoField('cover', 'Imagem de capa', { name: '+', photo: s.cover }, { shape: 'sq', hint: 'Opcional. Foto horizontal do espaço ou da equipe.' })}`)}
      <aside class="preview" aria-label="Prévia da página do cliente"><h2>Prévia</h2>${['light', 'dark'].map((t) => `<div data-theme="${t}"><div class="hero-mini"><div class="art" data-pc></div><div class="id" data-pt></div><h3 data-ph></h3><p class="small soft" data-pa></p><span class="btn primary" aria-hidden="true">Agendar horário</span></div><div class="mini">Tema ${t === 'dark' ? 'escuro' : 'claro'}</div></div>`).join('')}<p class="small muted">Só muda para os clientes depois de salvar.</p></aside>
      ${box('Apresentação', `${field('headline', 'Título', { value: s.headline, attrs: 'maxlength="80"' })}${field('about', 'Texto', { type: 'textarea', value: s.about, optional: true, attrs: 'maxlength="400"' })}`)}
      ${box('Contato', `<div class="cols">${field('whatsapp', 'WhatsApp', { type: 'tel', value: s.whatsapp ? maskPhone(s.whatsapp.replace(/^\+55/, '')) : '', attrs: 'inputmode="tel" placeholder="(11) 90000-0000"' })}${field('phone', 'Telefone', { type: 'tel', value: s.phone, optional: true, attrs: 'maxlength="30"' })}</div>${field('email', 'E-mail', { type: 'email', value: s.email, optional: true })}
        ${field('address', 'Endereço', { value: s.address, attrs: 'maxlength="160" placeholder="Rua, número"' })}${field('city', 'Cidade', { value: s.city, attrs: 'maxlength="80" placeholder="Cidade, UF"' })}
        <details><summary class="link">Redes sociais, site e mapa</summary><div class="form" style="margin-top:12px">${field('instagram', 'Instagram', { value: user(s.instagram), optional: true, prefix: '@', attrs: 'autocapitalize="off"' })}${field('facebook', 'Facebook', { value: user(s.facebook), optional: true, attrs: 'autocapitalize="off"' })}${field('tiktok', 'TikTok', { value: user(s.tiktok), optional: true, prefix: '@', attrs: 'autocapitalize="off"' })}${field('website', 'Site', { type: 'url', value: s.website, optional: true, attrs: 'placeholder="https://"' })}${field('mapUrl', 'Link do mapa', { type: 'url', value: s.mapUrl, optional: true, hint: 'Se vazio, o mapa é aberto pelo endereço.' })}</div></details>`)}
      ${submit}</form></div></div>`;
    const f = $('form', el).elements, w = f.whatsapp;
    const each = (sel, fn) => $$(sel, el).forEach(fn);
    const show = () => {
      $('#hex', el).textContent = f.brandColor.value;
      each('[data-pt]', (x) => { x.innerHTML = `${avatar({ name: f.name.value, photo: f.logo.value }, 'sq')}<span>${esc(f.name.value)}</span>`; });
      each('[data-ph]', (x) => { x.textContent = f.headline.value; }); each('[data-pa]', (x) => { x.textContent = f.about.value; x.hidden = !f.about.value; });
      each('[data-pc]', (x) => { x.innerHTML = f.cover.value ? `<img src="/media/${esc(f.cover.value)}" alt="" />` : arcs(); });
      applyBrand(f.brandColor.value, '.preview');
    };
    bindPhotos(el, 'logo', { max: 512, onChange: show }); bindPhotos(el, 'cover', { max: 1600, onChange: show });
    w.addEventListener('input', () => { w.value = maskPhone(w.value); });
    $('form', el).addEventListener('input', show); show();
    onSubmit(el, async (x) => {
      try { await save({ name: x.name.value, brandColor: x.brandColor.value, logo: x.logo.value || null, cover: x.cover.value || null, ...Object.fromEntries(TEXT.map((k) => [k, x[k].value.trim()])) }, 'Identidade salva. O aplicativo de agendamento já mudou.'); } catch (err) {
        if (['instagram', 'facebook', 'tiktok', 'website', 'mapUrl'].some((k) => err.fields?.[k])) $('details', el).open = true;
        throw err;
      }
    });
  },
};

/* ── Horários ── */
export const hours = {
  render(el) {
    const s = T.cat.settings;
    el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Horários de funcionamento</h1></div><form class="form" novalidate>
      ${box('Aberto ao público', `<p class="small soft">Informativo para os clientes. Os horários que dá para agendar vêm do expediente de cada colaborador.</p>${hoursEditor(s.hours)}`)}
      ${box('Dados de quem agenda', toggle('requirePhone', 'Exigir WhatsApp para agendar', s.requirePhone, 'Vale para todos pelo aplicativo, com ou sem Google. Desligado, o cliente pode deixar só o e-mail. A equipe sempre pode marcar sem número.'))}
      ${box('Limite por cliente', field('maxUpcoming', 'Horários futuros pelo aplicativo', { value: s.maxUpcoming, suffix: 'por pessoa', attrs: 'inputmode="numeric"', hint: 'Evita que alguém lote a agenda. Com 0, não há limite. A equipe marca quantos quiser.' }))}
      ${box('Cancelamento pelo cliente', field('cancelNoticeHours', 'Pode cancelar ou remarcar até', { value: s.cancelNoticeHours, suffix: 'horas antes', attrs: 'inputmode="numeric"', hint: 'Com 0, o cliente cancela ou remarca até a hora marcada. A equipe cancela sempre.' }))}${submit}</form></div>`;
    bindHours(el);
    onSubmit(el, (f) => {
      const n = parseNumber(f.cancelNoticeHours.value), max = parseNumber(f.maxUpcoming.value);
      if (!Number.isInteger(max)) throw invalid({ maxUpcoming: 'Informe um número' });
      if (!Number.isInteger(n)) throw invalid({ cancelNoticeHours: 'Informe um número de horas' });
      return save({ hours: readHours(el), cancelNoticeHours: n, maxUpcoming: max, requirePhone: f.requirePhone.checked }, 'Horários salvos.');
    });
  },
};

/* ── Permissões ── */
export const access = {
  async render(el, param) {
    const log = param === 'registro' && can('audit.view');
    el.innerHTML = `<div class="narrow page">${log ? `<a class="link back" href="#/permissoes">${icon('left')} Permissões</a>` : ''}<div class="page-head"><h1>${log ? 'Registro de atividades' : 'Permissões'}</h1></div><div id="sec">${loading(3)}</div></div>`;
    await (log ? auditList : accessList)($('#sec', el));
  },
};

/* ── Integrações ── */
export const integrations = {
  async render(el) {
    el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Integrações</h1></div><div id="sec">${loading(2)}</div></div>`;
    const [{ google: g }, b] = await Promise.all([api('integrations'), api('backup')]), sec = $('#sec', el), me = T.me;
    if (!sec) return;
    const status = g.enabled ? ['ok', 'Configurado'] : [g.local ? '' : 'warn', 'Não configurado'];
    sec.innerHTML = `<div class="page"><section class="card pad stack"><div class="between"><h2>Login com Google</h2><span class="tag ${status[0]}">${status[1]}</span></div>
        ${g.enabled ? '<p class="small soft">Clientes e equipe entram com a conta Google. Se o Google mostrar “redirect_uri_mismatch”, confira se estes endereços estão cadastrados lá, exatamente assim:</p>' : `<p class="small soft">${g.demo ? 'Este é o modo de demonstração, que não usa o Google. ' : g.local ? 'Opcional: clientes e equipe já entram com senha. ' : 'Sem isto, ninguém consegue entrar. '}Para configurar:</p><ol class="steps-list small"><li>Em <strong>console.cloud.google.com</strong>, crie um projeto e preencha a tela de permissão OAuth, com público <strong>Externo</strong>.</li><li>Em <strong>Credenciais</strong>, crie um <strong>ID do cliente OAuth</strong> do tipo <strong>Aplicativo da Web</strong>.</li><li>No campo <strong>URIs de redirecionamento autorizados</strong>, cole ${g.callbacks.length > 1 ? 'os endereços abaixo, sem mudar nada' : 'o endereço abaixo, sem mudar nada'}.</li><li>Copie o <strong>ID do cliente</strong> e a <strong>chave secreta</strong> que o Google mostra.</li><li>${g.cloudflare ? 'No Cloudflare, abra este Worker em <strong>Configurações › Variáveis e segredos</strong> e adicione os dois como <strong>Segredo</strong>, com os nomes GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET. Salve e publique.' : 'No servidor, preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET e reinicie.'}</li><li>Recarregue esta tela: a etiqueta acima muda para “Configurado”.</li></ol>`}
        ${g.callbacks.map((u) => `<code class="uri">${esc(u)}</code>`).join('')}</section>
      ${me.proId && me.calendar.available ? calendarCard(me.calendar, 'Seus atendimentos aparecem no seu Google Agenda, e seus compromissos pessoais bloqueiam horários.') : `<section class="card pad stack"><h2>Google Agenda</h2><p class="small soft">Opcional. Cada colaborador e cada cliente conecta a própria agenda em sua conta${g.enabled ? '' : ', depois que o login com Google estiver configurado'}.</p></section>`}
      ${b.managed ? `<section class="card pad stack"><div class="between"><h2>Backup</h2><span class="tag ok">Automático</span></div><p class="small soft">${esc(b.managed)}</p></section>` : b.failed ? backupNotice(b) : `<section class="card pad stack" data-backup><div class="between"><h2>Backup</h2>${b.lastValidAt ? '<span class="tag ok">Conferido</span>' : ''}</div><p class="small soft">${b.lastValidAt ? `Último backup válido: ${date.full(dayOf(b.lastValidAt))}, ${timeOf(b.lastValidAt)}.` : 'Ainda não há backup.'} Cada cópia é conferida por inteiro antes de valer.</p><div><button class="btn" data-new-backup>Gerar novo backup</button></div></section>`}
      <section class="card pad stack"><div class="between"><h2>WhatsApp</h2><span class="tag ok">Pronto</span></div><p class="small soft">O CRM abre a conversa com a mensagem escrita, e você envia. Nada é enviado sozinho.</p>${can('crm.templates') ? '<div><a class="link" href="#/crm/mensagens">Editar mensagens</a></div>' : ''}</section></div>`;
    bindBackup(sec, () => integrations.render(el));
    bindCalendar(sec, '/api/staff/calendar', () => { me.calendar = { ...me.calendar, status: 'none', error: null }; integrations.render(el).catch(fail); });
  },
};

/** Link de primeiro acesso (ou de senha nova). Aparece uma vez: o servidor guarda só o hash. */
export async function invite(path, name, kind = 'acesso') {
  let x;
  try { x = await api(path, { method: 'POST' }); } catch (err) { fail(err); return; }
  const s = sheet({
    title: `${{ acesso: 'Link de acesso', senha: 'Nova senha', entrada: 'Acesso aos horários' }[kind]} de ${name}`, sub: x.login ? `Usuário: ${esc(x.login)}` : '',
    body: `<p>Envie este link só para ${esc(name)}. ${kind === 'entrada' ? 'Ele abre os horários desta pessoa no aparelho dela.' : 'Ele abre a tela em que a própria pessoa cria a senha.'}</p><code class="uri">${esc(x.url)}</code><div class="notice plain">${icon('info')}<span>Vale uma vez, até ${date.full(dayOf(x.expiresAt))}. Gerar outro cancela este.</span></div>`,
    foot: '<button class="btn" data-close>Fechar</button><button class="btn primary" id="copy">Copiar link</button>',
  });
  $('#copy', s.el).onclick = async () => { try { await navigator.clipboard.writeText(x.url); toast('Link copiado.'); } catch { getSelection().selectAllChildren($('.uri', s.el)); toast('Selecione e copie o link.'); } };
}
async function accessList(el) {
  const { access: list } = await api('access');
  el.innerHTML = `<div class="stack"><p class="soft">Quem entra na Gestão${T.cat.localLogin ? '. Cada pessoa cria a própria senha pelo link de acesso' : ', com o e-mail Google'}. Para dar a um colaborador acesso só à agenda dele, preencha o e-mail na <a href="#/colaboradores">ficha dele</a>.</p><ul class="card">${list.map((a) => `<li class="row ${a.active ? '' : 'off'}"><span class="grow"><span class="title">${esc(a.name || a.email)}</span><span class="small muted">${a.name ? `${esc(a.email)} · ` : ''}${a.lastLoginAt ? `último acesso em ${date.full(dayOf(a.lastLoginAt))}` : 'ainda não entrou'}</span></span><span class="tag ${a.active ? 'brand' : ''}">${a.active ? esc(a.roleLabel) : 'Sem acesso'}</span>${T.cat.localLogin && a.active && (a.self || a.role !== 'owner') ? `<button class="icon-btn" data-invite="${esc(a.id)}" aria-label="Link de acesso de ${esc(a.name || a.email)}" title="Link de acesso">${icon('key')}</button>` : ''}${a.self || a.role === 'owner' ? '' : `<button class="icon-btn" data-e="${esc(a.id)}" aria-label="Editar acesso">${icon('edit')}</button>`}</li>`).join('')}</ul><div class="between"><button class="btn" id="add">${icon('user-plus')} Liberar acesso</button>${can('audit.view') ? '<a class="link" href="#/permissoes/registro">Registro de atividades</a>' : ''}</div></div>`;
  const roles = [['manager', 'Gerente: tudo, menos liberar acessos'], ['receptionist', 'Recepção: agenda, clientes e CRM, sem financeiro']], again = () => accessList(el).catch(fail);
  $('#add', el).onclick = () => { const s = sheet({ title: 'Liberar acesso', form: true, body: `${field('email', T.cat.localLogin ? 'E-mail' : 'E-mail Google', { type: 'email', attrs: 'autocomplete="off"' })}${field('role', 'Perfil', { type: 'select', options: roles })}`, foot: '<button class="btn primary" type="submit">Liberar</button>' }); onSubmit(s.el, async (f) => { await api('access', { method: 'POST', body: { email: f.email.value, role: f.role.value } }); s.close(true); toast(T.cat.localLogin ? 'Acesso liberado. Agora gere o link para a pessoa criar a senha.' : 'Acesso liberado. A pessoa já pode entrar com o Google.'); again(); }); };
  el.onclick = (e) => { const i = e.target.closest('[data-invite]'); if (i) { const p = list.find((x) => x.id === i.dataset.invite); busy(i, () => invite(`access/${p.id}/invite`, p.name || p.email)); return; } const b = e.target.closest('[data-e]'); if (!b) return; const a = list.find((x) => x.id === b.dataset.e); const s = sheet({ title: a.name || a.email, sub: esc(a.email), form: true, body: `${field('role', 'Perfil', { type: 'select', options: a.proId ? [...roles, ['professional', 'Só colaborador: a própria agenda']] : roles, value: a.role })}${toggle('active', 'Pode entrar', a.active, 'Ao desligar, a pessoa sai na hora.')}`, foot: '<button class="btn primary" type="submit">Salvar</button>' }); onSubmit(s.el, async (f) => { await api(`access/${a.id}`, { method: 'PATCH', body: { role: f.role.value, active: f.active.checked } }); s.close(true); toast('Acesso atualizado.'); again(); }); };
}
const ACTIONS = {
  'client.joined': 'Visitas da mesma pessoa reunidas', 'booking.order': 'Alterou um pedido', 'client.blocked': 'Bloqueou um cliente no aplicativo', 'client.unblocked': 'Liberou um cliente no aplicativo', 'client.password_link': 'Gerou nova senha para um cliente', 'client.erased': 'Excluiu os dados de um cliente', 'client.erased_self': 'Um cliente excluiu a própria conta',
  'export.downloaded': 'Baixou o backup em planilha', 'export.scheduled': 'Backup em planilha gerado', 'export.plan': 'Mudou a programação do backup',
  'password.defined': 'Definiu a senha', 'password.changed': 'Trocou a senha', 'password.invited': 'Gerou um link de acesso', login: 'Entrou', logout: 'Saiu', 'login.denied': 'Tentou entrar sem acesso', 'booking.created': 'Criou um agendamento', 'booking.cancelled': 'Cancelou um atendimento', 'booking.rescheduled': 'Remarcou um atendimento', 'booking.completed': 'Marcou como realizado', 'booking.no_show': 'Registrou falta', 'booking.confirmed': 'Desfez uma baixa', 'booking.completed_bulk': 'Deu baixa em vários atendimentos', 'block.created': 'Bloqueou horário', 'block.deleted': 'Liberou horário',
  'client.created': 'Cadastrou um cliente', 'client.updated': 'Alterou um cliente', 'client.do_not_contact': 'Marcou para não contatar', 'service.created': 'Criou um serviço', 'service.updated': 'Alterou um serviço', 'product.created': 'Criou um produto ou adicional', 'product.updated': 'Alterou um produto ou adicional', 'category.saved': 'Alterou uma categoria', 'professional.created': 'Cadastrou um colaborador', 'professional.updated': 'Alterou um colaborador', 'staff.email_changed': 'Mudou o e-mail de acesso', 'staff.granted': 'Liberou um acesso', 'staff.changed': 'Alterou um acesso', 'settings.updated': 'Alterou configurações', 'crm.rules_saved': 'Alterou regras do CRM', 'crm.template_saved': 'Alterou uma mensagem', 'waitlist.removed': 'Tirou da lista de espera', 'mfa.enabled': 'Ativou a verificação em duas etapas', 'mfa.disabled': 'Desativou a verificação em duas etapas', 'session.revoked_others': 'Desconectou outros aparelhos', 'user.created': 'Conta criada no site',
};
async function auditList(el) {
  let items = [], done = false;
  const load = async () => {
    const r = (await api(`audit?before=${items.at(-1)?.id || ''}`)).items;
    items = [...items, ...r]; done = r.length < 60;
    el.innerHTML = `<ul class="card">${items.map((i) => `<li class="row"><span class="grow"><span class="title">${esc(ACTIONS[i.action] || i.action)}</span><span class="small muted">${esc(i.actor_name || 'Sistema')} · ${date.near(dayOf(i.created_at))}, ${timeOf(i.created_at)}</span></span></li>`).join('') || '<li class="row muted">Nada registrado ainda.</li>'}</ul>${done ? '' : '<button class="btn block" id="more" style="margin-top:16px">Mostrar mais</button>'}`;
    $('#more', el)?.addEventListener('click', (e) => busy(e.currentTarget, () => load().catch(fail)));
  };
  await load();
}
