// Central de clientes: busca, lista (cards no celular, tabela no desktop) e ficha completa.
import { icon } from '../../shared/icons.js';
import { $, avatar, busy, closeSheet, debounce, openSheet, toast } from '../../shared/ui.js';
import { esc, maskPhone, money, shortDate, timeOf, zdate } from '../../shared/utils.js';
import { api, can, P, proById, serviceById } from '../state.js';
import { contactFlow, waitlistAddSheet } from './crm.js';

const K = { q: '', cls: '', sort: 'recent', data: null, offset: 0 };
const CLS_STYLE = { overdue: 'bad', inactive: 'muted', due_soon: 'wait', recovered: 'ok', new: 'ok', recurring: 'done', sporadic: 'muted', no_visits: 'muted' };
const CONSENT = { granted: 'Autorizou contato', unknown: 'Sem registro de autorização', denied: 'Recusou contato' };
const SOURCE = { site: 'Site', telefone: 'Telefone', presencial: 'Presencial', painel: 'Painel', importacao: 'Importado' };
const ST = { confirmed: 'Agendado', completed: 'Realizado', no_show: 'Falta', cancelled: 'Cancelado' };
let view = null;
const d = (ms) => (ms ? shortDate(zdate(ms)) : '—');

export function render(el) {
  view = el;
  el.innerHTML = `
    <section class="page-head compact">
      <h1>Clientes</h1>
      ${can('clients.edit') ? `<button class="btn btn--primary sm" data-action="new-client">${icon('user-plus')} <span class="hide-sm">Novo cliente</span></button>` : ''}
    </section>
    <div class="list-tools">
      <div class="input search">${icon('search')}<input id="cl-q" type="search" placeholder="Nome, telefone ou e-mail" value="${esc(K.q)}" aria-label="Buscar clientes" enterkeyhint="search" /></div>
      <div class="input"><select id="cl-cls" aria-label="Classificação"><option value="">Todas as classificações</option></select></div>
      <div class="input hide-sm"><select id="cl-sort" aria-label="Ordenar">
        ${[['recent', 'Atendidos recentemente'], ['name', 'Nome'], ['revenue', 'Maior receita'], ['visits', 'Mais atendimentos']].map(([v, l]) => `<option value="${v}" ${K.sort === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    </div>
    <div id="cl-list">${K.data ? list() : '<div class="card sk-card"><span class="sk sk-line w60"></span></div>'.repeat(5)}</div>`;
  const q = el.querySelector('#cl-q');
  q.addEventListener('input', debounce(() => { K.q = q.value; K.offset = 0; load(); }, 300));
  el.querySelector('#cl-cls').addEventListener('change', (e) => { K.cls = e.target.value; K.offset = 0; load(); });
  el.querySelector('#cl-sort').addEventListener('change', (e) => { K.sort = e.target.value; load(); });
  load();
  const id = location.hash.split('/')[1];
  if (id) clientSheet(id);
}

export const onSubRoute = (parts) => { if (parts[0]) clientSheet(parts[0]); };
export const refresh = debounce(() => { if (P.route === 'clientes') load(); }, 1000);

async function load() {
  try {
    const qs = new URLSearchParams({ q: K.q, cls: K.cls, sort: K.sort, limit: 50, offset: K.offset });
    const data = await api(`/clients?${qs}`);
    K.data = K.offset ? { ...data, clients: [...K.data.clients, ...data.clients] } : data;
    if (P.route !== 'clientes') return;
    const sel = $('#cl-cls');
    if (sel && sel.options.length === 1) sel.innerHTML += Object.entries(data.classes).map(([k, l]) => `<option value="${k}" ${K.cls === k ? 'selected' : ''}>${esc(l)}</option>`).join('');
    $('#cl-list').innerHTML = list();
  } catch (err) { toast(err.message, 'err'); }
}

function list() {
  const { clients, total } = K.data;
  if (!clients.length) return `<div class="card empty big">${icon('users')}<p>Nenhum cliente encontrado.</p></div>`;
  const fin = can('finance.view') || P.me.proId;
  return `<p class="muted small list-meta">${total} cliente(s)</p>
    <ul class="client-cards">${clients.map((c) => `<li><button class="card client-card" data-action="open" data-id="${esc(c.id)}">
      ${avatar(c, 'sm')}
      <span class="cc-main"><b>${esc(c.name)}</b><small class="muted">${esc(c.phone || 'sem telefone')}</small>
        <span class="opp-tags"><span class="st st--${CLS_STYLE[c.cls]}">${esc(c.clsLabel)}</span>${c.doNotContact ? '<span class="st st--bad">não contatar</span>' : ''}${c.nextBooking ? `<span class="st st--ok">${icon('calendar')} ${d(c.nextBooking.start)}</span>` : ''}</span></span>
      <span class="cc-side"><small class="muted">último</small><b>${d(c.lastVisit)}</b>${c.daysLate ? `<small class="late">${c.daysLate}d atraso</small>` : ''}</span>
    </button></li>`).join('')}</ul>
    <div class="scroll table-wrap"><table class="data clients-table">
      <thead><tr><th>Cliente</th><th>Classificação</th><th>Último</th><th class="num">Visitas</th>${fin ? '<th class="num">Ticket</th><th class="num">Receita</th>' : ''}<th>Próximo retorno</th></tr></thead>
      <tbody>${clients.map((c) => `<tr data-action="open" data-id="${esc(c.id)}" tabindex="0">
        <td>${avatar(c, 'xs')} <b>${esc(c.name)}</b><br /><small class="muted">${esc(c.phone)}</small></td>
        <td><span class="st st--${CLS_STYLE[c.cls]}">${esc(c.clsLabel)}</span>${c.doNotContact ? ' <span class="st st--bad">não contatar</span>' : ''}</td>
        <td>${d(c.lastVisit)}</td><td class="num">${c.visits}</td>
        ${fin ? `<td class="num">${money(Math.round(c.ticket))}</td><td class="num">${money(Math.round(c.revenue))}</td>` : ''}
        <td>${c.nextBooking ? `<span class="st st--ok">marcado ${d(c.nextBooking.start)}</span>` : c.nextExpected ? `${d(c.nextExpected)}${c.daysLate ? ` <small class="late">(${c.daysLate}d atraso)</small>` : ''}` : '—'}</td>
      </tr>`).join('')}</tbody></table></div>
    ${clients.length < total ? '<div class="center"><button class="btn btn--ghost" data-action="more-clients">Carregar mais</button></div>' : ''}`;
}

/* ───────────── Ficha do cliente ───────────── */
async function clientSheet(id) {
  const body = openSheet('<div class="sk-card"><span class="sk sk-line w60"></span><span class="sk sk-line"></span></div>', { wide: true, label: 'Cliente', onClose: () => { if (location.hash.startsWith('#clientes/')) history.replaceState(null, '', '#clientes'); } });
  let c;
  try { c = await api(`/clients/${id}`); } catch (err) { body.innerHTML = `<p>${esc(err.message)}</p>`; return; }
  const pro = proById(c.preferredPro);
  const svc = serviceById(c.habitualService);
  const fin = can('finance.view') || P.me.proId;
  const intervalTxt = c.interval ? `~${c.interval} dias (${{ historico: 'pelo histórico', servico: 'frequência do serviço', padrao: 'padrão' }[c.intervalSource]})` : 'esporádico';
  body.innerHTML = `
    <div class="modal-head">${avatar(c, 'lg')}<div><h2>${esc(c.name)}</h2>
      <p class="muted">${esc(c.phone || 'sem telefone')}${c.email ? ` · ${esc(c.email)}` : ''}</p>
      <span class="opp-tags"><span class="st st--${CLS_STYLE[c.cls]}">${esc(c.clsLabel)}</span><span class="st st--line">${esc(SOURCE[c.source] || c.source)}</span>${c.linkedAccount ? '<span class="st st--ok">conta no site</span>' : ''}</span></div></div>
    <div class="quick-actions">
      ${can('crm.use') && c.phoneE164 && !c.doNotContact && c.consent !== 'denied' ? `<button class="btn btn--wa" data-c="wa">${icon('whatsapp')} WhatsApp</button>` : ''}
      ${can('agenda.manage') ? `<button class="btn btn--ghost" data-c="book">${icon('calendar')} Agendar</button>` : ''}
      ${can('crm.use') ? `<button class="btn btn--ghost" data-c="wait">${icon('bell')} Lista de espera</button>` : ''}
    </div>
    <div class="stat-grid">
      <div><small>Atendimentos</small><b>${c.visits}</b></div>
      <div><small>Primeiro</small><b>${d(c.firstVisit)}</b></div>
      <div><small>Último</small><b>${d(c.lastVisit)}</b></div>
      <div><small>Intervalo habitual</small><b>${esc(intervalTxt)}</b></div>
      <div><small>Próximo retorno</small><b>${c.nextBooking ? `marcado ${d(c.nextBooking.start)}` : c.nextExpected ? `${d(c.nextExpected)}${c.daysLate ? ` · ${c.daysLate}d atraso` : ''}` : '—'}</b></div>
      ${fin ? `<div><small>Ticket médio</small><b>${money(Math.round(c.ticket))}</b></div><div><small>Receita histórica</small><b>${money(Math.round(c.revenue))}</b></div>` : ''}
      <div><small>Cancelamentos / faltas</small><b>${c.cancellations} / ${c.noShows}</b></div>
      <div><small>Profissional preferido</small><b>${pro ? esc(pro.name) : '—'}</b></div>
      <div><small>Serviço habitual</small><b>${svc ? esc(svc.name) : '—'}</b></div>
    </div>
    ${can('clients.edit') ? `
    <form class="form client-edit" id="ce-form">
      <h3>Dados e preferências</h3>
      <div class="field-row">
        <label class="field"><span>Nome</span><div class="input"><input id="ce-name" value="${esc(c.name)}" /></div></label>
        <label class="field"><span>WhatsApp</span><div class="input"><input id="ce-phone" type="tel" inputmode="tel" value="${esc(c.phone)}" /></div></label>
      </div>
      <label class="field"><span>E-mail</span><div class="input"><input id="ce-email" type="email" value="${esc(c.email || '')}" /></div></label>
      <div class="field"><span>Contato</span><div class="seg seg--wide" id="ce-consent">
        ${['granted', 'unknown', 'denied'].map((k) => `<button type="button" data-v="${k}" class="${c.consent === k ? 'on' : ''}">${{ granted: 'Autorizou', unknown: 'Não registrado', denied: 'Recusou' }[k]}</button>`).join('')}</div>
        <small class="muted">${esc(CONSENT[c.consent])}</small></div>
      <label class="check-row"><input type="checkbox" id="ce-dnc" ${c.doNotContact ? 'checked' : ''} /><span><b>Não contatar</b> — bloqueia qualquer mensagem do CRM</span></label>
      <label class="field"><span>Preferências</span><div class="input"><input id="ce-pref" value="${esc(c.preferences || '')}" placeholder="Ex.: prefere fim de tarde, degradê baixo" /></div></label>
      <label class="field"><span>Observações internas</span><div class="input textarea"><textarea id="ce-notes" rows="3">${esc(c.notes || '')}</textarea></div></label>
      <div class="form-actions"><button class="btn btn--primary" type="submit">${icon('check')} Salvar</button></div>
    </form>` : `<p class="muted">${esc(c.preferences || '')}</p>`}
    <h3>Histórico (${c.history.length})</h3>
    <ul class="history-list">${c.history.map((h) => `<li class="${h.status}"><span class="hl-date">${d(h.start)}<small>${timeOf(zdate(h.start))}</small></span>
      <span class="hl-main"><b>${esc(h.serviceName)}</b><small class="muted">${esc(h.proName)} · ${ST[h.status]}${h.attributed ? ' · via CRM' : ''}</small></span>
      ${fin ? `<span class="hl-val">${money(h.price)}</span>` : ''}</li>`).join('') || '<li class="muted">Sem atendimentos.</li>'}</ul>
    ${c.interactions.length ? `<h3>Contatos comerciais (${c.interactions.length})</h3>
    <ul class="history-list">${c.interactions.map((i) => `<li><span class="hl-date">${d(i.createdAt)}<small>${timeOf(zdate(i.createdAt))}</small></span>
      <span class="hl-main"><b>${esc(i.templateName || i.reason)}</b><small class="muted">${esc(i.userName || '')} · ${esc(i.status)}${i.nextContactAt ? ` · retomar ${d(i.nextContactAt)}` : ''}</small>${i.resultNote ? `<small>${esc(i.resultNote)}</small>` : ''}</span></li>`).join('')}</ul>` : ''}`;

  body.querySelector('#ce-phone')?.addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
  let consent = c.consent;
  body.querySelector('#ce-consent')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    consent = b.dataset.v;
    body.querySelectorAll('#ce-consent button').forEach((x) => x.classList.toggle('on', x === b));
  });
  body.querySelector('#ce-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        await api(`/clients/${id}`, { method: 'PATCH', body: { name: $('#ce-name', body).value, phone: $('#ce-phone', body).value, email: $('#ce-email', body).value, consent, doNotContact: $('#ce-dnc', body).checked, preferences: $('#ce-pref', body).value, notes: $('#ce-notes', body).value } });
        toast('Cliente atualizado.');
        load();
      } catch (err) { toast(err.message, 'err'); }
    });
  });
  body.querySelector('[data-c=wa]')?.addEventListener('click', () => contactFlow({ clientId: id, reason: c.nextBooking ? 'confirmation' : 'recovery', bookingId: c.nextBooking?.id }));
  body.querySelector('[data-c=wait]')?.addEventListener('click', () => waitlistAddSheet(id, c.name));
  body.querySelector('[data-c=book]')?.addEventListener('click', async () => {
    const { newBookingSheet } = await import('./agenda.js');
    newBookingSheet({ client: { id, name: c.name, phone: c.phone }, proId: c.preferredPro && proById(c.preferredPro) ? c.preferredPro : undefined, serviceId: c.habitualService });
  });

}

function newClientSheet() {
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('user-plus')}</span><div><h2>Novo cliente</h2><p class="muted">O telefone evita cadastro duplicado: se já existir, avisamos.</p></div></div>
    <form class="form" id="nc-form">
      <label class="field"><span>Nome</span><div class="input">${icon('user')}<input id="n-name" required autocomplete="off" /></div></label>
      <label class="field"><span>WhatsApp</span><div class="input">${icon('phone')}<input id="n-phone" type="tel" inputmode="tel" placeholder="(11) 90000-0000" /></div></label>
      <label class="field"><span>E-mail <small class="muted">(opcional)</small></span><div class="input">${icon('mail')}<input id="n-email" type="email" /></div></label>
      <div class="field"><span>Como chegou</span><div class="seg seg--wide" id="n-src">${['telefone', 'presencial', 'painel'].map((s) => `<button type="button" data-v="${s}" class="${s === 'telefone' ? 'on' : ''}">${SOURCE[s]}</button>`).join('')}</div></div>
      <label class="check-row"><input type="checkbox" id="n-consent" /><span>Cliente autorizou contato pelo WhatsApp</span></label>
      <label class="field"><span>Observações <small class="muted">(opcional)</small></span><div class="input textarea"><textarea id="n-notes" rows="2"></textarea></div></label>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--lg btn--block" type="submit">${icon('check')} Cadastrar</button></div>
    </form>`, { label: 'Novo cliente' });
  let src = 'telefone';
  $('#n-src', body).addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (!b) return; src = b.dataset.v; body.querySelectorAll('#n-src button').forEach((x) => x.classList.toggle('on', x === b)); });
  $('#n-phone', body).addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
  $('#nc-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const r = await api('/clients', { method: 'POST', body: { name: $('#n-name', body).value, phone: $('#n-phone', body).value, email: $('#n-email', body).value, source: src, consent: $('#n-consent', body).checked ? 'granted' : 'unknown', notes: $('#n-notes', body).value } });
        closeSheet({ silent: true });
        toast('Cliente cadastrado.');
        location.hash = `#clientes/${r.id}`;
        load();
      } catch (err) {
        if (err.code === 'duplicate' && err.data?.clientId) {
          toast(err.message, 'info');
          closeSheet({ silent: true });
          location.hash = `#clientes/${err.data.clientId}`;
          return;
        }
        toast(err.message, 'err');
      }
    });
  });
}

export const actions = {
  open(el) { location.hash = `#clientes/${el.dataset.id}`; },
  'new-client': newClientSheet,
  'more-clients'() { K.offset += 50; load(); },
};
