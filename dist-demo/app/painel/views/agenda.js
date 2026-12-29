// Agenda operacional: visão diária (padrão), lista cronológica no celular e colunas por profissional no desktop.
// Ações em bottom sheets: confirmar, concluir, falta, remarcar, cancelar, bloquear e criar atendimento.
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, closeSheet, confirmSheet, debounce, onSwipe, openSheet, toast } from '../../shared/ui.js';
import { duration, esc, longDate, maskPhone, minutesOfDay, money, monthShort, timeOf, toMin, weekdayShort, zdate, znow } from '../../shared/utils.js';
import { activePros, api, can, P, proById, serviceById } from '../state.js';
import { contactFlow } from './crm.js';

const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromKey = (k) => new Date(`${k}T00:00:00`);
const shiftKey = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
const todayKey = () => keyOf(znow());

const A = { date: todayKey(), pro: 'all', data: null, showCancelled: false, seq: 0 };
let view = null;

const STATUS = {
  confirmed: (b) => (b.confirmation === 'confirmed' ? ['ok', 'Confirmado'] : ['wait', 'A confirmar']),
  completed: () => ['done', 'Realizado'],
  no_show: () => ['bad', 'Falta'],
  cancelled: () => ['muted', 'Cancelado'],
};
const CHANNEL = { site: 'Site', telefone: 'Telefone', presencial: 'Presencial', painel: 'Painel' };

export function render(el) {
  view = el;
  const pros = activePros();
  if (A.pro !== 'all' && !pros.some((p) => p.id === A.pro)) A.pro = 'all';
  if (!can('agenda.all') && P.me.proId) A.pro = P.me.proId;
  const d = fromKey(A.date);
  const isToday = A.date === todayKey();
  el.innerHTML = `
    <section class="agenda-head">
      <div class="date-nav">
        <button class="icon-btn" data-action="day" data-dir="-1" aria-label="Dia anterior">${icon('left')}</button>
        <label class="date-pick">
          <span><b>${isToday ? 'Hoje' : weekdayShort(d)}</b> ${d.getDate()} ${monthShort(d)}</span>
          <input type="date" id="date-input" value="${A.date}" aria-label="Escolher data" />
        </label>
        <button class="icon-btn" data-action="day" data-dir="1" aria-label="Próximo dia">${icon('right')}</button>
        ${isToday ? '' : '<button class="btn btn--ghost sm" data-action="today">Hoje</button>'}
      </div>
      <div class="agenda-tools">
        ${can('agenda.manage') ? `<button class="btn btn--ghost sm" data-action="new-block">${icon('ban')} <span class="hide-sm">Bloquear</span></button>
        <button class="btn btn--primary sm hide-sm" data-action="new-booking">${icon('plus')} Novo atendimento</button>` : ''}
      </div>
    </section>
    ${pros.length > 1 && can('agenda.all') ? `<div class="chip-row no-swipe" role="tablist" aria-label="Profissional">
      <button class="pro-chip ${A.pro === 'all' ? 'active' : ''}" data-action="pro" data-id="all">${icon('users')}<span>Todos</span></button>
      ${pros.map((p) => `<button class="pro-chip ${A.pro === p.id ? 'active' : ''}" data-action="pro" data-id="${esc(p.id)}">${avatar(p, 'xs')}<span>${esc(p.name.split(' ')[0])}</span></button>`).join('')}
    </div>` : ''}
    <div id="agenda-body" class="agenda-body">${A.data ? body() : '<div class="sk-list">' + '<div class="card sk-card"><span class="sk sk-line w60"></span></div>'.repeat(4) + '</div>'}</div>
    ${can('agenda.manage') ? `<button class="fab" data-action="new-booking" aria-label="Novo atendimento">${icon('plus')}</button>` : ''}`;
  el.querySelector('#date-input').addEventListener('change', (e) => { if (e.target.value) { A.date = e.target.value; A.data = null; render(view); } });
  onSwipe(el.querySelector('#agenda-body'), { left: () => go(1), right: () => go(-1) });
  load();
  const sub = location.hash.split('/')[1];
  if (sub === 'novo' && can('agenda.manage')) { history.replaceState(null, '', '#agenda'); newBookingSheet(); }
}

