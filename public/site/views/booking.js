// Agendamento em 4 etapas: serviço → profissional → data e hora → confirmação.
// O login só é pedido na confirmação. Ao continuar, o servidor trava o horário por alguns minutos.
import { api, date, dayOf, debounce, duration, esc, first, maskPhone, priceLabel, timeOf, toMin } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, busy, checkbox, empty, fail, failed, field, go, invalid, loading, onSubmit, seg, onSeg, sheet, toast } from '../../shared/ui.js';
import { hooks, loadCatalog, pro, S, service, store } from '../state.js';
import { serviceMenu } from './home.js';

const blank = () => ({ step: 1, serviceId: null, proId: null, day: null, start: null, move: null, avail: null, hold: null, done: null, form: null });
let B = blank();
let view = null, timer = null, loaded = false;
const save = () => store.set('draft', { serviceId: B.serviceId, proId: B.proId, day: B.day, start: B.start, move: B.move, step: B.step, hold: B.hold, user: S.me?.id || null });

export const reset = () => { clearInterval(timer); const keep = !B.hold && !B.move && !B.done ? { serviceId: B.serviceId, proId: B.proId, day: B.day, start: B.start, step: Math.min(B.step, 3) } : {}; B = { ...blank(), ...keep }; loaded = true; if (B.serviceId) save(); else store.del('draft'); };
export const confirming = () => Boolean(B.hold);
export async function release() { clearInterval(timer); const h = B.hold; B.hold = null; if (h) await api(`/api/holds/${h.holdId}`, { method: 'DELETE' }).catch(() => {}); }

/** Link enviado pelo estabelecimento: já abre no serviço, profissional e, se houver, horário. */
export function preset({ serviceId, proId, start }) {
  if (!service(serviceId)) return;
  const p = pro(proId)?.services.includes(serviceId) ? proId : null;
  B = { ...blank(), serviceId, proId: p, step: p ? 3 : 2, ...(p && start ? { start, day: dayOf(start) } : {}) };
  loaded = true;
  save();
}
export function reschedule(b) {
  B = { ...blank(), serviceId: b.serviceId, proId: pro(b.proId) ? b.proId : 'any', step: 3, move: { id: b.id, start: b.start, price: b.price } };
  loaded = true;
  save();
  go('agendar');
}

export function render(el, param) {
  view = el;
  if (!loaded) { restore(); loaded = true; }
  if (param && service(param)) { // veio do catálogo com o serviço escolhido
    if (B.serviceId !== param || B.done || B.move) { release(); B = { ...blank(), serviceId: param, step: 2 }; } else B.step = Math.max(2, Math.min(B.step, 3));
    skipSinglePro();
    history.replaceState(null, '', '#/agendar');
  }
  if (B.serviceId && !service(B.serviceId) && !B.done) { if (B.step > 1) toast('Este serviço não está mais disponível.', 'bad'); B = blank(); }
  if (B.proId && B.proId !== 'any' && !pro(B.proId) && !B.done) { B.proId = null; B.step = Math.min(B.step, 2); }
  draw();
  // Voltou do login: continua exatamente de onde parou
  if (S.me && B.step === 3 && B.start && store.get('resume')) { store.del('resume'); take(); }
}
function restore() {
  const d = store.get('draft');
  if (!d?.serviceId || (d.user && d.user !== S.me?.id)) return; // rascunho de outra conta não é aproveitado
  B = { ...blank(), serviceId: d.serviceId, proId: d.proId, day: d.day, start: d.start, move: d.user ? d.move : null, step: Math.min(d.step, 3) };
  if (d.hold?.expiresAt > Date.now() + 5000 && S.me) { B.hold = d.hold; B.step = 4; }
}
const prosOf = (id) => S.cat.pros.filter((p) => p.services.includes(id));
function skipSinglePro() { const list = prosOf(B.serviceId); if (B.step === 2 && list.length === 1) { B.proId = list[0].id; B.step = 3; } }

