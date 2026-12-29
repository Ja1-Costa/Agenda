// Agendamento: qualquer pessoa navega e vê preços; reservar exige login.
// Ao continuar depois de escolher o horário, o servidor trava o horário (hold) por alguns minutos.
// O progresso fica salvo na aba: sobrevive a recarregar a página e ao login com Google.
import { api } from '../../shared/api.js';
import { googleLogo, icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, closeSheet, debounce, openSheet, toast } from '../../shared/ui.js';
import { duration, esc, fromMin, longDate, maskPhone, money, monthShort, sameDay, timeOf, toMin, weekdayShort, zdate, znow } from '../../shared/utils.js';
import { app, proById, serviceById, session, state } from '../state.js';

const STEPS = ['Profissional', 'Serviço', 'Horário', 'Confirmar'];
const BODY = ['Antebraço', 'Braço', 'Ombro', 'Costas', 'Peito', 'Costela', 'Perna', 'Panturrilha', 'Tornozelo', 'Mão', 'Pescoço', 'Outro'];
const SIZES = ['Até 5 cm', '5–10 cm', '10–20 cm', '20 cm+'];
const PENDING_KEY = 'nt.pending';
const DRAFT_KEY = 'nt.draft';

const emptyClient = () => ({ name: '', phone: '', notes: '', placement: '', size: '', consent: false });
const B = {
  step: 1, proId: null, serviceId: null, day: null, start: null, reschedule: null,
  client: emptyClient(), avail: null, loading: false, hold: null, holding: false, submitting: false, success: null,
};
let timer = null;
let view = null;

// A reserva temporária também é guardada: voltar para a aba em até 5 min retoma a confirmação.
const saveDraft = () => session.set(DRAFT_KEY, { mode: state.mode, step: B.hold ? 4 : Math.min(B.step, 3), hold: B.hold, proId: B.proId, serviceId: B.serviceId, day: B.day, start: B.start, reschedule: B.reschedule, client: { ...B.client } });

/* ───────────── Ciclo de vida ───────────── */
export function init() {
  const d = session.get(DRAFT_KEY);
  if (d && (!d.proId || proById(d.proId))) {
    Object.assign(B, { step: d.step || 1, proId: d.proId, serviceId: d.serviceId && serviceById(d.serviceId) ? d.serviceId : null, day: d.day, start: d.start, reschedule: d.reschedule || null });
    B.client = { ...emptyClient(), ...(d.client || {}) };
    if (!B.serviceId && B.step > 2) B.step = 2;
    if (d.hold && d.hold.expiresAt > Date.now() + 5000 && state.me) { B.hold = d.hold; B.step = 4; } else if (B.step > 3) B.step = 3;
    if (d.mode) state.mode = d.mode;
  }
}

export function render(el) {
  view = el;
  document.body.dataset.flow = !B.success && B.step >= 2 ? '1' : '';
  if (B.success) { el.innerHTML = successView(B.success); return; }
  const s = state.catalog.settings;
  const cats = Object.entries(s.categories).filter(([, on]) => on).map(([k]) => k);
  if (!cats.includes(state.mode)) setMode(cats[0]);

  el.innerHTML = `
    <section class="page-head compact">
      <h1>${B.reschedule ? 'Remarcar horário' : 'Agendar'}</h1>
      ${cats.length > 1 && !B.reschedule ? `<div class="seg seg--cats" role="radiogroup" aria-label="Tipo de serviço">
        ${[['barber', 'Barbearia', 'scissors'], ['tattoo', 'Tatuagem', 'needle']].filter(([id]) => cats.includes(id)).map(([id, label, ico]) => `
          <button type="button" role="radio" aria-checked="${state.mode === id}" class="${state.mode === id ? 'on' : ''}" data-action="mode" data-mode="${id}">${icon(ico)} ${label}</button>`).join('')}
      </div>` : ''}
    </section>
    ${B.reschedule ? `<p class="notice">${icon('move')} Escolha o novo horário. O atual fica reservado até você confirmar a troca.</p>` : ''}
    <section class="book-layout">
      <div class="card wizard">
        <ol class="stepper" aria-label="Etapas">${stepper()}</ol>
        <div class="step-body fade" id="step-body">${stepContent()}</div>
        <div class="wizard-foot book-bar" id="wizard-foot">${footer()}</div>
      </div>
      <aside class="card summary" id="summary">${summary()}</aside>
    </section>`;

  if (B.step === 3 && !B.avail && !B.loading) loadAvailability();
  if (B.step === 4) tickTimer();
}