export const onSubRoute = (parts) => { if (parts[0] === 'novo') { history.replaceState(null, '', '#agenda'); newBookingSheet(); } };
export const refresh = debounce(() => { if (P.route === 'agenda') load(); }, 400);

function go(n) { A.date = shiftKey(A.date, n); A.data = null; render(view); }

async function load() {
  const seq = ++A.seq;
  try {
    const q = new URLSearchParams({ date: A.date, ...(A.pro !== 'all' ? { pro: A.pro } : {}) });
    const data = await api(`/agenda?${q}`);
    if (seq !== A.seq || P.route !== 'agenda') return;
    A.data = data;
    $('#agenda-body').innerHTML = body();
    const now = $('.now-row, .now-line');
    if (now && A.date === todayKey()) now.scrollIntoView({ block: 'center', behavior: 'smooth' });
  } catch (err) { toast(err.message, 'err'); }
}

function items() {
  const list = [
    ...A.data.bookings.filter((b) => A.showCancelled || b.status !== 'cancelled').map((b) => ({ type: 'booking', ...b })),
    ...A.data.blocks.map((b) => ({ type: 'block', ...b })),
  ];
  return list.sort((a, b) => a.start - b.start || (a.type === 'block') - (b.type === 'block'));
}

function body() {
  const all = items();
  const cancelled = A.data.bookings.filter((b) => b.status === 'cancelled').length;
  const active = A.data.bookings.filter((b) => b.status !== 'cancelled');
  const revenue = active.reduce((s, b) => s + (b.price || 0), 0);
  const summary = `<div class="day-summary">
    <span><b>${active.length}</b> atendimento${active.length === 1 ? '' : 's'}</span>
    ${can('finance.view') || P.me.proId ? `<span><b>${money(revenue).replace('Grátis', 'R$ 0')}</b> previstos</span>` : ''}
    <span><b>${active.filter((b) => b.confirmation === 'confirmed' || b.status !== 'confirmed').length}</b> confirmados</span>
    ${cancelled ? `<button class="linklike sm" data-action="toggle-cancelled">${A.showCancelled ? 'Ocultar' : 'Mostrar'} ${cancelled} cancelado(s)</button>` : ''}
  </div>`;
  if (!all.length) {
    const closed = A.data.pros.every((p) => !p.hours[fromKey(A.date).getDay()]);
    return `${summary}<div class="card empty big">${icon('calendar')}<p>${closed ? 'Estabelecimento fechado neste dia.' : 'Nenhum atendimento neste dia.'}</p>
      ${can('agenda.manage') && !closed ? `<button class="btn btn--primary" data-action="new-booking">${icon('plus')} Novo atendimento</button>` : ''}</div>`;
  }
  return `${summary}${listView(all)}${columnsView()}`;
}

/* Lista cronológica (celular e tablet) */
function listView(all) {
  const now = Date.now();
  let nowShown = A.date !== todayKey();
  const rows = [];
  for (const it of all) {
    if (!nowShown && it.start > now) { rows.push(`<li class="now-row" aria-label="Agora"><span>${timeOf(znow())}</span></li>`); nowShown = true; }
    rows.push(it.type === 'block' ? blockCard(it) : bookingCard(it));
  }
  if (!nowShown) rows.push(`<li class="now-row"><span>${timeOf(znow())}</span></li>`);
  return `<ul class="appt-list">${rows.join('')}</ul>`;
}

