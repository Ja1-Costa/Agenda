// Agendamento em 4 etapas: serviço → profissional → data e hora → confirmação.
// O login só é pedido na confirmação. Ao continuar, o servidor trava o horário por alguns minutos.
import { api, date, dayOf, debounce, duration, esc, first, maskPhone, money, priceLabel, timeOf, toMin } from '../../shared/core.js';
import { googleLogo, icon } from '../../shared/icons.js';
import { bindOrder, orderBody, orderPicker, orderTag, orderTotal } from '../../shared/order.js';
import { $, $$, avatar, busy, checkbox, closeSheet, empty, fail, failed, field, go, invalid, loading, onSubmit, seg, onSeg, sheet, toast } from '../../shared/ui.js';
import { hooks, loadCatalog, pro, S, service, store } from '../state.js';
import { jump, serviceMenu } from './home.js';

const blank = () => ({ step: 1, serviceId: null, proId: null, day: null, start: null, move: null, avail: null, hold: null, done: null, form: null, items: [] });
let B = blank();
let view = null, timer = null, loaded = false;
const save = () => store.set('draft', { serviceId: B.serviceId, proId: B.proId, day: B.day, start: B.start, move: B.move, step: B.step, hold: B.hold, items: B.items, user: S.me?.id || null });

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
  B = { ...blank(), serviceId: b.serviceId, proId: pro(b.proId) ? b.proId : 'any', step: 3, move: { id: b.id, start: b.start, price: b.price, duration: (b.end - b.start) / 60000 } };
  loaded = true;
  save();
  go('agendar');
}

/** Saiu do agendamento no meio de uma remarcação: desiste dela, para o próximo "Agendar" começar do zero. */
export function leave() {
  if (B.move) { release(); B = blank(); }
  if (store.get('draft')?.move) store.del('draft');
}

/* Cada etapa é uma entrada no histórico: o Voltar do aparelho volta uma etapa, não sai do agendamento. */
function forward(step) {
  B.step = step;
  history.pushState({ step, depth: (history.state?.depth || 0) + 1 }, '', '#/agendar');
  save(); draw(); window.scrollTo(0, 0);
}
const here = () => document.body.dataset.page === 'agendar' && location.hash.startsWith('#/agendar');
window.addEventListener('popstate', async (e) => {
  if (!here() || !e.state?.step) return;
  closeSheet(true);
  if (B.step === 4 && e.state.step < 4) await release();
  if (!here()) return;
  B.step = !B.serviceId ? 1 : e.state.step >= 3 && !B.proId ? 2 : e.state.step === 4 && !B.hold ? 3 : e.state.step;
  save(); draw();
});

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
  B = { ...blank(), serviceId: d.serviceId, proId: d.proId, day: d.day, start: d.start, move: d.user ? d.move : null, step: Math.min(d.step, 3), items: Array.isArray(d.items) ? d.items : [] };
  if (d.hold?.expiresAt > Date.now() + 5000 && S.me) { B.hold = d.hold; B.step = 4; }
}
const prosOf = (id) => S.cat.pros.filter((p) => p.services.includes(id));
function skipSinglePro() { const list = prosOf(B.serviceId); if (B.step === 2 && list.length === 1) { B.proId = list[0].id; B.step = 3; } }

function draw() {
  clearInterval(timer);
  document.body.classList.toggle('booking', B.step >= 3 && !B.done);
  if (B.done) return done();
  if (history.state?.step !== B.step) history.replaceState({ step: B.step, depth: history.state?.depth || 0 }, '', '#/agendar');
  const titles = ['', 'Escolha o serviço', 'Escolha o profissional', B.move ? 'Escolha o novo horário' : 'Escolha o dia e o horário', B.move ? 'Confirme a remarcação' : 'Confirme seu horário'];
  view.innerHTML = `<div class="book-head ${B.step === 1 ? 'first' : ''}">${B.step > 1 ? `<button class="icon-btn" data-back aria-label="Voltar">${icon('left')}</button>` : ''}<h1>${titles[B.step]}</h1></div>
    <ol class="steps" aria-label="Etapa ${B.step} de 4">${[1, 2, 3, 4].map((n) => `<li class="${n <= B.step ? 'on' : ''}"></li>`).join('')}</ol>
    ${B.step < 3 ? '<div id="step"></div>' : '<div class="book"><div id="step"></div><aside id="side"></aside></div><div class="bar" id="bar"></div>'}`;
  [null, stepService, stepPro, stepTime, stepConfirm][B.step]($('#step'));
  if (B.step >= 3) summary();
  $('[data-back]')?.addEventListener('click', back);
}
async function back() {
  if (history.state?.depth > 0) { history.back(); return; } // o resto acontece no popstate
  if (B.step === 4) await release();
  if (B.step === 3 && B.move) { B = blank(); store.del('draft'); go('horarios'); return; }
  B.step -= 1;
  if (B.step === 2 && prosOf(B.serviceId).length === 1) B.step = 1;
  save(); draw();
}

