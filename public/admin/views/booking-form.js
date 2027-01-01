// Novo agendamento pela equipe e remarcação. Os dois usam a mesma trava do site.
import { addDays, date, dayOf, debounce, duration, esc, maskPhone, priceLabel, timeOf, todayKey } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, $$, avatar, checkbox, decide, fail, field, invalid, onSubmit, sheet, toast } from '../../shared/ui.js';
import { api, can, proOf, svcOf, T } from '../session.js';

/** Dias + horários livres de um colaborador. Devolve o instante escolhido em get(). */
function picker(root, { service, pro, day, ignore = '' }) {
  const box = $('[data-picker]', root);
  let start = null, seq = 0;
  const load = async () => {
    const mine = ++seq;
    start = null;
    if (!service() || !pro()) { box.innerHTML = '<p class="small muted">Escolha o serviço e o colaborador para ver os horários.</p>'; return; }
    box.innerHTML = '<span class="skeleton" style="height:48px"></span>';
    let r;
    try { r = await api(`slots?${new URLSearchParams({ pro: pro(), service: service(), date: day(), ...(ignore ? { ignore } : {}) })}`); } catch (err) { if (mine === seq) box.innerHTML = `<p class="small" style="color:var(--bad)">${esc(err.message)}</p>`; return; }
    if (mine !== seq) return;
    const free = r.slots.filter((s) => s.free), now = Date.now(), next = free.filter((s) => s.start > now), past = free.filter((s) => s.start <= now);
    const list = (l) => `<div class="times">${l.map((s) => `<button type="button" class="time" data-start="${s.start}" aria-pressed="false">${s.time}</button>`).join('')}</div>`;
    // Horário que já passou só serve para registrar um atendimento feito
    const done = past.length && !ignore ? `<details><summary class="link">Registrar atendimento que já aconteceu</summary>${list(past)}</details>` : '';
    const doubt = r.unverified ? '<p class="small" style="color:var(--warn);margin-bottom:8px">O Google não respondeu: compromissos pessoais podem não aparecer aqui.</p>' : '';
    box.innerHTML = doubt + (next.length ? list(next) + done : `<p class="small muted">${r.closed ? 'Não atende neste dia.' : 'Sem horários livres neste dia.'} <button type="button" class="link" data-nextday>Ver o dia seguinte</button></p>${done}`);
  };
  box.addEventListener('click', (e) => {
    const t = e.target.closest('[data-start]');
    if (t) { start = Number(t.dataset.start); $$('.time', box).forEach((x) => x.setAttribute('aria-pressed', x === t)); $('.error', box.parentElement)?.remove(); }
    if (e.target.closest('[data-nextday]')) { const d = $('[name=day]', root); d.value = addDays(d.value, 1); load(); }
  });
  return { load, get: () => start };
}