function bookingCard(b) {
  const pro = proById(b.proId);
  const [cls, label] = STATUS[b.status](b);
  const s = zdate(b.start), e = zdate(b.end);
  const past = b.end < Date.now();
  return `<li><button class="appt ${b.status} ${past ? 'past' : ''}" data-action="open" data-id="${esc(b.id)}">
    <span class="appt-time"><b>${timeOf(s)}</b><small>${timeOf(e)}</small></span>
    <span class="appt-main">
      <b>${esc(b.clientName)}</b>
      <span class="muted">${esc(b.serviceName)}${A.pro === 'all' && pro ? ` · ${esc(pro.name.split(' ')[0])}` : ''}</span>
    </span>
    <span class="appt-side"><span class="st st--${cls}">${label}</span>${b.price !== null && b.price !== undefined ? `<small>${money(b.price)}</small>` : ''}</span>
  </button></li>`;
}

function blockCard(x) {
  const pro = proById(x.proId);
  return `<li><button class="appt block" data-action="open-block" data-id="${esc(x.id)}">
    <span class="appt-time"><b>${timeOf(zdate(x.start))}</b><small>${timeOf(zdate(x.end))}</small></span>
    <span class="appt-main"><b>${icon('ban')} Bloqueado</b><span class="muted">${esc(x.reason || 'Sem motivo')}${pro ? ` · ${esc(pro.name.split(' ')[0])}` : ''}</span></span>
  </button></li>`;
}

/* Colunas por profissional (desktop) */
const HOUR = 64;
function columnsView() {
  const pros = A.data.pros;
  const day = fromKey(A.date);
  const open = pros.map((p) => p.hours[day.getDay()]).filter(Boolean);
  if (!open.length) return '';
  const startH = Math.floor(Math.min(...open.map(([a]) => toMin(a))) / 60);
  const endH = Math.ceil(Math.max(...open.map(([, b]) => toMin(b))) / 60);
  const total = endH - startH;
  const top = (ms) => ((minutesOfDay(zdate(ms)) / 60) - startH) * HOUR;
  const nowM = minutesOfDay(znow()) / 60;
  const cols = pros.map((p) => {
    const h = p.hours[day.getDay()];
    let shade = '';
    if (!h) shade = '<div class="wg-closed" style="top:0;height:100%"><span>Folga</span></div>';
    else {
      const a = (toMin(h[0]) / 60 - startH) * HOUR, b = (toMin(h[1]) / 60 - startH) * HOUR;
      if (a > 0) shade += `<div class="wg-off" style="top:0;height:${a}px"></div>`;
      if (b < total * HOUR) shade += `<div class="wg-off" style="top:${b}px;height:${total * HOUR - b}px"></div>`;
      shade += p.breaks.map(([x, y]) => `<div class="wg-break" style="top:${(toMin(x) / 60 - startH) * HOUR}px;height:${((toMin(y) - toMin(x)) / 60) * HOUR}px"><span>Intervalo</span></div>`).join('');
    }
    const evs = items().filter((it) => it.proId === p.id).map((it) => {
      const t = Math.max(0, top(it.start));
      const ht = Math.max(24, ((it.end - it.start) / 3600_000) * HOUR - 3);
      if (it.type === 'block') return `<button class="ev ev--ext" style="top:${t}px;height:${ht}px" data-action="open-block" data-id="${esc(it.id)}"><span class="ev-time">${timeOf(zdate(it.start))}</span><b>Bloqueado</b></button>`;
      const [cls] = STATUS[it.status](it);
      return `<button class="ev st-ev--${cls} ${it.end < Date.now() ? 'ev--past' : ''} ${ht < 58 ? 'ev--compact' : ''}" style="top:${t}px;height:${ht}px" data-action="open" data-id="${esc(it.id)}">
        <span class="ev-time">${timeOf(zdate(it.start))}</span><b>${esc(it.clientName)}</b>${ht < 58 ? '' : `<span class="ev-svc">${esc(it.serviceName)}</span>`}</button>`;
    }).join('');
    const line = A.date === todayKey() && nowM >= startH && nowM <= endH ? `<div class="now-line" style="top:${(nowM - startH) * HOUR}px"></div>` : '';
    return `<div class="wg-col">${shade}${evs}${line}</div>`;
  }).join('');
  return `<div class="card day-cols"><div class="week-scroll"><div class="wg" style="--rows:${total};--hour:${HOUR}px;grid-template-columns:58px repeat(${pros.length}, minmax(140px, 1fr));min-width:${58 + pros.length * 140}px">
    <div class="wg-corner"></div>${pros.map((p) => `<div class="wg-day-head">${avatar(p, 'xs')}<span>${esc(p.name.split(' ')[0])}</span></div>`).join('')}
    <div class="wg-hours">${Array.from({ length: total }, (_, i) => `<span style="top:${i * HOUR}px">${String(startH + i).padStart(2, '0')}:00</span>`).join('')}</div>
    ${cols}</div></div></div>`;
}