/** Link rastreável do CRM: pré-seleciona profissional, serviço e horário (se vierem no link). */
export async function applyRef(ref) {
  try {
    const r = await api(`/api/ref?r=${encodeURIComponent(ref)}`);
    if (!r.valid) return false;
    state.ref = ref;
    session.set('nt.ref', ref);
    if (r.proId && proById(r.proId) && r.serviceId && serviceById(r.serviceId)) {
      setMode(proById(r.proId).category);
      Object.assign(B, { proId: r.proId, serviceId: r.serviceId, step: 3, avail: null, start: r.start || null, day: null, success: null, reschedule: null });
      if (r.start) B.day = dayKeyOf(r.start);
      saveDraft();
      return true;
    }
    return false;
  } catch { return false; }
}

const dayKeyOf = (ms) => { const z = zdate(ms); return `${z.getFullYear()}-${String(z.getMonth() + 1).padStart(2, '0')}-${String(z.getDate()).padStart(2, '0')}`; };

/** Reagendar a partir de "Meus horários". */
export function startReschedule(b) {
  setMode(proById(b.proId)?.category || state.mode);
  Object.assign(B, { reschedule: { id: b.id, start: b.start }, proId: b.proId, serviceId: b.serviceId, step: 3, avail: null, start: null, day: dayKeyOf(b.start), success: null, hold: null });
  saveDraft();
  app.go('agendar');
}

/** Chamado após login: retoma a escolha feita antes de entrar. */
export async function resumePending() {
  const p = session.get(PENDING_KEY);
  session.del(PENDING_KEY);
  if (!p || !state.me || !proById(p.proId) || !serviceById(p.serviceId)) return false;
  setMode(proById(p.proId).category);
  Object.assign(B, { proId: p.proId, serviceId: p.serviceId, day: p.day, start: p.start, step: 3, avail: null, reschedule: p.reschedule || null });
  B.client.name ||= state.me.name;
  B.client.phone ||= state.me.phone || '';
  await loadAvailability();
  if (['free', 'mine'].includes(slotStatus(B.start))) await takeSlot();
  else { toast('O horário que você escolheu foi ocupado enquanto você entrava. Escolha outro.', 'info'); B.start = null; rerender(); }
  return true;
}

export const onSlotsChanged = debounce(async (proId) => {
  if (proId !== B.proId || B.step < 3 || B.success) return;
  const before = B.start && slotStatus(B.start);
  await loadAvailability({ silent: true });
  const after = B.start && slotStatus(B.start);
  if (B.step === 3 && before === 'free' && after && after !== 'free') {
    toast('Outra pessoa acabou de reservar o horário que você tinha escolhido.', 'info');
    B.start = null;
    refreshParts();
  }
}, 250);

export function onLogout() {
  if (B.hold) { B.hold = null; stopTimer(); }
  if (B.step === 4) B.step = 3;
  B.avail = null;
  B.reschedule = null;
}

function setMode(mode) {
  state.mode = mode;
  app.applyTheme();
}

function rerender() { if (state.route === 'agendar' && view) render(view); }

function refreshParts() {
  if (state.route !== 'agendar' || !$('#step-body')) return;
  $('#step-body').innerHTML = stepContent();
  $('#summary').innerHTML = summary();
  $('#wizard-foot').innerHTML = footer();
  $('.stepper').innerHTML = stepper();
}

/* ───────────── Regras do fluxo ───────────── */
function canAdvance(step = B.step) {
  if (step === 1) return Boolean(B.proId);
  if (step === 2) return Boolean(B.serviceId);
  if (step === 3) return Boolean(B.start) && ['free', 'mine'].includes(slotStatus(B.start));
  if (step === 4) return Boolean(B.hold) && B.client.name.trim().length >= 2 && B.client.phone.replace(/\D/g, '').length >= 10;
  return false;
}

function slotStatus(start) {
  for (const d of B.avail?.days || []) for (const s of d.slots) if (s.start === start) return s.status;
  return null;
}