export function newBooking({ client = null, serviceId = null, proId = null, day = null, offerId = null, onDone = () => {} } = {}) {
  const services = T.cat.services.filter((s) => s.active && T.cat.categories.find((c) => c.id === s.category_id)?.active);
  const pros = (sid) => T.cat.pros.filter((p) => p.active && p.services.includes(sid));
  const state = { client, mode: 'search', ok: {} };
  const s = sheet({
    title: 'Novo agendamento', size: 'full wide', form: true,
    body: `<div class="field" data-field="client"><span class="label">Cliente</span><div id="who"></div></div>
      <div class="cols">${field('serviceId', 'Serviço', { type: 'select', options: [['', 'Escolha…'], ...services.map((x) => [x.id, `${x.name} · ${priceLabel(x.price)}`])], value: services.some((x) => x.id === serviceId) ? serviceId : '' })}${field('proId', 'Colaborador', { type: 'select', options: [['', 'Escolha o serviço primeiro']], value: '' })}</div>
      ${field('day', 'Data', { type: 'date', value: day || todayKey(), attrs: `min="${addDays(todayKey(), -7)}"` })}
      <div class="field" data-field="start"><span class="label">Horário</span><div data-picker></div></div>
      ${field('notes', 'Observação', { optional: true, attrs: 'maxlength="1000"' })}`,
    foot: '<button class="btn primary" type="submit">Agendar</button>',
  });
  const f = $('form', s.el).elements, who = $('#who', s.el);
  const times = picker(s.el, { service: () => f.serviceId.value, pro: () => f.proId.value, day: () => f.day.value || todayKey() });
  const fillPros = (keep) => { const list = pros(f.serviceId.value); f.proId.innerHTML = list.length ? list.map((p) => `<option value="${esc(p.id)}" ${p.id === keep ? 'selected' : ''}>${esc(p.name)}</option>`).join('') : `<option value="">${f.serviceId.value ? 'Ninguém realiza este serviço' : 'Escolha o serviço primeiro'}</option>`; };

  const drawClient = () => {
    $('.error', who.parentElement)?.remove();
    if (state.client) who.innerHTML = `<div class="card row" style="border-bottom:1px solid var(--line)">${avatar(state.client)}<span class="grow"><span class="title">${esc(state.client.name)}</span><span class="small muted">${esc(state.client.phone || 'Sem WhatsApp')}</span></span><button type="button" class="btn quiet" data-swap>Trocar</button></div>`;
    else if (state.mode === 'new') who.innerHTML = `<div class="stack">${field('name', 'Nome', { attrs: 'autocomplete="off" maxlength="120"', value: state.typed || '' })}${field('phone', 'WhatsApp', { type: 'tel', optional: true, attrs: 'inputmode="tel" autocomplete="off" placeholder="(11) 90000-0000"' })}${checkbox('consent', 'Autorizou receber mensagens')}<button type="button" class="link" data-search>Buscar cliente cadastrado</button></div>`;
    else who.innerHTML = `<div class="stack tight"><div class="search">${icon('search')}<input class="input" id="q" type="search" placeholder="Nome ou WhatsApp" autocomplete="off" aria-label="Buscar cliente" /></div><div id="found"></div><button type="button" class="btn" data-new>${icon('user-plus')} Cliente novo</button></div>`;
    $('[name=phone]', who)?.addEventListener('input', (e) => { e.target.value = maskPhone(e.target.value); });
    $('#q', who)?.addEventListener('input', find);
    $('#q', who)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  };
  const find = debounce(async () => {
    const q = $('#q', who)?.value.trim(), box = $('#found', who);
    if (!box) return;
    if (q.length < 2) { box.innerHTML = ''; return; }
    let list;
    try { list = (await api(`clients?${new URLSearchParams({ q, limit: 5 })}`)).clients; } catch (err) { fail(err); return; }
    if (!box.isConnected) return;
    state.found = list; state.typed = /\d/.test(q) ? '' : q;
    box.innerHTML = list.length ? `<div class="card">${list.map((c) => `<button type="button" class="row" data-pick="${esc(c.id)}">${avatar(c, 'sm')}<span class="grow"><span class="title">${esc(c.name)}</span><span class="small muted">${esc(c.phone)}</span></span></button>`).join('')}</div>` : '<p class="small muted">Nenhum cliente encontrado.</p>';
  }, 250);
  who.addEventListener('click', (e) => {
    const p = e.target.closest('[data-pick]');
    if (p) state.client = state.found.find((c) => c.id === p.dataset.pick);
    else if (e.target.closest('[data-swap]')) { state.client = null; state.mode = 'search'; } else if (e.target.closest('[data-new]')) state.mode = 'new'; else if (e.target.closest('[data-search]')) state.mode = 'search'; else return;
    drawClient();
    $('input', who)?.focus();
  });
  f.serviceId.addEventListener('change', () => { fillPros(f.proId.value); times.load(); });
  f.proId.addEventListener('change', times.load);
  f.day.addEventListener('change', times.load);
  drawClient(); fillPros(proId); times.load();

  onSubmit(s.el, async (x) => {
    const bad = {};
    if (!state.client && state.mode === 'search') bad.client = 'Escolha um cliente ou cadastre um novo';
    if (!x.serviceId.value) bad.serviceId = 'Escolha o serviço';
    if (!times.get()) bad.start = 'Escolha um horário';
    if (Object.keys(bad).length) throw invalid(bad);
    const body = { proId: x.proId.value, serviceId: x.serviceId.value, start: times.get(), notes: x.notes.value, channel: 'painel', offerId };
    if (state.client) body.clientId = state.client.id; else Object.assign(body, { name: x.name.value, phone: x.phone.value, consent: x.consent.checked });
    let b;
    // Cada "mesmo assim" vale só para o que foi mostrado: outro horário ou outra pessoa pergunta de novo
    const about = { skipExternal: [body.proId, body.serviceId, body.start].join('|'), newClient: [body.name, body.phone].join('|') };
    for (const k of Object.keys(about)) if (state.ok[k] === about[k]) body[k] = true;
    const add = (x) => { if (x.clientId) { state.client = err0.find((c) => c.id === x.clientId); drawClient(); } else for (const k of Object.keys(x)) state.ok[k] = about[k]; };
    let err0 = [];
    try { b = await api('bookings', { method: 'POST', body }); } catch (err) {
      if (['slot_taken', 'unavailable'].includes(err.code)) times.load();
      if (err.code === 'external_unknown') { decide(s.form, err.message, [['Agendar mesmo assim', { skipExternal: true }]], add); return; }
      if (err.code === 'phone_exists') { err0 = err.data.clients.map((c) => ({ ...c, phone: x.phone.value })); decide(s.form, `${err.message} Para quem é o horário?`, [...err0.map((c) => [`${c.name}${c.hasAccount ? ' (verá no aplicativo)' : ''}`, { clientId: c.id }]), [`${x.name.value.trim()} (outra pessoa)`, { newClient: true }]], add); return; }
      throw err;
    }
    s.close(true); toast(`Agendado: ${b.clientName}, ${date.near(dayOf(b.start))} às ${timeOf(b.start)}.`); onDone(b);
  });
}