/* ───────────── Detalhe do atendimento ───────────── */
function bookingSheet(b) {
  const pro = proById(b.proId);
  const [cls, label] = STATUS[b.status](b);
  const s = zdate(b.start), e = zdate(b.end);
  const started = b.start <= Date.now();
  const manage = can('agenda.manage');
  const rows = [
    ['clock', 'Horário', `${longDate(s)} · ${timeOf(s)} – ${timeOf(e)}`],
    ['user', 'Profissional', pro ? esc(pro.name) : ''],
    ['phone', 'WhatsApp', esc(b.clientPhone || '')],
    ['wallet', 'Valor', b.price !== null ? money(b.price) : ''],
    ['grid', 'Origem', `${CHANNEL[b.channel] || b.channel}${b.attributed ? ' · veio de contato do CRM' : ''}${b.rescheduleCount ? ` · remarcado ${b.rescheduleCount}×` : ''}`],
    ['pin', 'Local do corpo', esc(b.placement || '')],
    ['sparkle', 'Tamanho', esc(b.size || '')],
    ['note', 'Observações', esc(b.notes || '')],
  ].filter((r) => r[2]);
  const body = openSheet(`
    <div class="modal-head">${avatar({ name: b.clientName, hue: pro?.hue }, 'lg')}
      <div><h2>${esc(b.clientName)}</h2><p class="muted">${esc(b.serviceName)} <span class="st st--${cls}">${label}</span></p></div></div>
    <ul class="detail-list">${rows.map(([ic, l, v]) => `<li>${icon(ic)}<span><small>${l}</small>${v}</span></li>`).join('')}</ul>
    <div class="action-grid">
      ${manage && b.status === 'confirmed' && !started ? `<button class="btn btn--ghost" data-sheet="confirm-toggle">${icon('check-circle')} ${b.confirmation === 'confirmed' ? 'Desfazer confirmação' : 'Cliente confirmou'}</button>` : ''}
      ${can('crm.use') && b.status === 'confirmed' && !started && b.customerId ? `<button class="btn btn--ghost" data-sheet="wa-confirm">${icon('whatsapp')} Confirmar pelo WhatsApp</button>` : ''}
      ${manage && b.status === 'confirmed' && started ? `<button class="btn btn--primary" data-sheet="complete">${icon('check')} Concluir</button><button class="btn btn--ghost" data-sheet="no-show">${icon('x')} Falta</button>` : ''}
      ${manage && (b.status === 'completed' || b.status === 'no_show') ? `<button class="btn btn--ghost" data-sheet="reopen">${icon('sync')} Voltar para agendado</button>` : ''}
      ${manage && b.status === 'confirmed' ? `<button class="btn btn--ghost" data-sheet="reschedule">${icon('move')} Remarcar</button><button class="btn btn--danger" data-sheet="cancel">${icon('trash')} Cancelar</button>` : ''}
      ${can('clients.view') && b.customerId ? `<a class="btn btn--ghost" href="#clientes/${esc(b.customerId)}">${icon('user')} Ver cliente</a>` : ''}
    </div>`, { label: 'Atendimento' });
  const act = async (btn, fn, msg) => busy(btn, async () => { try { await fn(); closeSheet({ silent: true }); toast(msg); load(); } catch (err) { toast(err.message, 'err'); } });
  body.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-sheet]');
    if (!btn) return;
    const k = btn.dataset.sheet;
    if (k === 'confirm-toggle') act(btn, () => api(`/bookings/${b.id}`, { method: 'PATCH', body: { confirmation: b.confirmation === 'confirmed' ? 'pending' : 'confirmed' } }), 'Confirmação atualizada.');
    if (k === 'complete') act(btn, () => api(`/bookings/${b.id}`, { method: 'PATCH', body: { status: 'completed' } }), 'Atendimento concluído.');
    if (k === 'no-show') act(btn, () => api(`/bookings/${b.id}`, { method: 'PATCH', body: { status: 'no_show' } }), 'Falta registrada.');
    if (k === 'reopen') act(btn, () => api(`/bookings/${b.id}`, { method: 'PATCH', body: { status: 'confirmed' } }), 'Atendimento reaberto.');
    if (k === 'reschedule') rescheduleSheet(b);
    if (k === 'wa-confirm') contactFlow({ clientId: b.customerId, reason: 'confirmation', bookingId: b.id, onDone: () => {} });
    if (k === 'cancel') {
      if (!await confirmSheet({ title: 'Cancelar atendimento?', text: `${b.clientName} · ${timeOf(s)}. O horário volta a ficar livre e a lista de espera é avisada.`, confirm: 'Cancelar atendimento', danger: true })) { bookingSheet(b); return; }
      try { await api(`/bookings/${b.id}/cancel`, { method: 'POST', body: {} }); toast('Atendimento cancelado.'); load(); } catch (err) { toast(err.message, 'err'); }
    }
  });
}