async function loadAvailability({ silent = false } = {}) {
  if (!B.proId || !B.serviceId) return;
  B.loading = true;
  if (!silent) refreshParts();
  try {
    B.avail = await api(`/api/availability?pro=${encodeURIComponent(B.proId)}&service=${encodeURIComponent(B.serviceId)}`);
    const has = (d) => d.slots.some((s) => s.status === 'free' || s.status === 'mine');
    if (!B.day || !B.avail.days.find((d) => d.date === B.day && !d.closed && has(d))) B.day = B.avail.days.find(has)?.date || B.day;
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    B.loading = false;
  }
  refreshParts();
  $('.day.selected')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
}

async function takeSlot() {
  if (!state.me) {
    session.set(PENDING_KEY, { proId: B.proId, serviceId: B.serviceId, day: B.day, start: B.start, reschedule: B.reschedule });
    app.openLogin({ reason: 'booking' });
    return;
  }
  B.holding = true;
  refreshParts();
  try {
    B.hold = await api('/api/holds', { method: 'POST', body: { proId: B.proId, serviceId: B.serviceId, start: B.start, rescheduleOf: B.reschedule?.id || null, ref: state.ref } });
    B.step = 4;
    saveDraft();
    B.client.name ||= state.me.name;
    B.client.phone ||= state.me.phone || '';
    B.client.consent = B.client.consent || state.me.consent === 'granted';
    rerender();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    if (err.status === 401) { session.set(PENDING_KEY, { proId: B.proId, serviceId: B.serviceId, day: B.day, start: B.start, reschedule: B.reschedule }); app.openLogin({ reason: 'booking' }); return; }
    toast(err.message, 'err');
    if (err.status === 409) { B.start = null; await loadAvailability({ silent: true }); }
  } finally {
    B.holding = false;
    refreshParts();
  }
}

async function dropHold() {
  stopTimer();
  const h = B.hold;
  B.hold = null;
  saveDraft();
  if (h) await api(`/api/holds/${h.holdId}`, { method: 'DELETE' }).catch(() => {});
}

function stopTimer() { clearInterval(timer); timer = null; }

function tickTimer() {
  stopTimer();
  const update = () => {
    if (!B.hold) return stopTimer();
    const left = Math.max(0, B.hold.expiresAt - Date.now());
    const el = $('#hold-timer');
    if (el) {
      el.textContent = timeLeft();
      el.closest('.hold-banner')?.classList.toggle('urgent', left < 60_000);
      const bar = $('#hold-bar');
      if (bar) bar.style.width = `${(left / (B.hold.holdMinutes * 60000)) * 100}%`;
    }
    if (left <= 0) {
      stopTimer();
      B.hold = null;
      B.step = 3;
      toast('O tempo para confirmar acabou e o horário foi liberado. Escolha de novo.', 'info');
      loadAvailability();
      rerender();
    }
  };
  update();
  timer = setInterval(update, 1000);
}

async function confirm(btn) {
  if (!canAdvance(4) || B.submitting) return;
  B.submitting = true;
  await busy(btn, async () => {
    try {
      const booking = await api('/api/bookings', { method: 'POST', body: { holdId: B.hold.holdId, ...B.client } });
      stopTimer();
      B.hold = null;
      B.success = { ...booking, rescheduled: Boolean(B.reschedule) };
      B.avail = null;
      B.reschedule = null;
      state.me.phone ||= B.client.phone;
      if (B.client.consent) state.me.consent = 'granted';
      session.del(DRAFT_KEY);
      if (state.ref) { state.ref = null; session.del('nt.ref'); }
      rerender();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      toast(err.message, 'err');
      if (err.code === 'hold_expired') { stopTimer(); B.hold = null; B.step = 3; B.start = null; loadAvailability(); rerender(); }
    }
  });
  B.submitting = false;
  if (!B.success) refreshParts();
}

function reset(keepPro) {
  const proId = keepPro ? B.proId : null;
  Object.assign(B, { step: proId ? 2 : 1, proId, serviceId: null, day: null, start: null, avail: null, success: null, hold: null, reschedule: null });
  B.client = { ...emptyClient(), phone: B.client.phone, name: B.client.name };
  saveDraft();
}

