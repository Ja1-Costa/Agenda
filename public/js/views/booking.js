// Agendamento: qualquer pessoa navega e vê preços; reservar exige login.
// Ao continuar depois de escolher o horário, o servidor trava o horário (hold) por alguns minutos.
import { api } from '../api.js';
import { googleLogo, icon } from '../icons.js';
import { $, $$, app, avatar, debounce, proById, serviceById, state, toast } from '../ui.js';
import { duration, esc, fromMin, longDate, maskPhone, money, monthShort, sameDay, timeOf, toMin, weekdayShort, zdate, znow } from '../utils.js';

const STEPS = ['Profissional', 'Serviço', 'Data & hora', 'Confirmar'];
const BODY = ['Antebraço', 'Braço', 'Ombro', 'Costas', 'Peito', 'Costela', 'Perna', 'Panturrilha', 'Tornozelo', 'Mão', 'Pescoço', 'Outro'];
const SIZES = ['Até 5 cm', '5–10 cm', '10–20 cm', '20 cm+'];
const PENDING_KEY = 'nt.pending';

const emptyClient = () => ({ name: '', phone: '', notes: '', placement: '', size: '' });
const B = {
  step: 1, proId: null, serviceId: null, day: null, start: null,
  client: emptyClient(), avail: null, loading: false, hold: null, holding: false, submitting: false, success: null,
};
let timer = null;
let view = null;

/* ───────────── Ciclo de vida ───────────── */
export function render(el) {
  view = el;
  if (B.success) { el.innerHTML = successView(B.success); return; }
  const s = state.catalog.settings;
  const cats = Object.entries(s.categories).filter(([, on]) => on).map(([k]) => k);
  if (!cats.includes(state.mode)) setMode(cats[0]);
  const title = esc(s.heroTitle).replace(esc(s.heroHighlight), `<em>${esc(s.heroHighlight)}</em>`);

  el.innerHTML = `
    <section class="hero">
      <div class="hero-copy">
        <span class="eyebrow">${icon('sparkle')} Agenda online · ${state.me ? `olá, ${esc(state.me.name.split(' ')[0])}` : 'veja preços sem cadastro'}</span>
        <h1>${title}</h1>
        <p class="lead">${esc(s.heroSubtitle)}</p>
      </div>
      ${cats.length > 1 ? `<div class="mode-switch" role="radiogroup" aria-label="Tipo de serviço">
        ${[['barber', 'Barbearia', 'Corte, barba e acabamento na régua.', 'scissors'], ['tattoo', 'Tatuagem', 'Do flash ao fechamento, com hora marcada.', 'needle']]
          .filter(([id]) => cats.includes(id)).map(([id, label, tag, ico]) => `
          <button class="mode-card ${state.mode === id ? 'active' : ''}" role="radio" aria-checked="${state.mode === id}" data-action="mode" data-mode="${id}">
            <span class="mode-ico">${icon(ico)}</span>
            <span class="mode-txt"><b>${label}</b><small>${tag}</small></span>
            <span class="mode-check">${icon('check')}</span>
          </button>`).join('')}
      </div>` : ''}
    </section>

    <section class="book-layout">
      <div class="card wizard">
        <ol class="stepper">${stepper()}</ol>
        <div class="step-body fade" id="step-body">${stepContent()}</div>
        <div class="wizard-foot" id="wizard-foot">${footer()}</div>
      </div>
      <aside class="card summary" id="summary">${summary()}</aside>
    </section>

    ${priceTable(cats)}`;

  if (B.step === 3 && !B.avail && !B.loading) loadAvailability();
  if (B.step === 4) tickTimer();
}

/** Chamado após login: retoma a escolha feita antes de entrar. */
export async function resumePending() {
  let p;
  try { p = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); sessionStorage.removeItem(PENDING_KEY); } catch { p = null; }
  if (!p || !state.me) return false;
  if (!proById(p.proId) || !serviceById(p.serviceId)) return false;
  setMode(proById(p.proId).category);
  Object.assign(B, { proId: p.proId, serviceId: p.serviceId, day: p.day, start: p.start, step: 3, avail: null });
  B.client.name = state.me.name;
  B.client.phone = state.me.phone || '';
  await loadAvailability();
  if (slotStatus(B.start) === 'free' || slotStatus(B.start) === 'mine') await takeSlot();
  else { toast('O horário que você escolheu foi ocupado enquanto você entrava. Escolha outro.', 'info'); B.start = null; rerender(); }
  return true;
}