function blockSheetView(x) {
  const pro = proById(x.proId);
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('ban')}</span><div><h2>Horário bloqueado</h2><p class="muted">${pro ? esc(pro.name) : ''} · ${timeOf(zdate(x.start))} – ${timeOf(zdate(x.end))}</p></div></div>
    <p>${esc(x.reason || 'Sem motivo informado')}</p>
    ${can('agenda.manage') ? '<div class="modal-actions sticky-foot"><button class="btn btn--danger btn--block" data-sheet="unblock">Desbloquear</button></div>' : ''}`, { label: 'Bloqueio' });
  body.querySelector('[data-sheet=unblock]')?.addEventListener('click', (ev) => busy(ev.currentTarget, async () => {
    try { await api(`/blocks/${x.id}`, { method: 'DELETE' }); closeSheet({ silent: true }); toast('Horário liberado.'); load(); } catch (err) { toast(err.message, 'err'); }
  }));
}

/* ───────────── Seletor de horário (novo atendimento e remarcação) ───────────── */
async function loadSlots(box, { pro, service, date, onPick, selected }) {
  box.innerHTML = '<div class="slots">' + '<span class="sk sk-slot"></span>'.repeat(8) + '</div>';
  try {
    const { slots } = await api(`/slots?${new URLSearchParams({ pro, service, date })}`);
    if (!slots.length) { box.innerHTML = `<p class="muted small">${icon('info')} Sem horários neste dia (folga ou fora do expediente).</p>`; return; }
    box.innerHTML = `<div class="slots">${slots.map((s) => `<button type="button" class="slot ${s.free ? 'free' : 'busy'} ${selected === s.start ? 'selected' : ''}" data-start="${s.start}" ${s.free ? '' : 'disabled'}>${s.time}</button>`).join('')}</div>`;
    box.querySelectorAll('.slot').forEach((b) => b.addEventListener('click', () => {
      box.querySelectorAll('.slot.selected').forEach((x) => x.classList.remove('selected'));
      b.classList.add('selected');
      onPick(Number(b.dataset.start));
    }));
  } catch (err) { box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`; }
}