function draw() {
  clearInterval(timer);
  document.body.classList.toggle('booking', B.step >= 3 && !B.done);
  if (B.done) return done();
  const titles = ['', 'Escolha o serviço', 'Escolha o profissional', B.move ? 'Escolha o novo horário' : 'Escolha o dia e o horário', B.move ? 'Confirme a remarcação' : 'Confirme seu horário'];
  view.innerHTML = `<div class="book-head ${B.step === 1 ? 'first' : ''}">${B.step > 1 ? `<button class="icon-btn" data-back aria-label="Voltar">${icon('left')}</button>` : ''}<h1>${titles[B.step]}</h1></div>
    <ol class="steps" aria-label="Etapa ${B.step} de 4">${[1, 2, 3, 4].map((n) => `<li class="${n <= B.step ? 'on' : ''}"></li>`).join('')}</ol>
    ${B.step < 3 ? '<div id="step"></div>' : '<div class="book"><div id="step"></div><aside class="card pad stack" id="side"></aside></div><div class="bar" id="bar"></div>'}`;
  [null, stepService, stepPro, stepTime, stepConfirm][B.step]($('#step'));
  if (B.step >= 3) summary();
  $('[data-back]')?.addEventListener('click', back);
}
async function back() {
  if (B.step === 4) await release();
  if (B.step === 3 && B.move) { B = blank(); store.del('draft'); go('agendamentos'); return; }
  B.step -= 1;
  if (B.step === 2 && prosOf(B.serviceId).length === 1) B.step = 1;
  save(); draw();
}

function stepService(el) {
  el.innerHTML = S.cat.services.length ? serviceMenu() : `<div class="card">${empty('scissors', 'Nenhum serviço disponível no momento.')}</div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-service]'); if (!b) return; if (B.serviceId !== b.dataset.service) B = { ...blank(), serviceId: b.dataset.service }; B.step = 2; skipSinglePro(); save(); draw(); window.scrollTo(0, 0); };
}
function stepPro(el) {
  const list = prosOf(B.serviceId);
  el.innerHTML = `<div class="card narrow" style="margin-inline:0"><ul>
    <li><button class="row" data-pro="any"><span class="avatar">${icon('users')}</span><span class="grow"><span class="title">Qualquer profissional</span><span class="small muted">Mostra mais horários</span></span>${icon('right')}</button></li>
    ${list.map((p) => `<li><button class="row" data-pro="${esc(p.id)}">${avatar(p)}<span class="grow"><span class="title">${esc(p.name)}</span><span class="small muted">${esc(p.title)}</span></span>${icon('right')}</button></li>`).join('')}</ul></div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-pro]'); if (!b) return; if (B.proId !== b.dataset.pro) Object.assign(B, { proId: b.dataset.pro, day: null, start: null, avail: null }); B.step = 3; save(); draw(); window.scrollTo(0, 0); };
}

/* ── Etapa 3 ── */
const isFree = (s) => s.status === 'free' || s.status === 'mine';
async function loadAvail() {
  const want = `${B.proId}|${B.serviceId}`;
  const data = await api(`/api/availability?pro=${encodeURIComponent(B.proId)}&service=${encodeURIComponent(B.serviceId)}`);
  if (want !== `${B.proId}|${B.serviceId}`) return false;
  B.avail = data;
  if (B.start && !data.days.some((d) => d.slots.some((s) => s.start === B.start && isFree(s)))) B.start = null;
  if (!B.day || !data.days.find((d) => d.date === B.day)) B.day = data.days.find((d) => d.slots.some(isFree))?.date || null;
  return true;
}
async function stepTime(el) {
  if (!B.avail) {
    el.innerHTML = loading(3);
    try { if (!await loadAvail()) return; } catch (err) { el.innerHTML = failed(err); $('[data-retry]', el).onclick = (e) => { e.stopPropagation(); draw(); }; return; }
    if (B.step !== 3 || !el.isConnected) return;
  }
  times(el); summary();
}
function times(el) {
  const { days } = B.avail, day = days.find((d) => d.date === B.day), slots = (day?.slots || []).filter(isFree);
  const groups = [['Manhã', 0, 720], ['Tarde', 720, 1080], ['Noite', 1080, 1440]].map(([l, a, z]) => [l, slots.filter((s) => toMin(s.time) >= a && toMin(s.time) < z)]).filter(([, l]) => l.length);
  const scroll = $('.days', el)?.scrollLeft;
  el.innerHTML = `<div class="stack">
    ${B.move ? `<div class="notice plain">${icon('info')}<span>Horário atual: ${date.near(dayOf(B.move.start))}, ${timeOf(B.move.start)}. Ele continua seu até você confirmar a troca.</span></div>` : ''}
    <div class="days" role="group" aria-label="Dias">${days.map((d) => { const n = d.slots.filter(isFree).length; return `<button class="day" data-day="${d.date}" aria-pressed="${d.date === B.day}" ${d.closed ? 'disabled' : ''} aria-label="${date.long(d.date)}, ${d.closed ? 'fechado' : n ? `${n} horários` : 'sem horários'}"><small>${date.wd(d.date)}</small><b>${date.num(d.date)}</b><small>${d.closed ? 'Fechado' : n ? date.mon(d.date) : d.slots.length ? 'Lotado' : 'Fechado'}</small></button>`; }).join('')}</div>
    ${B.day ? `<h2>${date.long(B.day)}</h2>` : ''}
    ${groups.map(([l, list]) => `<div class="stack tight"><h3 class="small muted">${l}</h3><div class="times">${list.map((s) => `<button class="time" data-start="${s.start}" aria-pressed="${s.start === B.start}">${s.time}</button>`).join('')}</div></div>`).join('')
      || `<div class="card">${empty('calendar', B.day ? 'Sem horários livres neste dia.' : 'Sem horários livres nos próximos dias.', B.move ? '' : `<button class="btn" data-wait>${icon('bell')} Avise-me se abrir vaga</button>`)}</div>`}</div>`;
  const strip = $('.days', el), on = $('.day[aria-pressed=true]', strip);
  if (scroll !== undefined) strip.scrollLeft = scroll; else if (on) strip.scrollLeft = on.offsetLeft - strip.clientWidth / 2 + 30;
  el.onclick = (e) => {
    const d = e.target.closest('[data-day]'), t = e.target.closest('[data-start]');
    if (d) { B.day = d.dataset.day; B.start = null; save(); times(el); summary(); }
    if (t) { B.start = Number(t.dataset.start); save(); $$('.time', el).forEach((x) => x.setAttribute('aria-pressed', x === t)); summary(); }
    if (e.target.closest('[data-wait]')) wait();
  };
}
export const onSlots = debounce(async (proId) => {
  if (!view?.isConnected || !document.body.classList.contains('booking') || B.step !== 3 || !B.avail || (B.proId !== 'any' && B.proId !== proId)) return;
  const had = B.start;
  try { if (!await loadAvail() || B.step !== 3) return; } catch { return; }
  if (had && !B.start) toast('Outra pessoa reservou o horário que você tinha escolhido.', 'bad');
  times($('#step')); summary();
}, 300);