/** Evento do servidor: a agenda de um profissional mudou. */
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
    if (!B.day || !B.avail.days.find((d) => d.date === B.day && !d.closed)) B.day = B.avail.days.find(has)?.date || null;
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
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ proId: B.proId, serviceId: B.serviceId, day: B.day, start: B.start }));
    app.openLogin({ reason: 'booking' });
    return;
  }
  B.holding = true;
  refreshParts();
  try {
    B.hold = await api('/api/holds', { method: 'POST', body: { proId: B.proId, serviceId: B.serviceId, start: B.start } });
    B.step = 4;
    if (!B.client.name) B.client.name = state.me.name;
    if (!B.client.phone) B.client.phone = state.me.phone || '';
    rerender();
  } catch (err) {
    if (err.status === 401) { app.openLogin({ reason: 'booking' }); return; }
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
      el.textContent = `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`;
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

async function confirm() {
  if (!canAdvance(4) || B.submitting) return;
  B.submitting = true;
  refreshParts();
  try {
    const booking = await api('/api/bookings', { method: 'POST', body: { holdId: B.hold.holdId, ...B.client } });
    stopTimer();
    B.hold = null;
    B.success = booking;
    B.avail = null;
    state.me.phone ||= B.client.phone;
    rerender();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    toast(err.message, 'err');
    if (err.code === 'hold_expired') { stopTimer(); B.hold = null; B.step = 3; B.start = null; loadAvailability(); rerender(); }
  } finally {
    B.submitting = false;
    refreshParts();
  }
}

function reset(keepPro) {
  const proId = keepPro ? B.proId : null;
  Object.assign(B, { step: proId ? 2 : 1, proId, serviceId: null, day: null, start: null, avail: null, success: null, hold: null });
  B.client = emptyClient();
}

/* ───────────── Conteúdo ───────────── */
function stepper() {
  return STEPS.map((label, i) => {
    const n = i + 1;
    const done = n < B.step;
    const reachable = n < B.step || n === B.step || (n === B.step + 1 && canAdvance() && n !== 4);
    return `<li class="${n === B.step ? 'current' : ''} ${done ? 'done' : ''}">
      <button data-action="step" data-step="${n}" ${reachable ? '' : 'disabled'}>
        <span class="num">${done ? icon('check') : n}</span><span class="lbl">${label}</span>
      </button></li>`;
  }).join('');
}

function footer() {
  const back = `<button class="btn btn--ghost" data-action="back" ${B.step === 1 ? 'disabled' : ''}>${icon('left')} Voltar</button>`;
  if (B.step < 3) return `${back}<button class="btn btn--primary" data-action="next" ${canAdvance() ? '' : 'disabled'}>Continuar ${icon('arrow')}</button>`;
  if (B.step === 3) {
    const label = B.holding ? '<span class="spinner"></span> Reservando…'
      : state.me ? `${icon('lock')} Reservar este horário` : `${icon('login')} Entrar para reservar`;
    return `${back}<button class="btn btn--primary" data-action="take" ${canAdvance() && !B.holding ? '' : 'disabled'}>${label}</button>`;
  }
  return `${back}<button class="btn btn--primary btn--lg" data-action="confirm" ${canAdvance() && !B.submitting ? '' : 'disabled'}>
    ${B.submitting ? '<span class="spinner"></span> Confirmando…' : `${icon('check')} Confirmar agendamento`}</button>`;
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
    <header class="step-head"><h2>Com quem vai ser?</h2><p class="muted">${state.mode === 'barber' ? 'Barbeiros' : 'Artistas'} disponíveis no estúdio.</p></header>
    <div class="pro-grid">
      ${pros.map((p) => `
        <button class="pro-card ${B.proId === p.id ? 'selected' : ''}" data-action="pick-pro" data-id="${esc(p.id)}">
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
        <button class="svc ${B.serviceId === s.id ? 'selected' : ''}" data-action="pick-svc" data-id="${esc(s.id)}">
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
        data-action="pick-day" data-key="${d.date}" ${off ? 'disabled' : ''}>
        <span class="dow">${sameDay(date, znow()) ? 'Hoje' : weekdayShort(date)}</span>
        <span class="dnum">${date.getDate()}</span>
        <span class="mon">${monthShort(date)}</span>
        <span class="avail ${free > 0 && free <= 3 ? 'few' : ''}">${d.closed ? 'Fechado' : free ? `${free} livre${free > 1 ? 's' : ''}` : 'Lotado'}</span>
      </button>`;
    }).join('');

  let slots;
  if (loading) slots = `<div class="slots">${Array.from({ length: 12 }, () => '<span class="sk sk-slot"></span>').join('')}</div>`;
  else if (!B.day) slots = `<div class="empty">${icon('calendar')}<p>Sem horários livres nos próximos dias.</p></div>`;
  else {
    const day = days.find((d) => d.date === B.day);
    const list = day?.slots || [];
    const groups = [['Manhã', (t) => t < 720], ['Tarde', (t) => t >= 720 && t < 1080], ['Noite', (t) => t >= 1080]]
      .map(([label, f]) => [label, list.filter((s) => f(toMin(s.time)))]).filter(([, l]) => l.length);
    slots = `
      <p class="day-title">${longDate(new Date(`${B.day}T00:00:00`))} <span class="muted">· ${duration(svc.duration)} de ${esc(svc.name.toLowerCase())}</span></p>
      ${groups.map(([label, l]) => `
        <div class="slot-group">
          <span class="slot-label">${label}</span>
          <div class="slots">
            ${l.map((s) => {
              const ok = s.status === 'free' || s.status === 'mine';
              const title = s.status === 'held' ? 'Alguém está finalizando uma reserva neste horário' : s.status === 'busy' ? 'Ocupado' : '';
              return `<button class="slot ${B.start === s.start ? 'selected' : ''} ${s.status}" data-action="pick-time" data-start="${s.start}" ${ok ? '' : 'disabled'} ${title ? `title="${title}"` : ''}>
                ${s.time}${s.status === 'held' ? '<i class="held-dot"></i>' : ''}</button>`;
            }).join('')}
          </div>
        </div>`).join('') || `<div class="empty">${icon('clock')}<p>Nenhum horário neste dia.</p></div>`}
      <p class="legend"><span><i class="lgd free"></i>Livre</span><span><i class="lgd held"></i>Sendo reservado agora</span><span><i class="lgd busy"></i>Ocupado</span></p>`;
  }

  return `
    <header class="step-head row">
      <div><h2>Quando fica bom?</h2><p class="muted">${icon('sync')} Atualiza sozinho quando alguém reserva.</p></div>
      <div class="strip-nav">
        <button class="icon-btn" data-action="days-scroll" data-dir="-1" aria-label="Dias anteriores">${icon('left')}</button>
        <button class="icon-btn" data-action="days-scroll" data-dir="1" aria-label="Próximos dias">${icon('right')}</button>
      </div>
    </header>
    <div class="day-strip" id="day-strip">${strip}</div>
    <div class="slot-area">${slots}</div>
    ${state.me ? '' : `<p class="login-hint">${icon('lock')} Você pode olhar à vontade. Para reservar, entre com o Google: o horário vai direto para a sua agenda.</p>`}`;
}

function stepDetails() {
  const c = B.client;
  const tattoo = state.mode === 'tattoo';
  return `
    <div class="hold-banner">
      <span class="hb-ico">${icon('timer')}</span>
      <span class="hb-txt"><b>Horário reservado para você</b><small>Ninguém mais consegue pegar enquanto você finaliza.</small></span>
      <span class="hb-time" id="hold-timer">--:--</span>
      <span class="hb-bar"><i id="hold-bar"></i></span>
    </div>
    <form class="form" id="client-form" novalidate>
      <div class="field-row">
        <label class="field">
          <span>Nome *</span>
          <div class="input">${icon('user')}<input id="f-name" data-field="name" autocomplete="name" value="${esc(c.name)}" /></div>
        </label>
        <label class="field">
          <span>WhatsApp *</span>
          <div class="input">${icon('phone')}<input id="f-phone" data-field="phone" inputmode="tel" autocomplete="tel" placeholder="(11) 90000-0000" value="${esc(c.phone)}" /></div>
        </label>
      </div>
      <div class="account-line">${avatar(state.me, 'xs')} <span>Confirmação em <b>${esc(state.me.email)}</b>${state.me.calendarLinked ? ` · ${googleLogo} vai para o seu Google Agenda` : ''}</span></div>
      ${tattoo ? `
      <div class="field-row">
        <label class="field">
          <span>Local do corpo</span>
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
      <label class="field">
        <span>${tattoo ? 'Conte sua ideia' : 'Observações'}</span>
        <div class="input textarea">${icon('note')}<textarea id="f-notes" data-field="notes" rows="3" placeholder="${tattoo ? 'Estilo, referências, se é cobertura…' : 'Ex.: degradê baixo, manter o comprimento em cima…'}">${esc(c.notes)}</textarea></div>
      </label>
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
      ${value && step < B.step && !B.submitting ? `<button class="linklike sm" data-action="step" data-step="${step}">alterar</button>` : ''}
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
        ? state.me.calendarLinked ? 'Sua conta Google está vinculada: o horário entra no seu Google Agenda ao confirmar.' : `Logado como ${esc(state.me.name.split(' ')[0])}. ${state.catalog.auth.google ? 'Entre com Google para sincronizar com a sua agenda.' : 'No modo demonstração, nada é enviado ao Google.'}`
        : 'Navegando como visitante. Para reservar, você entra com o Google e a agenda é vinculada no mesmo passo.'}</span>
    </div>
    ${state.mode === 'tattoo' && s.tattooDepositNote ? `<p class="s-note">${icon('info')} Sinal de 30% para reservar sessões de tattoo, combinado após a confirmação.</p>` : ''}`;
}

function priceTable(cats) {
  const col = (cat, label, ico) => {
    const list = state.catalog.services.filter((s) => s.category === cat);
    return `<div class="price-col" data-cat="${cat}">
      <h3>${icon(ico)} ${label}</h3>
      <ul>${list.map((s) => `<li><span>${esc(s.name)}<small>${duration(s.duration)}</small></span><b>${money(s.price)}</b></li>`).join('')}</ul>
    </div>`;
  };
  return `<section class="card prices" id="precos">
    <header><h2>Tabela de preços</h2><p class="muted">Sem cadastro, sem compromisso.</p></header>
    <div class="price-cols">
      ${cats.includes('barber') ? col('barber', 'Barbearia', 'scissors') : ''}
      ${cats.includes('tattoo') ? col('tattoo', 'Tatuagem', 'needle') : ''}
    </div>
  </section>`;
}

function successView(b) {
  const pro = proById(b.proId);
  const svc = serviceById(b.serviceId);
  const start = zdate(b.start), end = zdate(b.end);
  const synced = b.synced?.client;
  return `
    <section class="success card">
      <div class="burst" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="--i:${i}"></i>`).join('')}</div>
      <div class="check-anim"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg></div>
      <h1>Horário confirmado!</h1>
      <p class="lead">Te esperamos, ${esc(b.clientName.split(' ')[0])}. ${synced ? 'O evento já está no seu Google Agenda.' : 'Você encontra este horário em "Meus horários".'}</p>
      <div class="ticket">
        <div class="ticket-side">
          <span class="t-day">${start.getDate()}</span><span class="t-mon">${monthShort(start)}</span><span class="t-dow">${weekdayShort(start)}</span>
        </div>
        <div class="ticket-main">
          <b>${esc(svc?.name || b.serviceName)}</b>
          <span>${icon('clock')} ${timeOf(start)} – ${timeOf(end)}</span>
          <span class="t-pro">${avatar(pro, 'xs')} ${esc(pro.name)}</span>
          <span class="t-price">${money(b.price)}</span>
        </div>
      </div>
      <div class="success-actions">
        <a class="btn btn--primary" href="#meus">${icon('calendar')} Meus horários</a>
        <button class="btn btn--ghost" data-action="new-booking">${icon('plus')} Novo agendamento</button>
      </div>
    </section>`;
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
    B.step = 2; rerender();
  },
  'pick-svc'(el) {
    if (B.serviceId !== el.dataset.id) Object.assign(B, { serviceId: el.dataset.id, start: null, avail: null });
    B.step = 3; rerender();
  },
  'pick-day'(el) { B.day = el.dataset.key; B.start = null; refreshParts(); },
  'pick-time'(el) {
    B.start = Number(el.dataset.start);
    $$('.slot.selected').forEach((s) => s.classList.remove('selected'));
    el.classList.add('selected');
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
    if (n <= B.step || canAdvance()) { B.step = n; rerender(); }
  },
  next() { if (canAdvance()) { B.step += 1; rerender(); } },
  async back() {
    if (B.step === 4) { await dropHold(); loadAvailability({ silent: true }); }
    if (B.step > 1) { B.step -= 1; rerender(); }
  },
  take() { if (canAdvance(3)) takeSlot(); },
  confirm,
  'new-booking'() { reset(true); rerender(); },
};

export function onInput(e) {
  const field = e.target.dataset?.field;
  if (!field) return;
  if (field === 'phone') e.target.value = maskPhone(e.target.value);
  B.client[field] = e.target.value;
  const btn = $('[data-action="confirm"]');
  if (btn) btn.disabled = !canAdvance(4) || B.submitting;
}

export function onSubmit(e) {
  if (e.target.id === 'client-form') { e.preventDefault(); confirm(); }
}

window.addEventListener('pagehide', () => {
  if (B.hold) navigator.sendBeacon?.(`/api/holds/${B.hold.holdId}/release`);
});