/* ───────────── Conteúdo ───────────── */
function stepper() {
  return STEPS.map((label, i) => {
    const n = i + 1;
    const done = n < B.step;
    const locked = B.reschedule && n < 3;
    const reachable = !locked && (n < B.step || n === B.step || (n === B.step + 1 && canAdvance() && n !== 4));
    return `<li class="${n === B.step ? 'current' : ''} ${done ? 'done' : ''}">
      <button data-action="step" data-step="${n}" ${reachable ? '' : 'disabled'} aria-current="${n === B.step ? 'step' : 'false'}">
        <span class="num">${done ? icon('check') : n}</span><span class="lbl">${label}</span>
      </button></li>`;
  }).join('');
}

function barSummary() {
  const svc = B.serviceId && serviceById(B.serviceId);
  const pro = B.proId && proById(B.proId);
  if (!pro) return '<span class="bar-sum muted">Escolha um profissional</span>';
  const when = B.start ? `${weekdayShort(zdate(B.start))} ${zdate(B.start).getDate()} · ${timeOf(zdate(B.start))}` : '';
  return `<span class="bar-sum">
    <b>${svc ? esc(svc.name) : esc(pro.name.split(' ')[0])}</b>
    <small>${[svc && money(svc.price), svc && duration(svc.duration), svc && esc(pro.name.split(' ')[0]), when].filter(Boolean).join(' · ')}</small>
  </span>`;
}

function footer() {
  const back = B.step > 1 && !(B.reschedule && B.step === 3)
    ? `<button class="btn btn--ghost btn--icon-sm" data-action="back" aria-label="Voltar">${icon('left')}<span class="hide-sm">Voltar</span></button>`
    : '<span class="bar-spacer"></span>';
  let main;
  if (B.step < 3) main = `<button class="btn btn--primary" data-action="next" ${canAdvance() ? '' : 'disabled'}>Continuar ${icon('arrow')}</button>`;
  else if (B.step === 3) {
    const label = B.holding ? '<span class="spinner"></span> Reservando…' : state.me ? `${icon('lock')} Reservar` : `${icon('login')} <span class="hide-xs">Entrar e&nbsp;</span>reservar`;
    main = `<button class="btn btn--primary" data-action="take" ${canAdvance() && !B.holding ? '' : 'disabled'}>${label}</button>`;
  } else {
    main = `<button class="btn btn--primary btn--lg" data-action="confirm" ${canAdvance() && !B.submitting ? '' : 'disabled'}>${icon('check')} ${B.reschedule ? 'Confirmar<span class="hide-xs">&nbsp;troca</span>' : 'Confirmar'}</button>`;
  }
  return `${back}${barSummary()}${main}`;
}

function stepContent() {
  if (B.step === 1) return stepPros();
  if (B.step === 2) return stepServices();
  if (B.step === 3) return stepDateTime();
  return stepDetails();
}

function stepPros() {
  const pros = state.catalog.professionals.filter((p) => p.category === state.mode);
  return `
    <header class="step-head"><h2>Com quem vai ser?</h2></header>
    <div class="pro-grid">
      ${pros.map((p) => `
        <button class="pro-card ${B.proId === p.id ? 'selected' : ''}" data-action="pick-pro" data-id="${esc(p.id)}" aria-pressed="${B.proId === p.id}">
          ${avatar(p, 'lg')}
          <span class="pro-info">
            <b>${esc(p.name)}</b>
            <span class="muted">${esc(p.title)}</span>
            <span class="rating">${icon('star')} ${p.rating.toFixed(1)} <span class="muted">(${p.reviews})</span></span>
          </span>
          <span class="chips">${p.specialties.map((s) => `<span class="chip">${esc(s)}</span>`).join('')}</span>
          <span class="select-dot">${icon('check')}</span>
        </button>`).join('') || '<div class="empty"><p>Nenhum profissional ativo nesta categoria.</p></div>'}
    </div>`;
}

function stepServices() {
  const svcs = state.catalog.services.filter((s) => s.category === state.mode);
  return `
    <header class="step-head"><h2>Qual serviço?</h2><p class="muted">Valores de referência; projetos de tatuagem podem variar.</p></header>
    <div class="svc-list">
      ${svcs.map((s) => `
        <button class="svc ${B.serviceId === s.id ? 'selected' : ''}" data-action="pick-svc" data-id="${esc(s.id)}" aria-pressed="${B.serviceId === s.id}">
          <span class="svc-radio"></span>
          <span class="svc-main">
            <b>${esc(s.name)} ${s.badge ? `<span class="badge">${esc(s.badge)}</span>` : ''}</b>
            <span class="muted">${esc(s.description)}</span>
          </span>
          <span class="svc-meta"><span class="price">${money(s.price)}</span><span class="muted">${icon('clock')} ${duration(s.duration)}</span></span>
        </button>`).join('')}
    </div>`;
}