function summary() {
  const s = service(B.serviceId), p = B.hold ? pro(B.hold.proId) : pro(B.proId), price = B.hold ? B.hold.price : B.move ? B.move.price : s.price;
  const when = B.start ? `${date.near(dayOf(B.start))}, ${timeOf(B.start)}` : null, who = p?.name || 'Qualquer profissional';
  const button = B.step === 3 ? `<button class="btn primary" data-take ${B.start ? '' : 'disabled'}>Continuar</button>` : `<button class="btn primary" type="submit" form="confirm">${B.move ? 'Confirmar troca' : 'Confirmar'}</button>`;
  const side = $('#side'), bar = $('#bar');
  if (!side) return;
  side.innerHTML = `<h2>Resumo</h2><dl class="kv"><div><dt>Serviço</dt><dd>${esc(s.name)}</dd></div><div><dt>Duração</dt><dd>${duration(s.duration)}</dd></div><div><dt>Profissional</dt><dd>${esc(who)}</dd></div><div><dt>Quando</dt><dd>${when || 'Escolha o horário'}</dd></div><div><dt>Valor</dt><dd>${priceLabel(price)}</dd></div></dl>${button.replace('btn primary', 'btn primary block')}`;
  bar.innerHTML = `<div class="grow"><span class="strong">${when || esc(s.name)}</span><span class="small muted">${priceLabel(price)} · ${duration(s.duration)}${p ? ` · ${esc(first(p.name))}` : ''}</span></div>${button}`;
  $$('[data-take]').forEach((b) => { b.onclick = () => busy(b, take); });
}

/** Trava o horário escolhido. Sem login, pede para entrar e retoma daqui. */
async function take() {
  if (!S.me) { store.set('resume', true); hooks.login({ title: 'Entre para confirmar', text: 'Seu horário continua escolhido.', next: '#/agendar' }); return; }
  const s = service(B.serviceId);
  try {
    B.hold = await api('/api/holds', { method: 'POST', body: { proId: B.proId, serviceId: B.serviceId, start: B.start, ...(B.move ? { rescheduleOf: B.move.id } : { expectedPrice: s.price }), ref: S.ref } });
    B.step = 4; save(); draw(); window.scrollTo(0, 0);
  } catch (err) {
    if (err.code === 'login_required') { S.me = null; return take(); }
    fail(err);
    if (err.code === 'price_changed') { s.price = err.data.price; summary(); }
    if (['slot_taken', 'unavailable'].includes(err.code)) { B.start = null; B.avail = null; save(); draw(); }
  }
}