function stepService(el) {
  el.innerHTML = S.cat.services.length ? serviceMenu() : `<div class="card">${empty('calendar', 'Nenhum serviço disponível no momento.')}</div>`;
  el.onclick = (e) => { if (jump(e)) return; const b = e.target.closest('[data-service]'); if (!b) return; if (B.serviceId !== b.dataset.service) B = { ...blank(), serviceId: b.dataset.service }; B.step = 2; skipSinglePro(); forward(B.step); };
}
function stepPro(el) {
  const list = prosOf(B.serviceId);
  el.innerHTML = `<ul class="list narrow" style="margin-inline:0">
    <li><button class="svc" data-pro="any"><span class="avatar">${icon('users')}</span><span class="grow"><span class="title">Qualquer disponível</span><span class="small muted">Mostra mais horários</span></span>${icon('right')}</button></li>
    ${list.map((p) => `<li><button class="svc" data-pro="${esc(p.id)}">${avatar(p)}<span class="grow"><span class="title">${esc(p.name)}</span><span class="small muted">${[p.title, p.bio].filter(Boolean).map(esc).join(' · ')}</span></span>${icon('right')}</button></li>`).join('')}</ul>`;
  el.onclick = (e) => { const b = e.target.closest('[data-pro]'); if (!b) return; if (B.proId !== b.dataset.pro) Object.assign(B, { proId: b.dataset.pro, day: null, start: null, avail: null }); forward(3); };
}