function stepDateTime() {
  const svc = serviceById(B.serviceId);
  const days = B.avail?.days || [];
  const loading = !B.avail;
  const strip = loading
    ? Array.from({ length: 8 }, () => '<span class="day sk-day"><span class="sk sk-line"></span></span>').join('')
    : days.map((d) => {
      const date = new Date(`${d.date}T00:00:00`);
      const free = d.slots.filter((s) => s.status === 'free' || s.status === 'mine').length;
      const off = d.closed || !free;
      return `<button class="day ${B.day === d.date ? 'selected' : ''} ${off ? 'off' : ''} ${sameDay(date, znow()) ? 'today' : ''}"
        data-action="pick-day" data-key="${d.date}" ${d.closed ? 'disabled' : ''} aria-pressed="${B.day === d.date}">
        <span class="dow">${sameDay(date, znow()) ? 'Hoje' : weekdayShort(date)}</span>
        <span class="dnum">${date.getDate()}</span>
        <span class="mon">${monthShort(date)}</span>
        <span class="avail ${free > 0 && free <= 3 ? 'few' : ''}">${d.closed ? 'Fechado' : free ? `${free} livre${free > 1 ? 's' : ''}` : 'Lotado'}</span>
      </button>`;
    }).join('');

  let slots;
  if (loading) slots = `<div class="slots">${Array.from({ length: 12 }, () => '<span class="sk sk-slot"></span>').join('')}</div>`;
  else if (!B.day) slots = `<div class="empty">${icon('calendar')}<p>Sem horários livres nos próximos dias.</p>${waitlistButton()}</div>`;
  else {
    const day = days.find((d) => d.date === B.day);
    const list = day?.slots || [];
    const free = list.filter((s) => s.status === 'free' || s.status === 'mine').length;
    const groups = [['Manhã', (t) => t < 720], ['Tarde', (t) => t >= 720 && t < 1080], ['Noite', (t) => t >= 1080]]
      .map(([label, f]) => [label, list.filter((s) => f(toMin(s.time)))]).filter(([, l]) => l.length);
    slots = `
      <p class="day-title">${longDate(new Date(`${B.day}T00:00:00`))} <span class="muted">· ${duration(svc.duration)}</span></p>
      ${groups.map(([label, l]) => `
        <div class="slot-group">
          <span class="slot-label">${label}</span>
          <div class="slots">
            ${l.map((s) => {
              const ok = s.status === 'free' || s.status === 'mine';
              const title = s.status === 'held' ? 'Alguém está finalizando uma reserva neste horário' : s.status === 'busy' ? 'Ocupado' : '';
              return `<button class="slot ${B.start === s.start ? 'selected' : ''} ${s.status}" data-action="pick-time" data-start="${s.start}" ${ok ? '' : 'disabled'} ${title ? `title="${title}" aria-label="${s.time} — ${title}"` : `aria-label="${s.time} livre"`} aria-pressed="${B.start === s.start}">
                ${s.time}${s.status === 'held' ? '<i class="held-dot"></i>' : ''}</button>`;
            }).join('')}
          </div>
        </div>`).join('') || `<div class="empty">${icon('clock')}<p>Nenhum horário neste dia.</p></div>`}
      ${free === 0 ? `<div class="empty small">${icon('bell')}<p>Dia lotado.</p>${waitlistButton()}</div>` : ''}
      <p class="legend"><span><i class="lgd free"></i>Livre</span><span><i class="lgd held"></i>Sendo reservado</span><span><i class="lgd busy"></i>Ocupado</span></p>`;
  }

  return `
    <header class="step-head row">
      <div><h2>Quando fica bom?</h2><p class="muted">${icon('sync')} Atualiza sozinho quando alguém reserva.</p></div>
      <div class="strip-nav hide-sm">
        <button class="icon-btn" data-action="days-scroll" data-dir="-1" aria-label="Dias anteriores">${icon('left')}</button>
        <button class="icon-btn" data-action="days-scroll" data-dir="1" aria-label="Próximos dias">${icon('right')}</button>
      </div>
    </header>
    <div class="day-strip no-swipe" id="day-strip" role="list">${strip}</div>
    <div class="slot-area">${slots}</div>
    ${state.me ? '' : `<p class="login-hint">${icon('lock')} Pode olhar à vontade. Para reservar, entre com o Google: o horário vai direto para a sua agenda.</p>`}`;
}