/* ── Etapa 4 ── */
function stepConfirm(el) {
  const s = service(B.serviceId), h = B.hold, p = pro(h.proId), day = dayOf(h.start), extra = S.cat.categories.find((c) => c.id === s.categoryId)?.asksDetails && !B.move;
  const f = B.form || {};
  el.innerHTML = `<div class="stack narrow" style="margin-inline:0">
    <div class="countdown" id="count" role="timer">${icon('timer')}<span>Horário reservado para você</span><b></b></div>
    <div class="card pad when"><div class="cal"><small>${date.wd(day)}</small><b>${date.num(day)}</b><small>${date.mon(day)}</small></div><div class="grow"><p class="strong">${timeOf(h.start)} às ${timeOf(h.end)}</p><p class="small soft">${esc(s.name)} com ${esc(p?.name || '')}</p><p class="small strong">${priceLabel(h.price)}</p></div></div>
    <form class="form" id="confirm" novalidate>
      ${B.move ? '' : field('name', 'Nome', { value: f.name ?? S.me.name, attrs: 'autocomplete="name" maxlength="120"' })}
      ${field('phone', 'WhatsApp', { type: 'tel', value: f.phone ?? S.me.phone, attrs: 'autocomplete="tel-national" inputmode="tel" placeholder="(11) 90000-0000"', hint: B.move ? '' : 'Para o estabelecimento falar com você sobre este horário.' })}
      ${extra ? `<div class="cols">${field('placement', 'Local do corpo', { value: f.placement, optional: true, attrs: 'maxlength="60" placeholder="Ex.: antebraço"' })}${field('size', 'Tamanho aproximado', { value: f.size, optional: true, attrs: 'maxlength="30" placeholder="Ex.: 10 cm"' })}</div>` : ''}
      ${B.move ? '' : field('notes', 'Observação', { type: 'textarea', value: f.notes, optional: true, attrs: 'maxlength="1000" rows="2" style="min-height:72px"' })}
      ${B.move || S.me.consent !== 'unknown' ? '' : checkbox('consent', 'Aceito receber avisos de horários pelo WhatsApp', f.consent, { hint: 'Você muda isso quando quiser, no perfil.' })}
    </form></div>`;
  const form = $('#confirm', el);
  form.phone.addEventListener('input', () => { form.phone.value = maskPhone(form.phone.value); });
  form.addEventListener('input', () => { B.form = Object.fromEntries(['name', 'phone', 'notes', 'placement', 'size'].filter((k) => form[k]).map((k) => [k, form[k].value])); if (form.consent) B.form.consent = form.consent.checked; });
  onSubmit(form, () => confirm(form));
  tick();
  timer = setInterval(tick, 1000);
}
function tick() {
  const box = $('#count');
  if (!box || !B.hold) return clearInterval(timer);
  const left = Math.max(0, B.hold.expiresAt - Date.now());
  $('b', box).textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
  box.classList.toggle('low', left < 60_000);
  if (left) return;
  clearInterval(timer);
  Object.assign(B, { hold: null, step: 3, start: null, avail: null });
  save(); draw();
  toast('O tempo acabou e o horário foi liberado. Escolha de novo.', 'bad');
}
async function confirm(form) {
  if (!B.hold) return;
  const bad = {};
  if (form.name && typeof form.name === 'object' && form.elements.name?.value.trim().length < 2) bad.name = 'Informe seu nome';
  if (form.phone.value.replace(/\D/g, '').length < 10) bad.phone = 'Informe seu WhatsApp com DDD';
  if (Object.keys(bad).length) throw invalid(bad);
  const el = form.elements, body = { holdId: B.hold.holdId, phone: el.phone.value };
  if (el.name) body.name = el.name.value;
  for (const k of ['notes', 'placement', 'size']) if (el[k]) body[k] = el[k].value;
  if (el.consent) body.consent = el.consent.checked;
  let b;
  try { b = await send(body); } catch (err) {
    if (err.fields && Object.keys(err.fields).length) throw err;
    if (['hold_expired', 'unavailable', 'slot_taken'].includes(err.code)) {
      if (err.code === 'unavailable') await loadCatalog().catch(() => {});
      // Serviço ou profissional saiu do ar: recomeça de onde ainda faz sentido
      if (!service(B.serviceId)) B = blank();
      else Object.assign(B, { hold: null, step: 3, start: null, avail: null }, B.proId !== 'any' && !pro(B.proId) ? { proId: 'any' } : {});
      save(); draw();
    }
    throw err;
  }
  const moved = Boolean(B.move);
  B = { ...blank(), done: { ...b, moved } };
  S.me.phone = body.phone;
  if (body.consent) S.me.consent = 'granted';
  S.ref = null; store.clear();
  draw(); window.scrollTo(0, 0);
}
/** A conexão caiu no meio? Repetir é seguro: a mesma reserva nunca vira dois agendamentos. */
async function send(body) {
  for (let i = 0; ; i++) {
    try { return await api('/api/bookings', { method: 'POST', body }); } catch (err) {
      if (err.status !== 0 || i >= 2) throw err;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
}

function done() {
  const b = B.done, day = dayOf(b.start), p = pro(b.proId), st = S.cat.settings, iso = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const gcal = `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: `${b.serviceName} · ${st.name}`, dates: `${iso(b.start)}/${iso(b.end)}`, location: [st.address, st.city].filter(Boolean).join(', ') })}`;
  view.innerHTML = `<div class="stack narrow" style="gap:var(--s5)"><div class="stack tight"><span class="done-mark">${icon('check')}</span><h1>${b.moved ? 'Horário remarcado' : 'Horário confirmado'}</h1><p class="soft">Esperamos você, ${esc(first(b.clientName))}.</p></div>
    <div class="card pad when"><div class="cal"><small>${date.wd(day)}</small><b>${date.num(day)}</b><small>${date.mon(day)}</small></div><div class="grow"><p class="strong">${date.long(day)}, ${timeOf(b.start)}</p><p class="small soft">${esc(b.serviceName)}${p ? ` com ${esc(p.name)}` : ''}</p><p class="small strong">${priceLabel(b.price)}</p></div></div>
    ${S.me.calendar.status === 'linked' ? `<p class="small soft">${icon('calendar')} O horário vai aparecer no seu Google Agenda.</p>` : ''}
    <div class="cols"><a class="btn primary" href="#/agendamentos">Ver meus agendamentos</a>${S.me.calendar.status === 'linked' ? '' : `<a class="btn" target="_blank" rel="noopener" href="${esc(gcal)}">${icon('calendar')} Pôr na minha agenda</a>`}</div></div>`;
  B = { ...blank() }; // a tela fica; o estado recomeça limpo
}

/* ── Lista de espera ── */
function wait() {
  if (!S.me) { hooks.login({ title: 'Entre para ser avisado', next: '#/agendar' }); return; }
  const s = service(B.serviceId), day = B.day || B.avail.days[0].date, last = B.avail.days.at(-1).date;
  const s2 = sheet({
    title: 'Avise-me se abrir vaga', sub: `${esc(s.name)}${pro(B.proId) ? ` com ${esc(pro(B.proId).name)}` : ''}`, form: true,
    body: `<div class="cols">${field('dateFrom', 'De', { type: 'date', value: day, attrs: `min="${B.avail.days[0].date}" max="${last}"` })}${field('dateTo', 'Até', { type: 'date', value: day, attrs: `min="${B.avail.days[0].date}" max="${last}"` })}</div>
      <div class="field"><span class="label">Período</span>${seg('period', [['all', 'Qualquer'], ['am', 'Manhã'], ['pm', 'Tarde'], ['night', 'Noite']], 'all', 'fill')}</div>
      ${field('phone', 'WhatsApp', { type: 'tel', value: S.me.phone, attrs: 'inputmode="tel" placeholder="(11) 90000-0000"', hint: 'Se abrir um horário, a equipe avisa por aqui.' })}`,
    foot: '<button class="btn primary" type="submit">Entrar na lista</button>',
  });
  let period = 'all';
  onSeg(s2.el, 'period', (v) => { period = v; });
  const phone = $('[name=phone]', s2.el);
  phone.addEventListener('input', () => { phone.value = maskPhone(phone.value); });
  onSubmit(s2.el, async (f) => {
    const [timeFrom, timeTo] = { all: ['00:00', '23:59'], am: ['00:00', '11:59'], pm: ['12:00', '17:59'], night: ['18:00', '23:59'] }[period];
    await api('/api/waitlist', { method: 'POST', body: { serviceId: B.serviceId, proId: B.proId === 'any' ? null : B.proId, dateFrom: f.dateFrom.value, dateTo: f.dateTo.value, timeFrom, timeTo, phone: f.phone.value } });
    s2.close(true); toast('Pronto. Você está na lista de espera.');
  });
}