function newBookingSheet(prefill = {}) {
  const pros = activePros();
  if (!pros.length) { toast('Nenhum profissional na sua agenda.', 'err'); return; }
  const st = {
    client: prefill.client || null, pro: prefill.proId || (A.pro !== 'all' ? A.pro : pros[0].id), service: null, date: prefill.date || A.date, start: null,
    channel: 'telefone', newClient: false,
  };
  const svcsFor = (proId) => P.catalog.services.filter((s) => s.active && s.category === proById(proId)?.category);
  st.service = prefill.serviceId || svcsFor(st.pro)[0]?.id;
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('plus')}</span><div><h2>Novo atendimento</h2><p class="muted">Usa a mesma trava do site: se o horário for ocupado agora, nada é gravado.</p></div></div>
    <form class="form" id="nb-form" novalidate>
      <div class="field">
        <span>Cliente</span>
        <div id="nb-client"></div>
      </div>
      <div class="field-row">
        <label class="field"><span>Profissional</span><div class="input">${icon('user')}<select id="nb-pro">${pros.map((p) => `<option value="${esc(p.id)}" ${p.id === st.pro ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></label>
        <label class="field"><span>Serviço</span><div class="input">${icon('scissors')}<select id="nb-svc"></select></div></label>
      </div>
      <label class="field"><span>Data</span><div class="input">${icon('calendar')}<input type="date" id="nb-date" value="${st.date}" /></div></label>
      <div class="field"><span>Horário</span><div id="nb-slots"></div></div>
      <div class="field"><span>Como foi marcado</span><div class="seg seg--wide" id="nb-channel">
        ${['telefone', 'presencial', 'painel'].map((c) => `<button type="button" data-c="${c}" class="${st.channel === c ? 'on' : ''}">${CHANNEL[c]}</button>`).join('')}</div></div>
      <details class="field-more"><summary>Observações <small class="muted">(opcional)</small></summary><div class="input textarea"><textarea id="nb-notes" rows="2"></textarea></div></details>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--lg btn--block" type="submit" id="nb-save" disabled>${icon('check')} Agendar</button></div>
    </form>`, { label: 'Novo atendimento' });

  const valid = () => Boolean(st.start && st.service && (st.client || (st.newClient && $('#nc-name', body)?.value.trim().length >= 2 && ($('#nc-phone', body)?.value || '').replace(/\D/g, '').length >= 10)));
  const refreshSave = () => { $('#nb-save', body).disabled = !valid(); };
  const fillServices = () => {
    $('#nb-svc', body).innerHTML = svcsFor(st.pro).map((s) => `<option value="${esc(s.id)}" ${s.id === st.service ? 'selected' : ''}>${esc(s.name)} · ${duration(s.duration)}</option>`).join('');
    if (!svcsFor(st.pro).some((s) => s.id === st.service)) st.service = svcsFor(st.pro)[0]?.id;
  };
  const slots = () => { st.start = null; refreshSave(); loadSlots($('#nb-slots', body), { pro: st.pro, service: st.service, date: st.date, onPick: (t) => { st.start = t; refreshSave(); } }); };
  clientPicker($('#nb-client', body), st, refreshSave);
  fillServices();
  slots();
  $('#nb-pro', body).addEventListener('change', (e) => { st.pro = e.target.value; fillServices(); slots(); });
  $('#nb-svc', body).addEventListener('change', (e) => { st.service = e.target.value; slots(); });
  $('#nb-date', body).addEventListener('change', (e) => { st.date = e.target.value; slots(); });
  $('#nb-channel', body).addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; st.channel = b.dataset.c; $$('#nb-channel button', body).forEach((x) => x.classList.toggle('on', x === b)); });
  body.addEventListener('input', refreshSave);
  $('#nb-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!valid()) return;
    await busy($('#nb-save', body), async () => {
      try {
        const payload = { proId: st.pro, serviceId: st.service, start: st.start, channel: st.channel, notes: $('#nb-notes', body).value, waitlistOfferId: prefill.offerId, interactionId: prefill.interactionId };
        if (st.client) payload.clientId = st.client.id;
        else Object.assign(payload, { name: $('#nc-name', body).value, phone: $('#nc-phone', body).value, consent: $('#nc-consent', body).checked });
        const b = await api('/bookings', { method: 'POST', body: payload });
        closeSheet({ silent: true });
        toast(`Agendado: ${b.clientName}, ${timeOf(zdate(b.start))}.`);
        prefill.onDone?.(b);
        A.date = keyOf(zdate(b.start));
        if (P.route === 'agenda') render(view);
      } catch (err) {
        toast(err.message, 'err');
        if (err.status === 409) slots();
      }
    });
  });
}
export { newBookingSheet };