const waitlistButton = () => `<button class="btn btn--ghost sm" data-action="waitlist">${icon('bell')} Avise-me se abrir horário</button>`;

const timeLeft = () => {
  const left = Math.max(0, (B.hold?.expiresAt || 0) - Date.now());
  return `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
};

function stepDetails() {
  const c = B.client;
  const tattoo = state.mode === 'tattoo';
  return `
    <div class="hold-banner" role="status">
      <span class="hb-ico">${icon('timer')}</span>
      <span class="hb-txt"><b>Horário reservado para você</b><small>Ninguém mais pega enquanto você confirma.</small></span>
      <span class="hb-time" id="hold-timer" aria-label="Tempo restante">${timeLeft()}</span>
      <span class="hb-bar"><i id="hold-bar"></i></span>
    </div>
    <form class="form" id="client-form" novalidate>
      <div class="field-row">
        <label class="field">
          <span>Nome</span>
          <div class="input">${icon('user')}<input id="f-name" data-field="name" autocomplete="name" enterkeyhint="next" value="${esc(c.name)}" required /></div>
        </label>
        <label class="field">
          <span>WhatsApp</span>
          <div class="input">${icon('phone')}<input id="f-phone" data-field="phone" type="tel" inputmode="tel" autocomplete="tel-national" enterkeyhint="done" placeholder="(11) 90000-0000" value="${esc(c.phone)}" required /></div>
        </label>
      </div>
      ${B.reschedule ? '' : `
      ${tattoo ? `
      <div class="field-row">
        <label class="field">
          <span>Local do corpo <small class="muted">(opcional)</small></span>
          <div class="input">${icon('pin')}<select id="f-placement" data-field="placement">
            <option value="">Selecione…</option>
            ${BODY.map((p) => `<option ${c.placement === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select></div>
        </label>
        <div class="field">
          <span>Tamanho aproximado</span>
          <div class="seg">${SIZES.map((s) => `<button type="button" class="${c.size === s ? 'on' : ''}" data-action="pick-size" data-size="${s}">${s}</button>`).join('')}</div>
        </div>
      </div>` : ''}
      <details class="field-more" ${c.notes ? 'open' : ''}>
        <summary>${tattoo ? 'Conte sua ideia' : 'Alguma observação?'} <small class="muted">(opcional)</small></summary>
        <div class="input textarea">${icon('note')}<textarea id="f-notes" data-field="notes" rows="3" placeholder="${tattoo ? 'Estilo, referências, se é cobertura…' : 'Ex.: degradê baixo, manter o comprimento em cima…'}">${esc(c.notes)}</textarea></div>
      </details>
      <label class="check-row">
        <input type="checkbox" id="f-consent" data-field="consent" ${c.consent ? 'checked' : ''} />
        <span>Quero receber lembretes e avisos de horários livres pelo WhatsApp. <small class="muted">Você pode mudar isso no seu perfil.</small></span>
      </label>`}
      <div class="account-line">${avatar(state.me, 'xs')} <span>${esc(state.me.email.endsWith('.demo') ? state.me.name : state.me.email)}${state.me.calendarLinked ? ` · ${googleLogo} vai para o seu Google Agenda` : ''}</span></div>
    </form>`;
}

function summary() {
  const pro = B.proId && proById(B.proId);
  const svc = B.serviceId && serviceById(B.serviceId);
  const start = B.start && zdate(B.start);
  const row = (ico, label, value, step) => `
    <li class="${value ? 'filled' : ''}">
      <span class="s-ico">${icon(ico)}</span>
      <span class="s-txt"><small>${label}</small>${value || '<span class="muted">—</span>'}</span>
      ${value && step < B.step && !B.submitting && !(B.reschedule && step < 3) ? `<button class="linklike sm" data-action="step" data-step="${step}">alterar</button>` : ''}
    </li>`;
  const s = state.catalog.settings;
  return `
    <h3>Resumo</h3>
    <ul class="s-list">
      ${row('user', 'Profissional', pro ? `<span class="s-pro">${avatar(pro, 'xs')} ${esc(pro.name)}</span>` : '', 1)}
      ${row(state.mode === 'barber' ? 'scissors' : 'needle', 'Serviço', svc ? `${esc(svc.name)} <span class="muted">· ${duration(svc.duration)}</span>` : '', 2)}
      ${row('calendar', 'Data', start ? longDate(start) : '', 3)}
      ${row('clock', 'Horário', start ? `${timeOf(start)} – ${fromMin(toMin(timeOf(start)) + svc.duration)}` : '', 3)}
    </ul>
    <div class="s-total"><span>Total estimado</span><b>${svc ? money(svc.price) : '—'}</b></div>
    <div class="s-sync ${state.me?.calendarLinked ? 'google' : ''}">
      ${googleLogo}
      <span>${state.me
        ? state.me.calendarLinked ? 'Conta Google vinculada: o horário entra no seu Google Agenda.' : 'Você recebe a confirmação em "Meus horários".'
        : 'Navegando como visitante. Para reservar, entre com o Google.'}</span>
    </div>
    ${state.mode === 'tattoo' && s.tattooDepositNote ? `<p class="s-note">${icon('info')} Sinal de 30% para sessões de tattoo, combinado após a confirmação.</p>` : ''}`;
}

function successView(b) {
  const pro = proById(b.proId);
  const svc = serviceById(b.serviceId);
  const start = zdate(b.start), end = zdate(b.end);
  return `
    <section class="success card">
      <div class="burst" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
      <div class="check-anim" aria-hidden="true"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg></div>
      <h1>${b.rescheduled ? 'Horário remarcado!' : 'Horário confirmado!'}</h1>
      <p class="lead">Te esperamos, ${esc((b.clientName || state.me.name).split(' ')[0])}. ${b.synced?.client ? 'O evento já está no seu Google Agenda.' : 'Você encontra este horário em "Meus horários".'}</p>
      <div class="ticket">
        <div class="ticket-side"><span class="t-day">${start.getDate()}</span><span class="t-mon">${monthShort(start)}</span><span class="t-dow">${weekdayShort(start)}</span></div>
        <div class="ticket-main">
          <b>${esc(svc?.name || b.serviceName)}</b>
          <span>${icon('clock')} ${timeOf(start)} – ${timeOf(end)}</span>
          <span class="t-pro">${avatar(pro, 'xs')} ${esc(pro?.name || '')}</span>
          <span class="t-price">${money(b.price)}</span>
        </div>
      </div>
      <div class="success-actions">
        <a class="btn btn--primary" href="#meus">${icon('calendar')} Meus horários</a>
        <button class="btn btn--ghost" data-action="new-booking">${icon('plus')} Novo agendamento</button>
      </div>
    </section>`;
}

function waitlistSheet() {
  const svc = serviceById(B.serviceId), pro = proById(B.proId);
  const day = B.day || new Date().toISOString().slice(0, 10);
  const body = openSheet(`
    <div class="modal-head"><span class="modal-icon">${icon('bell')}</span><div><h2>Lista de espera</h2>
      <p class="muted">${esc(svc.name)} com ${esc(pro.name)}. Se um horário abrir, o estabelecimento te avisa pelo WhatsApp.</p></div></div>
    <form class="form" id="wl-form">
      <div class="field-row">
        <label class="field"><span>A partir de</span><div class="input"><input type="date" id="wl-from" value="${day}" required /></div></label>
        <label class="field"><span>Até</span><div class="input"><input type="date" id="wl-to" value="${day}" required /></div></label>
      </div>
      <div class="field"><span>Período</span><div class="seg" id="wl-period">
        <button type="button" class="on" data-p="any">Qualquer</button><button type="button" data-p="am">Manhã</button><button type="button" data-p="pm">Tarde</button><button type="button" data-p="night">Noite</button>
      </div></div>
      <label class="field"><span>WhatsApp</span><div class="input">${icon('phone')}<input id="wl-phone" type="tel" inputmode="tel" value="${esc(B.client.phone || state.me?.phone || '')}" placeholder="(11) 90000-0000" /></div></label>
      <div class="modal-actions sticky-foot"><button class="btn btn--primary btn--block" type="submit">${icon('check')} Entrar na lista</button></div>
    </form>`, { label: 'Lista de espera' });
  let period = 'any';
  body.querySelector('#wl-period').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    period = b.dataset.p; $$('#wl-period button').forEach((x) => x.classList.toggle('on', x === b));
  });
  body.querySelector('#wl-phone').addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
  body.querySelector('#wl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ranges = { any: ['00:00', '23:59'], am: ['00:00', '12:00'], pm: ['12:00', '18:00'], night: ['18:00', '23:59'] };
    await busy(e.target.querySelector('[type=submit]'), async () => {
      try {
        await api('/api/waitlist', { method: 'POST', body: { serviceId: B.serviceId, proId: B.proId, dateFrom: $('#wl-from').value, dateTo: $('#wl-to').value, timeFrom: ranges[period][0], timeTo: ranges[period][1], phone: $('#wl-phone').value } });
        closeSheet();
        toast('Pronto! Você está na lista de espera.');
      } catch (err) { toast(err.message, 'err'); }
    });
  });
}