export function reschedule(b, onDone) {
  const sv = svcOf(b.serviceId), list = T.cat.pros.filter((p) => p.id === b.proId || (can('agenda.all') && p.active && p.services.includes(b.serviceId)));
  const s = sheet({
    title: 'Remarcar', sub: `${esc(b.clientName)} · ${esc(b.serviceName)} (${duration((b.end - b.start) / 60000)}). Atual: ${date.near(dayOf(b.start))}, ${timeOf(b.start)}. O valor e a duração combinados não mudam.`, form: true,
    body: `<div class="cols">${field('proId', 'Colaborador', { type: 'select', options: list.map((p) => [p.id, p.name]), value: b.proId })}${field('day', 'Nova data', { type: 'date', value: dayOf(b.start) < todayKey() ? todayKey() : dayOf(b.start), attrs: `min="${todayKey()}"` })}</div><div class="field" data-field="start"><span class="label">Novo horário</span><div data-picker></div></div>`,
    foot: '<button class="btn primary" type="submit">Remarcar</button>',
  });
  const f = $('form', s.el).elements;
  const times = picker(s.el, { service: () => sv?.id || b.serviceId, pro: () => f.proId.value, day: () => f.day.value || todayKey(), ignore: b.id });
  f.proId.addEventListener('change', times.load); f.day.addEventListener('change', times.load);
  times.load();
  let skipExternal = false;
  onSubmit(s.el, async (x) => {
    if (!times.get()) throw invalid({ start: 'Escolha um horário' });
    let r;
    const extra = skipExternal ? { skipExternal } : {};
    skipExternal = false;
    try { r = await api(`bookings/${b.id}/reschedule`, { method: 'POST', body: { proId: x.proId.value, start: times.get(), ...extra } }); } catch (err) {
      if (err.code === 'external_unknown') { decide(s.form, err.message, [['Remarcar mesmo assim', true]], (y) => { skipExternal = y; }); return; }
      if (['slot_taken', 'unavailable'].includes(err.code)) times.load();
      throw err;
    }
    s.close(true); toast(`Remarcado: ${proOf(r.proId)?.name}, ${date.near(dayOf(r.start))} às ${timeOf(r.start)}.`); onDone();
  });
}