/** Busca de cliente com opção de cadastro rápido (deduplicado pelo telefone no servidor). */
function clientPicker(box, st, onChange) {
  const draw = () => {
    if (st.client) {
      box.innerHTML = `<div class="picked">${avatar(st.client, 'xs')}<span><b>${esc(st.client.name)}</b><small class="muted">${esc(st.client.phone || '')}</small></span>
        <button type="button" class="linklike sm" data-pick="clear">trocar</button></div>`;
    } else if (st.newClient) {
      box.innerHTML = `<div class="field-row">
          <div class="input">${icon('user')}<input id="nc-name" placeholder="Nome" autocomplete="off" aria-label="Nome do cliente" /></div>
          <div class="input">${icon('phone')}<input id="nc-phone" type="tel" inputmode="tel" placeholder="WhatsApp (11) 9…" aria-label="WhatsApp do cliente" /></div>
        </div>
        <label class="check-row"><input type="checkbox" id="nc-consent" /><span>Cliente autorizou contato pelo WhatsApp</span></label>
        <button type="button" class="linklike sm" data-pick="search">buscar cliente existente</button>`;
      box.querySelector('#nc-phone').addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
      box.querySelector('#nc-name').focus();
    } else {
      box.innerHTML = `<div class="input">${icon('search')}<input id="cl-search" placeholder="Buscar por nome ou telefone" autocomplete="off" aria-label="Buscar cliente" /></div>
        <ul class="pick-list" id="cl-results"></ul>
        ${can('clients.edit') ? `<button type="button" class="btn btn--ghost sm" data-pick="new">${icon('user-plus')} Cliente novo</button>` : ''}`;
      const input = box.querySelector('#cl-search');
      const search = debounce(async () => {
        const q = input.value.trim();
        const ul = box.querySelector('#cl-results');
        if (q.length < 2) { ul.innerHTML = ''; return; }
        try {
          const { clients } = await api(`/clients?${new URLSearchParams({ q, limit: 6 })}`);
          ul.innerHTML = clients.map((c) => `<li><button type="button" data-pick="c" data-id="${esc(c.id)}">${avatar(c, 'xs')}<span><b>${esc(c.name)}</b><small class="muted">${esc(c.phone)} · ${c.visits} visita(s)</small></span></button></li>`).join('')
            || '<li class="muted small">Nenhum cliente encontrado.</li>';
          ul._data = clients;
        } catch (err) { toast(err.message, 'err'); }
      }, 250);
      input.addEventListener('input', search);
    }
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    if (b.dataset.pick === 'clear') st.client = null;
    if (b.dataset.pick === 'new') st.newClient = true;
    if (b.dataset.pick === 'search') st.newClient = false;
    if (b.dataset.pick === 'c') st.client = box.querySelector('#cl-results')._data.find((c) => c.id === b.dataset.id);
    draw();
    onChange();
  });
  draw();
}