/* ── Etapa 3 ── */
const isFree = (s) => s.status === 'free' || s.status === 'mine';
async function loadAvail() {
  const want = `${B.proId}|${B.serviceId}`;
  const data = await api(`/api/availability?pro=${encodeURIComponent(B.proId)}&service=${encodeURIComponent(B.serviceId)}${B.move ? `&move=${encodeURIComponent(B.move.id)}` : ''}`);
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
  const { days, unverified } = B.avail, day = days.find((d) => d.date === B.day), slots = (day?.slots || []).filter(isFree);
  const groups = [['Manhã', 0, 720], ['Tarde', 720, 1080], ['Noite', 1080, 1440]].map(([l, a, z]) => [l, slots.filter((s) => toMin(s.time) >= a && toMin(s.time) < z)]).filter(([, l]) => l.length);
  const scroll = $('.days', el)?.scrollLeft;
  el.innerHTML = `<div class="stack">
    ${B.move ? `<div class="notice plain">${icon('info')}<span>Horário atual: ${date.near(dayOf(B.move.start))}, ${timeOf(B.move.start)}. Ele continua seu até você confirmar a troca, e o valor e a duração combinados não mudam.</span></div>` : ''}
    ${unverified ? `<div class="notice plain">${icon('info')}<span class="grow">Você pode agendar normalmente. A agenda externa de quem atende não respondeu agora; se houver algum conflito, o estabelecimento fala com você.</span></div>` : ''}
    <div class="days" role="group" aria-label="Dias">${days.map((d) => { const n = d.slots.filter(isFree).length; return `<button class="day" data-day="${d.date}" aria-pressed="${d.date === B.day}" ${d.closed ? 'disabled' : ''} aria-label="${date.long(d.date)}, ${d.closed ? 'fechado' : n ? `${n} horários` : 'sem horários'}"><small>${date.wd(d.date)}</small><b>${date.num(d.date)}</b><small>${d.closed ? 'Fechado' : n ? date.mon(d.date) : d.slots.length ? 'Lotado' : 'Sem vaga'}</small></button>`; }).join('')}</div>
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
  const long = duration(B.hold ? (B.hold.end - B.hold.start) / 60000 : B.move?.duration || s.duration);
  const when = B.start ? `${date.near(dayOf(B.start))}, ${timeOf(B.start)}` : null, who = p?.name || 'Qualquer disponível';
  const button = B.step === 3 ? `<button class="btn primary" data-take ${B.start ? '' : 'disabled'}>Continuar</button>` : `<button class="btn primary" type="submit" form="confirm">${B.move ? 'Confirmar troca' : 'Confirmar'}</button>`;
  const side = $('#side'), bar = $('#bar');
  if (!side) return;
  side.innerHTML = `<h2>Resumo</h2><dl class="kv"><div><dt>Serviço</dt><dd>${esc(s.name)}</dd></div><div><dt>Duração</dt><dd>${long}</dd></div><div><dt>Profissional</dt><dd>${esc(who)}</dd></div><div><dt>Quando</dt><dd>${when || 'Escolha o horário'}</dd></div><div><dt>Valor</dt><dd>${priceLabel(price)}</dd></div></dl>${button.replace('btn primary', 'btn primary block')}`;
  bar.innerHTML = `<div class="grow"><span class="strong">${when || esc(s.name)}</span><span class="small muted">${priceLabel(price)} · ${long}${p ? ` · ${esc(first(p.name))}` : ''}</span></div>${button}`;
  $$('[data-take]').forEach((b) => { b.onclick = () => busy(b, take); });
}

/** Trava o horário escolhido. Sem login, pede para entrar e retoma daqui. */
async function take() {
  if (!S.me) { store.set('resume', true); hooks.login({ title: 'Entre para confirmar', text: 'Seu horário continua escolhido.', next: '#/agendar' }); return; }
  const s = service(B.serviceId);
  try {
    B.hold = await api('/api/holds', { method: 'POST', body: { proId: B.proId, serviceId: B.serviceId, start: B.start, ...(B.move ? { rescheduleOf: B.move.id } : { expectedPrice: s.price }), ref: S.ref } });
    forward(4);
  } catch (err) {
    if (err.code === 'login_required') { S.me = null; return take(); }
    if (['too_many', 'too_many_contact', 'too_many_origin', 'booking_blocked'].includes(err.code)) { hooks.talk(err.message); return; }
    fail(err);
    if (err.code === 'price_changed') { s.price = err.data.price; summary(); }
    if (err.code === 'unavailable') await loadCatalog().catch(() => {}); // o cadastro mudou: mostra o atual
    if (['slot_taken', 'unavailable'].includes(err.code)) { B.start = null; B.avail = null; save(); draw(); }
  }
}

/* ── Etapa 4 ── */
function stepConfirm(el) {
  const s = service(B.serviceId), h = B.hold, p = pro(h.proId), day = dayOf(h.start), f = B.form || {};
  const name = f.name ?? S.me.name, phone = f.phone ?? S.me.phone, must = !B.move && S.cat.settings.requirePhone, reach = phone || (!must && S.me.guest && S.me.email), known = !B.form && name && reach; // já conhecido: confirma com um toque
  const menu = B.move ? [] : S.cat.products.filter((x) => x.withBooking);
  B.items = B.items.map((i) => ({ ...i, ...menu.find((x) => x.id === i.id && x.price === i.price) })).filter((i) => menu.some((x) => x.id === i.id && x.price === i.price)); // rascunho antigo: só o que continua igual
  el.innerHTML = `<div class="stack narrow" style="margin-inline:0">
    <div class="countdown" id="count" role="timer">${icon('timer')}<span>Reservado para você por</span><b></b></div>
    <div class="when"><div class="cal"><small>${date.wd(day)}</small><b>${date.num(day)}</b><small>${date.mon(day)}</small></div><div class="grow"><p class="strong">${esc(s.name)}</p><p class="small soft">${timeOf(h.start)} às ${timeOf(h.end)}${p ? ` · ${esc(p.name)}` : ''}</p><p class="small strong num">${priceLabel(h.price)}</p></div></div>
    ${known && !phone ? `<div class="notice warn">${icon('whatsapp')}<div class="grow stack tight"><p class="small">Sem WhatsApp, a equipe pode não conseguir avisar você se precisar desmarcar ou remarcar.</p><div><button type="button" class="btn" data-give>Informar WhatsApp</button></div></div></div>` : ''}
    <form class="form" id="confirm" novalidate>
      <details class="who" ${known ? '' : 'open'}><summary ${known ? '' : 'hidden'}><span class="grow"><span class="small muted">Seus dados</span><span>${esc(name)}, ${esc(reach)}</span></span><span class="link">Alterar</span></summary><div class="form">
      ${B.move ? '' : field('name', 'Nome', { value: name, attrs: 'autocomplete="name" maxlength="120"' })}
      ${field('phone', 'WhatsApp', { type: 'tel', value: phone, optional: !must && !(S.me.guest && !S.me.email), attrs: 'autocomplete="tel-national" inputmode="tel" placeholder="(11) 90000-0000"', hint: 'Por ele a equipe avisa você se precisar desmarcar ou remarcar, ou se houver um imprevisto.' })}
      ${B.move ? '' : field('notes', 'Observação', { value: f.notes, optional: true, attrs: 'maxlength="1000"' })}</div></details>
      ${B.move || S.me.consent !== 'unknown' ? '' : `<div data-consent ${phone ? '' : 'hidden'}>${checkbox('consent', 'Aceito receber avisos pelo WhatsApp', f.consent, { hint: 'Você muda isso quando quiser, no perfil.' })}</div>`}
    </form>
    ${menu.length ? `<section class="card pad stack tight" id="order"><h2>Quer algo para quando chegar? <span class="muted small">(opcional)</span></h2>${orderPicker(menu, B.items)}<p class="small soft" role="status" id="order-sum">${orderSum()}</p></section>` : ''}</div>`;
  if (menu.length) bindOrder($('.order-list', el), menu, B.items, (x) => { B.items = x; save(); $('#order-sum').textContent = orderSum(); });
  const form = $('#confirm', el);
  $('[data-give]', el)?.addEventListener('click', (e) => { $('details', form).open = true; form.phone.focus(); e.currentTarget.closest('.notice').remove(); });
  form.phone.addEventListener('input', () => { form.phone.value = maskPhone(form.phone.value); const c = $('[data-consent]', form); if (c) c.hidden = !form.phone.value; });
  form.addEventListener('input', () => { B.form = Object.fromEntries(['name', 'phone', 'notes'].filter((k) => form[k]).map((k) => [k, form[k].value])); if (form.consent) B.form.consent = form.consent.checked; });
  onSubmit(form, () => confirm(form));
  tick();
  timer = setInterval(tick, 1000);
}
const orderSum = () => (B.items.length ? `Serviço ${priceLabel(B.hold.price)} + pedido ${money(orderTotal(B.items))} = ${money(B.hold.price + orderTotal(B.items))}. Você paga no local.` : 'A equipe recebe o pedido junto com o horário. Você paga no local.');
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
  const typed = form.phone.value.trim();
  if (!typed && !B.move && S.cat.settings.requirePhone) bad.phone = 'Informe seu WhatsApp, com DDD';
  else if (!typed && S.me.guest && !S.me.email) bad.phone = 'Informe um WhatsApp para contato';
  if (typed && typed.replace(/\D/g, '').length < 10) bad.phone = S.cat.settings.requirePhone ? 'Confira o número, com DDD' : 'Confira o número com DDD ou deixe em branco';
  if (Object.keys(bad).length) { $('details', form).open = true; throw invalid(bad); }
  const el = form.elements, body = { holdId: B.hold.holdId, phone: typed, ...(B.items.length && !B.move ? { items: orderBody(B.items) } : {}) };
  if (el.name) body.name = el.name.value;
  if (el.notes) body.notes = el.notes.value;
  if (el.consent) body.consent = Boolean(typed) && el.consent.checked;
  let b;
  try { b = await send(body); } catch (err) {
    if (err.fields && Object.keys(err.fields).length) { $('details', form).open = true; throw err; }
    if (err.code === 'moved') { B = blank(); store.del('draft'); go('horarios'); throw err; }
    if (err.code === 'order_changed') { await loadCatalog().catch(() => {}); save(); draw(); throw err; } // o horário continua reservado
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
    <div class="when"><div class="cal"><small>${date.wd(day)}</small><b>${date.num(day)}</b><small>${date.mon(day)}</small></div><div class="grow"><p class="strong">${date.long(day)}, ${timeOf(b.start)}</p><p class="small soft">${esc(b.serviceName)}${p ? ` com ${esc(p.name)}` : ''}</p><p class="small strong">${priceLabel(b.price)}</p>${orderTag(b.items)}</div></div>
    ${S.me.calendar.status === 'linked' ? `<p class="small soft">${icon('calendar')} O horário vai aparecer no seu Google Agenda, com aviso no celular.</p>` : `<section class="card pad stack" id="remind"><div class="stack tight"><h2>${icon('bell')} Para não esquecer</h2>
      <p class="small soft">${S.me.calendar.available ? 'Conecte o Google Agenda: seus horários entram sozinhos, mudam se você remarcar, e o celular avisa um dia e duas horas antes. É opcional.' : 'Guarde na agenda do celular: ele avisa um dia e duas horas antes.'}</p></div>
      ${S.me.calendar.available ? `<button class="btn block" data-connect>${googleLogo} Conectar Google Agenda</button><p class="small muted">Ou guarde só este horário:</p>` : ''}
      <div class="cluster"><a class="btn" href="/api/bookings/${esc(b.id)}/agenda.ics">${icon('calendar')} Agenda do celular</a>${S.me.calendar.available ? '' : `<a class="btn" target="_blank" rel="noopener" href="${esc(gcal)}">Google Agenda</a>`}</div></section>`}
    <a class="btn primary" href="#/horarios">Ver meus horários</a></div>`;
  $('[data-connect]', view)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { location.href = (await api('/api/me/calendar/connect', { method: 'POST', body: { next: '#/horarios' } })).url; } catch (err) { fail(err); } }));
  history.replaceState({ step: 1, depth: 0 }, '', '#/agendar');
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
