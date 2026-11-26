import { CONFIG } from './config.js';
import { BODY_PLACEMENTS, CATEGORIES, PROFESSIONALS, SERVICES, proById, serviceById } from './data.js';
import { Calendar, googleTemplateLink } from './calendar-service.js';
import { GoogleCalendar } from './google-calendar.js';
import { googleLogo, icon } from './icons.js';
import {
  addDays, addMinutes, atMinutes, dayKey, duration, esc, fromMin, initials, longDate, maskPhone,
  minutesOfDay, money, monthShort, monthYear, overlaps, sameDay, shortDate, startOfDay, startOfWeek,
  timeOf, toMin, weekdayLong, weekdayShort,
} from './utils.js';

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');

/* ═════════════════════════ Estado ═════════════════════════ */
const emptyClient = () => ({ name: '', phone: '', email: '', notes: '', placement: '', size: '' });

const state = {
  view: 'book',
  mode: 'barber',
  step: 1,
  booking: { proId: null, serviceId: null, day: null, time: null, client: emptyClient() },
  avail: null,            // { proId, appts } — cache de disponibilidade do profissional
  loadingAvail: false,
  submitting: false,
  success: null,          // agendamento recém-criado
  dash: { proId: PROFESSIONALS[0].id, weekStart: startOfWeek(new Date()), appts: [], loading: false },
};

const STEPS = ['Profissional', 'Serviço', 'Data & hora', 'Seus dados'];

/* ═════════════════════════ Utilidades de UI ═════════════════════════ */
function setMode(mode) {
  state.mode = mode;
  document.documentElement.dataset.mode = mode;
}

function toast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.innerHTML = `${icon(type === 'ok' ? 'check' : type === 'err' ? 'x' : 'info')}<span>${esc(message)}</span>`;
  $('#toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, 3800);
}