function rescheduleSheet(b) {
  const svc = serviceById(b.serviceId);
  const pros = activePros().filter((p) => p.category === proById(b.proId)?.category);
  const st = { pro: b.proId, date: keyOf(zdate(b.start)), start: null };
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('move')}</span><div><h2>Remarcar</h2><p class="muted">${esc(b.clientName)} · ${esc(svc?.name || b.serviceName)} · hoje às ${timeOf(zdate(b.start))}</p></div></div>
    <form class="form" id="rs-form">
      <div class="field-row">
        <label class="field"><span>Profissional</span><div class="input"><select id="rs-pro">${pros.map((p) => `<option value="${esc(p.id)}" ${p.id === st.pro ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></label>
        <label class="field"><span>Data</span><div class="input"><input type="date" id="rs-date" value="${st.date}" /></div></label>
      </div>
      <div class="field"><span>Novo horário</span><div id="rs-slots"></div></div>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--lg btn--block" type="submit" id="rs-save" disabled>${icon('check')} Remarcar</button></div>
    </form>`, { label: 'Remarcar' });
  const slots = () => { st.start = null; $('#rs-save', body).disabled = true; loadSlots($('#rs-slots', body), { pro: st.pro, service: b.serviceId, date: st.date, onPick: (t) => { st.start = t; $('#rs-save', body).disabled = false; } }); };
  slots();
  $('#rs-pro', body).addEventListener('change', (e) => { st.pro = e.target.value; slots(); });
  $('#rs-date', body).addEventListener('change', (e) => { st.date = e.target.value; slots(); });
  $('#rs-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    await busy($('#rs-save', body), async () => {
      try { await api(`/bookings/${b.id}/reschedule`, { method: 'POST', body: { proId: st.pro, start: st.start } }); closeSheet({ silent: true }); toast('Atendimento remarcado.'); load(); } catch (err) { toast(err.message, 'err'); if (err.status === 409) slots(); }
    });
  });
}

function newBlockSheet() {
  const pros = activePros();
  const times = [];
  for (let m = 6 * 60; m <= 23 * 60; m += 15) times.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('ban')}</span><div><h2>Bloquear horário</h2><p class="muted">O período some do site. Não é possível bloquear por cima de atendimentos.</p></div></div>
    <form class="form" id="bl-form">
      <div class="field-row">
        <label class="field"><span>Profissional</span><div class="input"><select id="bl-pro">${pros.map((p) => `<option value="${esc(p.id)}" ${A.pro === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></label>
        <label class="field"><span>Data</span><div class="input"><input type="date" id="bl-date" value="${A.date}" /></div></label>
      </div>
      <div class="field-row">
        <label class="field"><span>Das</span><div class="input"><select id="bl-from">${times.map((t) => `<option ${t === '12:00' ? 'selected' : ''}>${t}</option>`).join('')}</select></div></label>
        <label class="field"><span>Até</span><div class="input"><select id="bl-to">${times.map((t) => `<option ${t === '13:00' ? 'selected' : ''}>${t}</option>`).join('')}</select></div></label>
      </div>
      <label class="field"><span>Motivo <small class="muted">(opcional)</small></span><div class="input"><input id="bl-reason" maxlength="120" placeholder="Ex.: médico, curso, folga" /></div></label>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--lg btn--block" type="submit">${icon('ban')} Bloquear</button></div>
    </form>`, { label: 'Bloquear horário' });
  $('#bl-form', body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const day = $('#bl-date', body).value;
    // Converte a hora de parede do estúdio em instante: usa o deslocamento do próprio dia
    const toMs = (hhmm) => { const local = new Date(`${day}T${hhmm}:00`); const z = zdate(local.getTime()); return local.getTime() - (z.getTime() - local.getTime()); };
    await busy(e.submitter, async () => {
      try {
        await api('/blocks', { method: 'POST', body: { proId: $('#bl-pro', body).value, start: toMs($('#bl-from', body).value), end: toMs($('#bl-to', body).value), reason: $('#bl-reason', body).value } });
        closeSheet({ silent: true }); toast('Horário bloqueado.'); A.date = day; render(view);
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

export const actions = {
  day: (el) => go(Number(el.dataset.dir)),
  today() { A.date = todayKey(); A.data = null; render(view); },
  pro(el) { A.pro = el.dataset.id; A.data = null; render(view); },
  'toggle-cancelled'() { A.showCancelled = !A.showCancelled; $('#agenda-body').innerHTML = body(); },
  open(el) { const b = A.data.bookings.find((x) => x.id === el.dataset.id); if (b) bookingSheet(b); },
  'open-block'(el) { const x = A.data.blocks.find((b) => b.id === el.dataset.id); if (x) blockSheetView(x); },
  'new-booking': () => newBookingSheet(),
  'new-block': newBlockSheet,
};