/* ───────────── Ações ───────────── */
export const actions = {
  async mode(el) {
    if (state.mode === el.dataset.mode) return;
    await dropHold();
    setMode(el.dataset.mode);
    reset(false);
    rerender();
  },
  'pick-pro'(el) {
    if (B.proId !== el.dataset.id) Object.assign(B, { proId: el.dataset.id, serviceId: null, day: null, start: null, avail: null });
    B.step = 2; saveDraft(); rerender(); scrollTopOfWizard();
  },
  'pick-svc'(el) {
    if (B.serviceId !== el.dataset.id) Object.assign(B, { serviceId: el.dataset.id, start: null, avail: null });
    B.step = 3; saveDraft(); rerender(); scrollTopOfWizard();
  },
  'pick-day'(el) { B.day = el.dataset.key; B.start = null; saveDraft(); refreshParts(); },
  'pick-time'(el) {
    B.start = Number(el.dataset.start);
    saveDraft();
    $$('.slot.selected').forEach((s) => { s.classList.remove('selected'); s.setAttribute('aria-pressed', 'false'); });
    el.classList.add('selected');
    el.setAttribute('aria-pressed', 'true');
    $('#summary').innerHTML = summary();
    $('#wizard-foot').innerHTML = footer();
  },
  'pick-size'(el) {
    B.client.size = B.client.size === el.dataset.size ? '' : el.dataset.size;
    $$('button', el.parentElement).forEach((x) => x.classList.toggle('on', x.dataset.size === B.client.size));
  },
  'days-scroll'(el) {
    const strip = $('#day-strip');
    strip?.scrollBy({ left: Number(el.dataset.dir) * strip.clientWidth * 0.8, behavior: 'smooth' });
  },
  async step(el) {
    const n = Number(el.dataset.step);
    if (n === 4) return;
    if (B.step === 4 && n < 4) await dropHold();
    if (n <= B.step || canAdvance()) { B.step = n; saveDraft(); rerender(); }
  },
  next() { if (canAdvance()) { B.step += 1; saveDraft(); rerender(); scrollTopOfWizard(); } },
  async back() {
    if (B.step === 4) { await dropHold(); loadAvailability({ silent: true }); }
    if (B.step > 1) { B.step -= 1; saveDraft(); rerender(); }
  },
  take() { if (canAdvance(3)) takeSlot(); },
  confirm: (el) => confirm(el),
  'new-booking'() { reset(true); rerender(); },
  waitlist() {
    if (!state.me) { app.openLogin({ reason: 'waitlist' }); return; }
    waitlistSheet();
  },
  'cancel-reschedule'() { B.reschedule = null; reset(false); app.go('meus'); },
};

function scrollTopOfWizard() {
  const w = $('.wizard');
  if (w && w.getBoundingClientRect().top < 0) w.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function onInput(e) {
  const field = e.target.dataset?.field;
  if (!field) return;
  if (field === 'phone') e.target.value = maskPhone(e.target.value);
  B.client[field] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  saveDraft();
  const btn = $('[data-action="confirm"]');
  if (btn) btn.disabled = !canAdvance(4) || B.submitting;
}

export function onSubmit(e) {
  if (e.target.id === 'client-form') { e.preventDefault(); confirm($('[data-action="confirm"]')); }
}