function openModal(html, { wide = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `
    <div class="modal-backdrop" data-action="close-modal"></div>
    <div class="modal ${wide ? 'modal--wide' : ''}" role="dialog" aria-modal="true">
      <button class="icon-btn modal-close" data-action="close-modal" aria-label="Fechar">${icon('x')}</button>
      ${html}
    </div>`;
  requestAnimationFrame(() => root.classList.add('open'));
}
function closeModal() {
  const root = $('#modal-root');
  root.classList.remove('open');
  setTimeout(() => { root.innerHTML = ''; }, 200);
}

const avatar = (pro, size = '') =>
  `<span class="avatar ${size}" style="--h:${pro.hue}">${initials(pro.name)}</span>`;

/* ═════════════════════════ Header / Google ═════════════════════════ */
function renderHeader() {
  document.querySelectorAll('.tab').forEach((t) => {
    const active = t.dataset.view === state.view;
    t.classList.toggle('active', active);
    t.setAttribute('aria-selected', active);
  });
  const nav = $('.tabs');
  const active = $('.tab.active', nav);
  const ind = $('.tab-indicator', nav);
  if (active && ind) {
    ind.style.width = `${active.offsetWidth}px`;
    ind.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  const box = $('#google-status');
  if (!GoogleCalendar.configured) {
    box.innerHTML = `<button class="gpill gpill--demo" data-action="google-help" title="Como conectar o Google Agenda">
      <span class="pulse"></span> Modo demo ${icon('info')}</button>`;
  } else if (!GoogleCalendar.connected) {
    box.innerHTML = `<button class="btn btn--google" data-action="google-connect">${googleLogo}<span>Conectar Google Agenda</span></button>`;
  } else {
    box.innerHTML = `<div class="gpill gpill--on">${googleLogo}<span>Google Agenda</span><span class="live">sincronizado</span>
      <button class="icon-btn sm" data-action="google-disconnect" title="Desconectar">${icon('logout')}</button></div>`;
  }
}

function googleHelpModal() {
  openModal(`
    <div class="modal-head">
      <span class="modal-icon">${googleLogo}</span>
      <div><h2>Conectar ao Google Agenda</h2><p class="muted">O app está em <b>modo demo</b>: os horários ficam salvos neste navegador.</p></div>
    </div>
    <ol class="howto">
      <li>No <a href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" target="_blank" rel="noopener">Google Cloud Console</a>, ative a <b>Google Calendar API</b>.</li>
      <li>Configure a <b>tela de consentimento OAuth</b> e adicione seu e-mail como usuário de teste.</li>
      <li>Crie um <b>ID do cliente OAuth</b> (Aplicativo da Web) com a origem <code>${esc(location.origin)}</code>.</li>
      <li>Crie uma <b>chave de API</b> restrita à Calendar API.</li>
      <li>Preencha <code>GOOGLE_CLIENT_ID</code> e <code>GOOGLE_API_KEY</code> em <code>js/config.js</code> e recarregue.</li>
    </ol>
    <p class="muted small">Cada profissional pode ter a própria agenda: defina o <code>calendarId</code> em <code>js/data.js</code>.</p>
    <div class="modal-actions"><button class="btn btn--primary" data-action="close-modal">Entendi</button></div>
  `);
}

/* ═════════════════════════ Router ═════════════════════════ */
function render() {
  renderHeader();
  if (state.view === 'book') renderBooking();
  else renderDashboard();
}

function go(viewName) {
  if (state.view === viewName) return;
  state.view = viewName;
  if (viewName === 'dash') setMode(proById(state.dash.proId).category);
  else if (state.booking.proId) setMode(proById(state.booking.proId).category);
  view.classList.remove('enter');
  void view.offsetWidth;
  view.classList.add('enter');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  render();
}

/* ═════════════════════════ Agendamento ═════════════════════════ */
function canAdvance(step = state.step) {
  const b = state.booking;
  if (step === 1) return Boolean(b.proId);
  if (step === 2) return Boolean(b.serviceId);
  if (step === 3) return Boolean(b.day && b.time);
  if (step === 4) return b.client.name.trim().length >= 2 && b.client.phone.replace(/\D/g, '').length >= 10
    && (!b.client.email || /^\S+@\S+\.\S+$/.test(b.client.email));
  return false;
}

function renderBooking() {
  if (state.success) { view.innerHTML = successView(state.success); return; }

  view.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <span class="eyebrow">${icon('sparkle')} Agenda online · sem fila, sem ligação</span>
        <h1>Seu horário <em>na régua</em>,<br/>do corte à tattoo.</h1>
        <p class="lead">Escolha o profissional, o serviço e o melhor horário. A confirmação cai direto no Google Agenda.</p>
      </div>
      <div class="mode-switch" role="radiogroup" aria-label="Tipo de serviço">
        ${Object.values(CATEGORIES).map((c) => `
          <button class="mode-card ${state.mode === c.id ? 'active' : ''}" role="radio" aria-checked="${state.mode === c.id}" data-action="mode" data-mode="${c.id}">
            <span class="mode-ico">${icon(c.id === 'barber' ? 'scissors' : 'needle')}</span>
            <span class="mode-txt"><b>${c.label}</b><small>${c.tagline}</small></span>
            <span class="mode-check">${icon('check')}</span>
          </button>`).join('')}
      </div>
    </section>

    <section class="book-layout">
      <div class="card wizard">
        <ol class="stepper">
          ${STEPS.map((label, i) => {
            const n = i + 1;
            const done = n < state.step;
            const reachable = n <= state.step || (n === state.step + 1 && canAdvance());
            return `<li class="${n === state.step ? 'current' : ''} ${done ? 'done' : ''}">
              <button data-action="step" data-step="${n}" ${reachable ? '' : 'disabled'}>
                <span class="num">${done ? icon('check') : n}</span><span class="lbl">${label}</span>
              </button></li>`;
          }).join('')}
        </ol>
        <div class="step-body" id="step-body">${stepContent()}</div>
        <div class="wizard-foot">
          <button class="btn btn--ghost" data-action="back" ${state.step === 1 ? 'disabled' : ''}>${icon('left')} Voltar</button>
          ${state.step < 4
            ? `<button class="btn btn--primary" id="next-btn" data-action="next" ${canAdvance() ? '' : 'disabled'}>Continuar ${icon('arrow')}</button>`
            : `<button class="btn btn--primary btn--lg" id="next-btn" data-action="confirm" ${canAdvance() && !state.submitting ? '' : 'disabled'}>
                ${state.submitting ? '<span class="spinner"></span> Confirmando…' : `${icon('check')} Confirmar agendamento`}</button>`}
        </div>
      </div>
      <aside class="card summary" id="summary">${summaryContent()}</aside>
    </section>`;

  if (state.step === 3) ensureAvailability();
  $('#step-body')?.classList.add('fade');
}

function stepContent() {
  switch (state.step) {
    case 1: return stepPros();
    case 2: return stepServices();
    case 3: return stepDateTime();
    case 4: return stepDetails();
    default: return '';
  }
}

function stepPros() {
  const pros = PROFESSIONALS.filter((p) => p.category === state.mode);
  return `
    <header class="step-head"><h2>Com quem vai ser?</h2><p class="muted">${state.mode === 'barber' ? 'Barbeiros' : 'Artistas'} disponíveis no estúdio.</p></header>
    <div class="pro-grid">
      ${pros.map((p) => `
        <button class="pro-card ${state.booking.proId === p.id ? 'selected' : ''}" data-action="pick-pro" data-id="${p.id}">
          ${avatar(p, 'lg')}
          <span class="pro-info">
            <b>${esc(p.name)}</b>
            <span class="muted">${esc(p.role)}</span>
            <span class="rating">${icon('star')} ${p.rating.toFixed(1)} <span class="muted">(${p.reviews})</span></span>
          </span>
          <span class="chips">${p.specialties.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</span>
          <span class="select-dot">${icon('check')}</span>
        </button>`).join('')}
    </div>`;
}

function stepServices() {
  const svcs = SERVICES.filter((s) => s.category === state.mode);
  return `
    <header class="step-head"><h2>Qual serviço?</h2><p class="muted">Os valores são de referência e podem variar conforme o projeto.</p></header>
    <div class="svc-list">
      ${svcs.map((s) => `
        <button class="svc ${state.booking.serviceId === s.id ? 'selected' : ''}" data-action="pick-svc" data-id="${s.id}">
          <span class="svc-radio"></span>
          <span class="svc-main">
            <b>${esc(s.name)} ${s.badge ? `<span class="badge">${esc(s.badge)}</span>` : ''}</b>
            <span class="muted">${esc(s.desc)}</span>
          </span>
          <span class="svc-meta"><span class="price">${money(s.price)}</span><span class="muted">${icon('clock')} ${duration(s.duration)}</span></span>
        </button>`).join('')}
    </div>`;
}

/* ───── Disponibilidade ───── */
function daySlots(pro, svc, day, appts) {
  const hours = pro.hours[day.getDay()];
  if (!hours) return null;
  const [open, close] = hours.map(toMin);
  const minStart = addMinutes(new Date(), CONFIG.MIN_NOTICE_MIN);
  const breaks = pro.breaks.map(([a, b]) => [atMinutes(day, toMin(a)), atMinutes(day, toMin(b))]);
  const slots = [];
  for (let t = open; t + svc.duration <= close; t += pro.slotStep) {
    const start = atMinutes(day, t);
    const end = addMinutes(start, svc.duration);
    if (start < minStart) continue;
    const busy = breaks.some(([a, b]) => overlaps(start, end, a, b)) || appts.some((a) => overlaps(start, end, a.start, a.end));
    slots.push({ t, time: fromMin(t), busy });
  }
  return slots;
}

function bookingDays() {
  const today = startOfDay(new Date());
  return Array.from({ length: CONFIG.BOOKING_WINDOW_DAYS }, (_, i) => addDays(today, i));
}

async function ensureAvailability(force = false) {
  const { proId } = state.booking;
  if (!force && state.avail?.proId === proId) return;
  if (state.loadingAvail) return;
  state.loadingAvail = true;
  const pro = proById(proId);
  const days = bookingDays();
  try {
    const appts = await Calendar.list(pro, days[0], addDays(days.at(-1), 1));
    state.avail = { proId, appts };
    // Seleciona automaticamente o primeiro dia com horário livre
    if (!state.booking.day) {
      const svc = serviceById(state.booking.serviceId);
      const first = days.find((d) => daySlots(pro, svc, d, appts)?.some((s) => !s.busy));
      if (first) state.booking.day = dayKey(first);
    }
  } catch (err) {
    console.error(err);
    toast('Não foi possível ler a agenda. Tente novamente.', 'err');
    state.avail = { proId, appts: [] };
  } finally {
    state.loadingAvail = false;
  }
  if (state.view === 'book' && state.step === 3) {
    $('#step-body').innerHTML = stepDateTime();
    $('#summary').innerHTML = summaryContent();
    scrollSelectedDayIntoView();
  }
}

function scrollSelectedDayIntoView() {
  const el = $('.day.selected');
  if (el) el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
}

function stepDateTime() {
  const pro = proById(state.booking.proId);
  const svc = serviceById(state.booking.serviceId);
  const loading = !state.avail || state.avail.proId !== pro.id;
  const days = bookingDays();
  const appts = loading ? [] : state.avail.appts;

  const strip = days.map((d) => {
    const slots = loading ? [] : daySlots(pro, svc, d, appts);
    const free = slots ? slots.filter((s) => !s.busy).length : 0;
    const closed = slots === null;
    const key = dayKey(d);
    const status = loading ? '<span class="sk sk-line"></span>' : closed ? 'Fechado' : free ? `${free} livre${free > 1 ? 's' : ''}` : 'Lotado';
    const disabled = !loading && (closed || !free);
    return `<button class="day ${state.booking.day === key ? 'selected' : ''} ${disabled ? 'off' : ''} ${sameDay(d, new Date()) ? 'today' : ''}"
      data-action="pick-day" data-key="${key}" ${disabled || loading ? 'disabled' : ''}>
      <span class="dow">${sameDay(d, new Date()) ? 'Hoje' : weekdayShort(d)}</span>
      <span class="dnum">${d.getDate()}</span>
      <span class="mon">${monthShort(d)}</span>
      <span class="avail ${!loading && free > 0 && free <= 3 ? 'few' : ''}">${status}</span>
    </button>`;
  }).join('');

  let slotsHtml;
  if (loading) {
    slotsHtml = `<div class="slots">${Array.from({ length: 12 }, () => '<span class="sk sk-slot"></span>').join('')}</div>`;
  } else if (!state.booking.day) {
    slotsHtml = `<div class="empty">${icon('calendar')}<p>Sem horários livres nos próximos ${CONFIG.BOOKING_WINDOW_DAYS} dias.</p></div>`;
  } else {
    const day = new Date(`${state.booking.day}T00:00:00`);
    const slots = daySlots(pro, svc, day, appts) || [];
    const groups = [
      ['Manhã', slots.filter((s) => s.t < 12 * 60)],
      ['Tarde', slots.filter((s) => s.t >= 12 * 60 && s.t < 18 * 60)],
      ['Noite', slots.filter((s) => s.t >= 18 * 60)],
    ].filter(([, list]) => list.length);
    slotsHtml = `
      <p class="day-title">${longDate(day)} <span class="muted">· ${duration(svc.duration)} de ${esc(svc.name.toLowerCase())}</span></p>
      ${groups.map(([label, list]) => `
        <div class="slot-group">
          <span class="slot-label">${label}</span>
          <div class="slots">
            ${list.map((s) => `<button class="slot ${state.booking.time === s.time ? 'selected' : ''}" data-action="pick-time" data-time="${s.time}" ${s.busy ? 'disabled' : ''}>${s.time}</button>`).join('')}
          </div>
        </div>`).join('') || `<div class="empty">${icon('clock')}<p>Nenhum horário neste dia.</p></div>`}`;
  }

  return `
    <header class="step-head row">
      <div><h2>Quando fica bom?</h2><p class="muted">${Calendar.mode === 'google' ? 'Disponibilidade em tempo real do Google Agenda.' : 'Disponibilidade da agenda de demonstração.'}</p></div>
      <div class="strip-nav">
        <button class="icon-btn" data-action="days-scroll" data-dir="-1" aria-label="Dias anteriores">${icon('left')}</button>
        <button class="icon-btn" data-action="days-scroll" data-dir="1" aria-label="Próximos dias">${icon('right')}</button>
      </div>
    </header>
    <div class="day-strip" id="day-strip">${strip}</div>
    <div class="slot-area">${slotsHtml}</div>`;
}

function stepDetails() {
  const c = state.booking.client;
  const tattoo = state.mode === 'tattoo';
  return `
    <header class="step-head"><h2>Quase lá!</h2><p class="muted">Só precisamos de alguns dados para confirmar.</p></header>
    <form class="form" id="client-form" novalidate onsubmit="return false">
      <label class="field">
        <span>Nome completo *</span>
        <div class="input">${icon('user')}<input data-field="name" autocomplete="name" placeholder="Como podemos te chamar?" value="${esc(c.name)}" /></div>
      </label>
      <div class="field-row">
        <label class="field">
          <span>WhatsApp *</span>
          <div class="input">${icon('phone')}<input data-field="phone" inputmode="tel" autocomplete="tel" placeholder="(11) 90000-0000" value="${esc(c.phone)}" /></div>
        </label>
        <label class="field">
          <span>E-mail <small class="muted">(recebe o convite do Google Agenda)</small></span>
          <div class="input">${icon('mail')}<input data-field="email" type="email" autocomplete="email" placeholder="voce@email.com" value="${esc(c.email)}" /></div>
        </label>
      </div>
      ${tattoo ? `
      <div class="field-row">
        <label class="field">
          <span>Local do corpo</span>
          <div class="input">${icon('pin')}<select data-field="placement">
            <option value="">Selecione…</option>
            ${BODY_PLACEMENTS.map((p) => `<option ${c.placement === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select></div>
        </label>
        <div class="field">
          <span>Tamanho aproximado</span>
          <div class="seg">
            ${['Até 5 cm', '5–10 cm', '10–20 cm', '20 cm+'].map((s) => `<button type="button" class="${c.size === s ? 'on' : ''}" data-action="pick-size" data-size="${s}">${s}</button>`).join('')}
          </div>
        </div>
      </div>` : ''}
      <label class="field">
        <span>${tattoo ? 'Conte sua ideia' : 'Observações'}</span>
        <div class="input textarea">${icon('note')}<textarea data-field="notes" rows="3" placeholder="${tattoo ? 'Estilo, referências (links do Instagram/Pinterest), se é cobertura…' : 'Ex.: degradê baixo, manter o comprimento em cima…'}">${esc(c.notes)}</textarea></div>
      </label>
      <p class="privacy">${icon('lock')} Seus dados são usados apenas para este agendamento.</p>
    </form>`;
}

function summaryContent() {
  const b = state.booking;
  const pro = b.proId && proById(b.proId);
  const svc = b.serviceId && serviceById(b.serviceId);
  const day = b.day && new Date(`${b.day}T00:00:00`);
  const end = svc && b.time ? fromMin(toMin(b.time) + svc.duration) : null;

  const row = (ico, label, value, step) => `
    <li class="${value ? 'filled' : ''}">
      <span class="s-ico">${icon(ico)}</span>
      <span class="s-txt"><small>${label}</small>${value || '<span class="muted">—</span>'}</span>
      ${value && step < state.step ? `<button class="linklike sm" data-action="step" data-step="${step}">alterar</button>` : ''}
    </li>`;

  return `
    <h3>Resumo</h3>
    <ul class="s-list">
      ${row('user', 'Profissional', pro ? `<span class="s-pro">${avatar(pro, 'xs')} ${esc(pro.name)}</span>` : '', 1)}
      ${row(state.mode === 'barber' ? 'scissors' : 'needle', 'Serviço', svc ? `${esc(svc.name)} <span class="muted">· ${duration(svc.duration)}</span>` : '', 2)}
      ${row('calendar', 'Data', day ? longDate(day) : '', 3)}
      ${row('clock', 'Horário', b.time ? `${b.time} – ${end}` : '', 3)}
    </ul>
    <div class="s-total"><span>Total estimado</span><b>${svc ? money(svc.price) : '—'}</b></div>
    <div class="s-sync ${Calendar.mode}">
      ${googleLogo}
      <span>${Calendar.mode === 'google' ? 'O evento será criado no Google Agenda do profissional, com lembrete automático.' : 'Modo demo: conecte o Google Agenda para sincronizar de verdade.'}</span>
    </div>
    ${state.mode === 'tattoo' ? `<p class="s-note">${icon('info')} Sinal de 30% para reservar sessões de tattoo — combinado após a confirmação.</p>` : ''}`;
}

function refreshFooterState() {
  const btn = $('#next-btn');
  if (btn) btn.disabled = !canAdvance() || state.submitting;
  const nextStep = document.querySelector(`.stepper li:nth-child(${state.step + 1}) button`);
  if (nextStep) nextStep.disabled = !canAdvance();
}

function successView(appt) {
  const pro = proById(appt.proId);
  const svc = serviceById(appt.serviceId);
  const link = appt.link || googleTemplateLink(appt);
  return `
    <section class="success card">
      <div class="burst" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
      <div class="check-anim"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg></div>
      <h1>Horário confirmado!</h1>
      <p class="lead">Te esperamos, ${esc(appt.clientName.split(' ')[0])}. ${appt.source === 'google' ? 'O evento já está no Google Agenda.' : 'Adicione ao seu Google Agenda para não esquecer.'}</p>

      <div class="ticket">
        <div class="ticket-side">
          <span class="t-day">${appt.start.getDate()}</span>
          <span class="t-mon">${monthShort(appt.start)}</span>
          <span class="t-dow">${weekdayShort(appt.start)}</span>
        </div>
        <div class="ticket-main">
          <b>${esc(svc.name)}</b>
          <span>${icon('clock')} ${timeOf(appt.start)} – ${timeOf(appt.end)} · ${duration(svc.duration)}</span>
          <span class="t-pro">${avatar(pro, 'xs')} ${esc(pro.name)}</span>
          <span class="t-price">${money(svc.price)}</span>
        </div>
      </div>

      <div class="success-actions">
        <a class="btn btn--google" href="${esc(link)}" target="_blank" rel="noopener">${googleLogo}<span>${appt.source === 'google' ? 'Abrir no Google Agenda' : 'Adicionar ao Google Agenda'}</span></a>
        <button class="btn btn--ghost" data-action="new-booking">${icon('plus')} Novo agendamento</button>
        <button class="btn btn--ghost" data-action="see-in-dash">${icon('grid')} Ver no painel</button>
      </div>
    </section>`;
}

async function confirmBooking() {
  if (!canAdvance(4) || state.submitting) return;
  state.submitting = true;
  renderBooking();
  const b = state.booking;
  const start = atMinutes(new Date(`${b.day}T00:00:00`), toMin(b.time));
  try {
    const client = { ...b.client, name: b.client.name.trim(), email: b.client.email.trim() };
    const appt = await Calendar.create(b.proId, b.serviceId, start, client);
    state.success = appt;
    state.avail = null;
    toast(Calendar.mode === 'google' ? 'Evento criado no Google Agenda!' : 'Agendamento salvo!');
  } catch (err) {
    console.error(err);
    if (err.code === 'conflict') {
      state.step = 3; state.booking.time = null; state.avail = null;
    }
    toast(err.message || 'Não foi possível concluir o agendamento.', 'err');
  } finally {
    state.submitting = false;
    renderBooking();
  }
}

function resetBooking(keepPro = false) {
  const proId = keepPro ? state.booking.proId : null;
  state.booking = { proId, serviceId: null, day: null, time: null, client: emptyClient() };
  state.step = keepPro && proId ? 2 : 1;
  state.success = null;
}

/* ═════════════════════════ Painel ═════════════════════════ */
const HOUR_H = 56;

async function renderDashboard() {
  const pro = proById(state.dash.proId);
  const ws = state.dash.weekStart;
  const we = addDays(ws, 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));

  view.innerHTML = `
    <section class="dash-head">
      <div>
        <span class="eyebrow">${icon('grid')} Painel do profissional</span>
        <h1>Olá, ${esc(pro.name.split(' ')[0])} <span class="wave">👋</span></h1>
        <p class="muted">${Calendar.mode === 'google' ? 'Agenda sincronizada com o Google Agenda.' : 'Visualizando a agenda de demonstração.'}</p>
      </div>
      <div class="pro-switch" role="tablist">
        ${PROFESSIONALS.map((p) => `
          <button class="pro-chip ${p.id === pro.id ? 'active' : ''}" data-action="dash-pro" data-id="${p.id}" title="${esc(p.name)}">
            ${avatar(p, 'xs')}<span>${esc(p.name.split(' ')[0])}</span>
            <span class="cat-dot ${p.category}"></span>
          </button>`).join('')}
      </div>
    </section>
    <section class="kpis" id="kpis">${Array.from({ length: 4 }, () => '<div class="card kpi"><span class="sk sk-line w60"></span><span class="sk sk-big"></span></div>').join('')}</section>
    <section class="dash-body">
      <div class="card week">
        <div class="week-head">
          <div class="week-nav">
            <button class="icon-btn" data-action="week-prev" aria-label="Semana anterior">${icon('left')}</button>
            <button class="btn btn--ghost sm" data-action="week-today">Hoje</button>
            <button class="icon-btn" data-action="week-next" aria-label="Próxima semana">${icon('right')}</button>
          </div>
          <h2>${shortDate(ws)} – ${shortDate(addDays(ws, 6))} <span class="muted">${monthYear(ws).split(' ').pop()}</span></h2>
          <button class="icon-btn" data-action="refresh" aria-label="Atualizar" title="Atualizar">${icon('sync')}</button>
        </div>
        <div class="week-scroll" id="week-scroll">${weekGrid(pro, days, null)}</div>
      </div>
      <aside class="card upcoming" id="upcoming">
        <h3>Próximos atendimentos</h3>
        ${Array.from({ length: 4 }, () => '<div class="up-sk"><span class="sk sk-circle"></span><span class="sk sk-line"></span></div>').join('')}
      </aside>
    </section>`;

  state.dash.loading = true;
  const now = new Date();
  const from = new Date(Math.min(ws, startOfDay(now)));
  const to = new Date(Math.max(we, addDays(startOfDay(now), 15)));
  let appts = [];
  try {
    appts = await Calendar.list(pro, from, to);
  } catch (err) {
    console.error(err);
    toast('Não foi possível carregar a agenda.', 'err');
  }
  // Ignora respostas atrasadas se o usuário trocou de profissional/semana
  if (state.view !== 'dash' || state.dash.proId !== pro.id || +state.dash.weekStart !== +ws) return;
  state.dash.loading = false;
  state.dash.appts = appts;

  const weekAppts = appts.filter((a) => overlaps(a.start, a.end, ws, we));
  $('#week-scroll').innerHTML = weekGrid(pro, days, weekAppts);
  $('#kpis').innerHTML = kpis(pro, days, weekAppts, appts);
  $('#upcoming').innerHTML = upcoming(appts);

  // Rola até o horário atual (ou abertura)
  const grid = $('#week-scroll');
  const { startH } = gridRange(pro);
  const target = days.some((d) => sameDay(d, now)) ? minutesOfDay(now) / 60 - startH - 1.5 : 0;
  grid.scrollTop = Math.max(0, target * HOUR_H);
}

function gridRange(pro) {
  const hours = Object.values(pro.hours).filter(Boolean);
  const startH = Math.floor(Math.min(...hours.map(([a]) => toMin(a))) / 60);
  const endH = Math.ceil(Math.max(...hours.map(([, b]) => toMin(b))) / 60);
  return { startH, endH };
}

function weekGrid(pro, days, appts) {
  const { startH, endH } = gridRange(pro);
  const total = endH - startH;
  const now = new Date();
  const svcName = (a) => (a.external ? a.title : serviceById(a.serviceId)?.name || a.title);

  const head = days.map((d) => `
    <div class="wg-day-head ${sameDay(d, now) ? 'today' : ''} ${pro.hours[d.getDay()] ? '' : 'closed'}">
      <span>${weekdayShort(d)}</span><b>${d.getDate()}</b>
    </div>`).join('');

  const hoursCol = Array.from({ length: total }, (_, i) => `<span style="top:${i * HOUR_H}px">${String(startH + i).padStart(2, '0')}:00</span>`).join('');

  const cols = days.map((d) => {
    const h = pro.hours[d.getDay()];
    let shade = '';
    if (!h) {
      shade = `<div class="wg-closed" style="top:0;height:100%"><span>Fechado</span></div>`;
    } else {
      const [o, c] = h.map(toMin);
      const top = (o / 60 - startH) * HOUR_H;
      const bottom = (c / 60 - startH) * HOUR_H;
      if (top > 0) shade += `<div class="wg-off" style="top:0;height:${top}px"></div>`;
      if (bottom < total * HOUR_H) shade += `<div class="wg-off" style="top:${bottom}px;height:${total * HOUR_H - bottom}px"></div>`;
      shade += pro.breaks.map(([a, b]) => `<div class="wg-break" style="top:${(toMin(a) / 60 - startH) * HOUR_H}px;height:${((toMin(b) - toMin(a)) / 60) * HOUR_H}px"><span>Intervalo</span></div>`).join('');
    }

    let events = '';
    if (appts) {
      events = appts.filter((a) => sameDay(a.start, d)).map((a) => {
        const s = a.allDay ? startH * 60 : minutesOfDay(a.start);
        const e = a.allDay ? endH * 60 : Math.max(s + 15, sameDay(a.end, d) ? minutesOfDay(a.end) : 24 * 60);
        const top = Math.max(0, (s / 60 - startH) * HOUR_H);
        const height = Math.max(22, ((e - s) / 60) * HOUR_H - 3);
        const compact = height < 44;
        return `<button class="ev ${a.external ? 'ev--ext' : ''} ${a.end < now ? 'ev--past' : ''} ${compact ? 'ev--compact' : ''}"
          style="top:${top}px;height:${height}px" data-action="open-appt" data-id="${esc(a.id)}">
          <span class="ev-time">${a.allDay ? 'Dia todo' : timeOf(a.start)}</span>
          <b>${esc(a.external ? a.title : a.clientName || 'Cliente')}</b>
          ${compact ? '' : `<span class="ev-svc">${esc(svcName(a))}</span>`}
        </button>`;
      }).join('');
    } else if (h) {
      events = `<span class="sk sk-ev" style="top:${HOUR_H * 1.2}px"></span><span class="sk sk-ev" style="top:${HOUR_H * 4}px;height:${HOUR_H * 1.4}px"></span>`;
    }

    const nowLine = sameDay(d, now) && minutesOfDay(now) / 60 >= startH && minutesOfDay(now) / 60 <= endH
      ? `<div class="now-line" style="top:${(minutesOfDay(now) / 60 - startH) * HOUR_H}px"></div>` : '';

    return `<div class="wg-col ${sameDay(d, now) ? 'today' : ''}">${shade}${events}${nowLine}</div>`;
  }).join('');

  return `
    <div class="wg" style="--rows:${total};--hour:${HOUR_H}px">
      <div class="wg-corner"></div>${head}
      <div class="wg-hours">${hoursCol}</div>
      ${cols}
    </div>`;
}

function kpis(pro, days, weekAppts, allAppts) {
  const now = new Date();
  const mine = weekAppts.filter((a) => !a.external);
  const today = allAppts.filter((a) => !a.external && sameDay(a.start, now));
  const todayLeft = today.filter((a) => a.end > now);
  const revenue = mine.reduce((sum, a) => sum + (a.price || 0), 0);

  let openMin = 0;
  for (const d of days) {
    const h = pro.hours[d.getDay()];
    if (!h) continue;
    openMin += toMin(h[1]) - toMin(h[0]) - pro.breaks.reduce((s, [a, b]) => s + toMin(b) - toMin(a), 0);
  }
  const bookedMin = mine.reduce((s, a) => s + (a.end - a.start) / 60000, 0);
  const occ = openMin ? Math.min(100, Math.round((bookedMin / openMin) * 100)) : 0;
  const next = todayLeft[0];

  return `
    <div class="card kpi">
      <span class="kpi-label">${icon('calendar')} Hoje</span>
      <span class="kpi-value">${today.length}</span>
      <span class="kpi-sub">${next ? `próximo às <b>${timeOf(next.start)}</b>` : todayLeft.length ? '' : 'nenhum restante'}</span>
    </div>
    <div class="card kpi">
      <span class="kpi-label">${icon('user')} Na semana</span>
      <span class="kpi-value">${mine.length}</span>
      <span class="kpi-sub">atendimentos agendados</span>
    </div>
    <div class="card kpi">
      <span class="kpi-label">${icon('wallet')} Receita prevista</span>
      <span class="kpi-value">${money(revenue).replace('Grátis', 'R$ 0')}</span>
      <span class="kpi-sub">ticket médio ${mine.length ? money(Math.round(revenue / mine.length)).replace('Grátis', 'R$ 0') : '—'}</span>
    </div>
    <div class="card kpi">
      <span class="kpi-label">${icon('gauge')} Ocupação</span>
      <span class="kpi-value">${occ}<small>%</small></span>
      <span class="meter"><i style="width:${occ}%"></i></span>
    </div>`;
}

function upcoming(appts) {
  const now = new Date();
  const list = appts.filter((a) => !a.external && a.end > now).sort((a, b) => a.start - b.start).slice(0, 7);
  if (!list.length) {
    return `<h3>Próximos atendimentos</h3><div class="empty">${icon('calendar')}<p>Nenhum atendimento futuro.</p></div>`;
  }
  let lastDay = '';
  return `<h3>Próximos atendimentos</h3>
    <ul class="up-list">
      ${list.map((a) => {
        const svc = serviceById(a.serviceId);
        const k = dayKey(a.start);
        const label = sameDay(a.start, now) ? 'Hoje' : sameDay(a.start, addDays(now, 1)) ? 'Amanhã' : longDate(a.start);
        const sep = k !== lastDay ? `<li class="up-day">${label}</li>` : '';
        lastDay = k;
        const live = a.start <= now && a.end > now;
        return `${sep}<li><button class="up-item ${live ? 'live' : ''}" data-action="open-appt" data-id="${esc(a.id)}">
          <span class="up-time"><b>${timeOf(a.start)}</b><small>${duration(Math.round((a.end - a.start) / 60000))}</small></span>
          <span class="up-main"><b>${esc(a.clientName || 'Cliente')}</b><span class="muted">${esc(svc?.name || a.title)}</span></span>
          ${live ? '<span class="live-tag">agora</span>' : `<span class="up-price">${svc ? money(a.price ?? svc.price) : ''}</span>`}
        </button></li>`;
      }).join('')}
    </ul>`;
}

function apptModal(appt) {
  const pro = proById(state.dash.proId);
  const svc = serviceById(appt.serviceId);
  const rows = [
    ['clock', 'Horário', `${weekdayLong(appt.start)}, ${shortDate(appt.start)} · ${timeOf(appt.start)} – ${timeOf(appt.end)}`],
    !appt.external && ['phone', 'WhatsApp', appt.clientPhone ? `<a href="https://wa.me/55${appt.clientPhone.replace(/\D/g, '')}" target="_blank" rel="noopener">${esc(appt.clientPhone)}</a>` : ''],
    !appt.external && ['mail', 'E-mail', esc(appt.clientEmail)],
    !appt.external && ['pin', 'Local do corpo', esc(appt.placement)],
    !appt.external && ['sparkle', 'Tamanho', esc(appt.size)],
    !appt.external && ['wallet', 'Valor', svc ? money(appt.price ?? svc.price) : ''],
    ['note', 'Observações', esc(appt.notes)],
  ].filter((r) => r && r[2]);

  openModal(`
    <div class="modal-head">
      ${appt.external ? `<span class="modal-icon">${icon('lock')}</span>` : avatar({ name: appt.clientName || '?', hue: pro.hue }, 'lg')}
      <div>
        <h2>${esc(appt.external ? appt.title : appt.clientName)}</h2>
        <p class="muted">${appt.external ? 'Evento do Google Agenda (bloqueia horários)' : `${esc(svc?.name || '')} com ${esc(pro.name)}`}</p>
      </div>
    </div>
    <ul class="detail-list">
      ${rows.map(([ic, label, val]) => `<li>${icon(ic)}<span><small>${label}</small>${val}</span></li>`).join('')}
    </ul>
    <div class="modal-actions">
      ${appt.link ? `<a class="btn btn--ghost" href="${esc(appt.link)}" target="_blank" rel="noopener">${icon('external')} Abrir no Google</a>` : ''}
      ${!appt.external && appt.end > new Date() ? `<button class="btn btn--danger" data-action="cancel-appt" data-id="${esc(appt.id)}">${icon('trash')} Cancelar horário</button>` : ''}
    </div>`);
}

async function cancelAppt(id, btn) {
  const appt = state.dash.appts.find((a) => a.id === id);
  if (!appt) return;
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1';
    btn.innerHTML = `${icon('trash')} Toque de novo para confirmar`;
    return;
  }
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Cancelando…';
  try {
    await Calendar.remove(appt);
    closeModal();
    toast('Agendamento cancelado.');
    state.avail = null;
    renderDashboard();
  } catch (err) {
    console.error(err);
    toast('Não foi possível cancelar.', 'err');
    btn.disabled = false;
  }
}

/* ═════════════════════════ Eventos ═════════════════════════ */
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const { action } = el.dataset;
  const b = state.booking;

  switch (action) {
    case 'go': e.preventDefault(); go(el.dataset.view); break;

    case 'mode':
      if (state.mode !== el.dataset.mode) {
        setMode(el.dataset.mode);
        resetBooking();
        renderBooking();
      }
      break;

    case 'pick-pro':
      if (b.proId !== el.dataset.id) { b.proId = el.dataset.id; b.day = null; b.time = null; state.avail = null; }
      state.step = 2; renderBooking(); break;

    case 'pick-svc':
      if (b.serviceId !== el.dataset.id) { b.serviceId = el.dataset.id; b.time = null; }
      state.step = 3; renderBooking(); break;

    case 'pick-day':
      b.day = el.dataset.key; b.time = null;
      $('#step-body').innerHTML = stepDateTime();
      $('#summary').innerHTML = summaryContent();
      refreshFooterState();
      break;

    case 'pick-time':
      b.time = el.dataset.time;
      document.querySelectorAll('.slot.selected').forEach((s) => s.classList.remove('selected'));
      el.classList.add('selected');
      $('#summary').innerHTML = summaryContent();
      refreshFooterState();
      break;

    case 'pick-size':
      b.client.size = b.client.size === el.dataset.size ? '' : el.dataset.size;
      el.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.size === b.client.size));
      break;

    case 'days-scroll': {
      const strip = $('#day-strip');
      strip?.scrollBy({ left: Number(el.dataset.dir) * strip.clientWidth * 0.8, behavior: 'smooth' });
      break;
    }

    case 'step': {
      const n = Number(el.dataset.step);
      if (n <= state.step || canAdvance()) { state.step = n; renderBooking(); }
      break;
    }
    case 'next': if (canAdvance()) { state.step += 1; renderBooking(); } break;
    case 'back': if (state.step > 1) { state.step -= 1; renderBooking(); } break;
    case 'confirm': confirmBooking(); break;
    case 'new-booking': resetBooking(true); renderBooking(); break;
    case 'see-in-dash': {
      const appt = state.success;
      state.dash.proId = appt.proId;
      state.dash.weekStart = startOfWeek(appt.start);
      resetBooking();
      go('dash');
      break;
    }

    case 'dash-pro':
      state.dash.proId = el.dataset.id;
      setMode(proById(el.dataset.id).category);
      renderDashboard(); break;
    case 'week-prev': state.dash.weekStart = addDays(state.dash.weekStart, -7); renderDashboard(); break;
    case 'week-next': state.dash.weekStart = addDays(state.dash.weekStart, 7); renderDashboard(); break;
    case 'week-today': state.dash.weekStart = startOfWeek(new Date()); renderDashboard(); break;
    case 'refresh': renderDashboard(); break;
    case 'open-appt': {
      const appt = state.dash.appts.find((a) => a.id === el.dataset.id);
      if (appt) apptModal(appt);
      break;
    }
    case 'cancel-appt': cancelAppt(el.dataset.id, el); break;

    case 'google-help': googleHelpModal(); break;
    case 'google-connect':
      try {
        el.disabled = true;
        await GoogleCalendar.signIn();
        toast('Google Agenda conectado!');
      } catch (err) {
        console.error(err);
        toast('Conexão com o Google cancelada.', 'info');
        el.disabled = false;
      }
      break;
    case 'google-disconnect': GoogleCalendar.signOut(); toast('Google Agenda desconectado.', 'info'); break;

    case 'close-modal': closeModal(); break;
    case 'reset-demo':
      Calendar.resetDemo();
      state.avail = null;
      toast('Dados de demonstração restaurados.', 'info');
      render();
      break;
    default: break;
  }
});

document.addEventListener('input', (e) => {
  const field = e.target.dataset?.field;
  if (!field) return;
  if (field === 'phone') e.target.value = maskPhone(e.target.value);
  state.booking.client[field] = e.target.value;
  refreshFooterState();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#modal-root').innerHTML) closeModal();
  if (e.key === 'Enter' && state.view === 'book' && state.step === 4 && e.target.tagName === 'INPUT') confirmBooking();
});

window.addEventListener('resize', () => renderHeader());

GoogleCalendar.onChange(() => {
  state.avail = null;
  render();
});

/* ═════════════════════════ Inicialização ═════════════════════════ */
setMode(state.mode);
render();
document.fonts?.ready.then(renderHeader);
GoogleCalendar.init().catch((err) => {
  console.error(err);
  toast('Não foi possível carregar as bibliotecas do Google.', 'err');
});
