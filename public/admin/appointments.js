// Peças de atendimento usadas em várias telas: linha da lista, detalhe e bloqueio de horário.
import { date, dayOf, duration, esc, first, instant, priceLabel, timeOf, todayKey, waUrl } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { $, ask, busy, fail, field, invalid, onSubmit, sheet, toast } from '../shared/ui.js';
import { api, proOf, T } from './session.js';

export const STATUS = { confirmed: ['brand', 'Confirmado'], completed: ['ok', 'Realizado'], cancelled: ['', 'Cancelado'], no_show: ['warn', 'Não compareceu'] };
export const statusTag = (b) => { const open = b.status === 'confirmed' && b.end < Date.now(); const [c, l] = open ? ['warn', 'Dar baixa'] : STATUS[b.status]; return `<span class="tag ${c}">${l}</span>`; };

/** Marca curta para a grade: a situação aparece em texto, não só na cor. */
export const mark = (b) => (b.status === 'confirmed' ? (b.end < Date.now() ? ['late', 'Dar baixa'] : ['confirmed', '']) : { completed: ['completed', 'Realizado'], no_show: ['no_show', 'Faltou'], cancelled: ['cancelled', 'Cancelado'] }[b.status]);

export const row = (b, { showPro = false, showDay = false } = {}) => `<button class="row appt ${mark(b)[0]} ${b.end < Date.now() ? 'past' : ''}" data-appt="${esc(b.id)}">
  <span class="at">${timeOf(b.start)}<small>${showDay ? date.short(dayOf(b.start)) : timeOf(b.end)}</small></span>
  <span class="slot"><span class="grow"><span class="title">${esc(b.clientName)}</span><span class="small soft">${esc(b.serviceName)}${showPro ? ` · ${esc(first(proOf(b.proId)?.name))}` : ''}</span></span>${b.status === 'confirmed' && b.end > Date.now() ? '' : statusTag(b)}</span></button>`;

export const setStatus = (b, status) => api(`bookings/${b.id}`, { method: 'PATCH', body: { status } });
export const greet = (b) => waUrl(b.clientPhone, `Olá, ${first(b.clientName)}! Aqui é da ${T.cat.settings.name}.`);

/** Ações principais do atendimento conforme a situação. */
export function mainActions(b) {
  const started = b.start <= Date.now();
  if (b.status !== 'confirmed') return '';
  return started ? `<button class="btn primary" data-do="completed">${icon('check')} Concluir</button><button class="btn" data-do="no_show">Não compareceu</button>` : '';
}

/** extra: { reschedule, remind, client } — só para quem pode marcar e remarcar. Cancelar é de todos, cada um na sua agenda. */
export function detail(b, { onChange, extra = {} }) {
  const p = proOf(b.proId), day = dayOf(b.start);
  const kv = (l, v) => (v ? `<div><dt>${l}</dt><dd>${v}</dd></div>` : '');
  const s = sheet({
    title: b.clientName, sub: `${esc(b.serviceName)} · ${statusTag(b)}`,
    body: `<dl class="kv">${kv('Quando', `${date.near(day)}, ${timeOf(b.start)} às ${timeOf(b.end)}`)}${kv('Duração', duration((b.end - b.start) / 60000))}${kv('Profissional', esc(p?.name))}${kv('Valor', priceLabel(b.price))}${kv('WhatsApp', esc(b.clientPhone))}${kv('Marcado por', { site: 'Cliente, pelo aplicativo', telefone: 'Telefone', presencial: 'No local', painel: 'Equipe' }[b.channel])}</dl>
      ${b.notes ? `<div class="notice plain">${icon('note')}<span>${esc(b.notes)}</span></div>` : ''}<div id="sync" hidden></div>
      <div class="actions">${mainActions(b)}${b.clientPhone && b.status === 'confirmed' ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(greet(b))}">${icon('whatsapp')} WhatsApp</a>` : ''}
      ${extra.remind && b.status === 'confirmed' && b.start > Date.now() && b.customerId ? `<button class="btn" data-x="remind">${icon('bell')} Lembrar horário</button>` : ''}
      ${extra.reschedule && b.status === 'confirmed' ? `<button class="btn" data-x="reschedule">${icon('move')} Remarcar</button>` : ''}
      ${b.status === 'completed' || b.status === 'no_show' ? '<button class="btn" data-do="confirmed">Desfazer baixa</button>' : ''}</div>
      <div class="between">${extra.client && b.customerId ? `<a class="link" href="#/clientes/${esc(b.customerId)}">Ver cliente</a>` : '<span></span>'}${b.status === 'confirmed' ? `<button class="btn quiet danger" data-x="cancel">${icon('x')} Cancelar atendimento</button>` : ''}</div>`,
  });
  syncRow(b, $('#sync', s.el), onChange);
  s.el.addEventListener('click', (e) => {
    const d = e.target.closest('[data-do]'), x = e.target.closest('[data-x]');
    if (d) busy(d, async () => { try { await setStatus(b, d.dataset.do); s.close(true); toast({ completed: 'Atendimento concluído.', no_show: 'Falta registrada.', confirmed: 'Baixa desfeita.' }[d.dataset.do]); onChange(); } catch (err) { fail(err); } });
    if (x?.dataset.x === 'cancel') { s.close(true); cancel(b, onChange); } else if (x) extra[x.dataset.x](b, s);
  });
}

/** Google Agenda do profissional e do cliente, quando conectaram. Problema mostra a próxima tentativa e um "tentar agora". */
async function syncRow(b, box, onChange) {
  let st;
  try { st = await api(`bookings/${b.id}/sync`); } catch { return; } // informação complementar: sem ela o detalhe continua útil
  if (!box.isConnected) return;
  const line = (who, x) => x && `<p class="small ${['synced', 'pending'].includes(x.state) ? 'muted' : ''}">${who}: ${esc(x.label)}${x.nextAt ? `, por volta de ${timeOf(x.nextAt)}` : ''}</p>`;
  const lines = [line('Agenda do profissional', st.pro), line('Agenda do cliente', st.client)].filter(Boolean), stuck = [st.pro, st.client].some((x) => ['retrying', 'failed'].includes(x?.state));
  if (!lines.length) return;
  box.hidden = false;
  box.innerHTML = `<div class="notice ${stuck || [st.pro, st.client].some((x) => ['conflict', 'reconnect'].includes(x?.state)) ? 'warn' : 'plain'}">${icon('sync')}<div class="grow">${lines.join('')}</div>${stuck ? '<button class="btn" data-again>Tentar agora</button>' : ''}</div>`;
  $('[data-again]', box)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { await api(`bookings/${b.id}/sync`, { method: 'POST' }); toast('Nova tentativa em andamento.'); setTimeout(() => syncRow(b, box, onChange), 1500); } catch (err) { fail(err); } }));
}

export async function cancel(b, onChange) {
  if (!await ask({ title: 'Cancelar atendimento?', text: `${b.clientName}, ${date.near(dayOf(b.start))} às ${timeOf(b.start)}. O horário volta a ficar livre.`, yes: 'Cancelar atendimento', danger: true })) return;
  try { const r = await api(`bookings/${b.id}/cancel`, { method: 'POST', body: {} }); toast(r.waiting ? `Cancelado. ${r.waiting === 1 ? 'Há 1 cliente' : `Há ${r.waiting} clientes`} na lista de espera para este horário.` : 'Atendimento cancelado.'); onChange(); } catch (err) { fail(err); }
}

const quarter = (() => { const o = []; for (let m = 0; m < 1440; m += 15) { const t = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; o.push([t, t]); } return o; })();
export const TIMES = quarter;

export function blockSheet({ proId, day, pros, onChange }) {
  const s = sheet({
    title: 'Bloquear horário', sub: 'O período deixa de aparecer para os clientes.', form: true,
    body: `${pros.length > 1 ? field('proId', 'Colaborador', { type: 'select', options: pros.map((p) => [p.id, p.name]), value: proId || pros[0].id }) : ''}
      ${field('day', 'Data', { type: 'date', value: day < todayKey() ? todayKey() : day, attrs: `min="${todayKey()}"` })}
      <div class="cols" style="grid-template-columns:1fr 1fr">${field('from', 'Das', { type: 'select', options: quarter, value: '12:00' })}${field('to', 'Até', { type: 'select', options: quarter, value: '13:00' })}</div>${field('reason', 'Motivo', { optional: true, attrs: 'maxlength="120"' })}`,
    foot: '<button class="btn primary" type="submit">Bloquear</button>',
  });
  onSubmit(s.el, async (f) => {
    if (!f.day.value) throw invalid({ day: 'Escolha a data' });
    if (f.to.value <= f.from.value) throw invalid({ to: 'O fim precisa ser depois do início' });
    await api('blocks', { method: 'POST', body: { proId: f.proId?.value || pros[0].id, start: instant(f.day.value, f.from.value), end: instant(f.day.value, f.to.value), reason: f.reason.value } });
    s.close(true); toast('Horário bloqueado.'); onChange();
  });
}
export async function unblock(x, onChange) {
  if (!await ask({ title: 'Liberar este horário?', text: `${date.near(dayOf(x.start))}, das ${timeOf(x.start)} às ${timeOf(x.end)}${x.reason ? ` (${x.reason})` : ''}.`, yes: 'Liberar' })) return;
  try { await api(`blocks/${x.id}`, { method: 'DELETE' }); toast('Horário liberado.'); onChange(); } catch (err) { fail(err); }
}

/** Lista do dia, em ordem, com a linha "agora". */
export function dayList(data, day, opts) {
  const now = Date.now(), items = [...data.bookings.filter((b) => dayOf(b.start) === day && (opts.cancelled || b.status !== 'cancelled')).map((b) => [b.start, row(b, opts), b.end]),
    ...data.blocks.filter((x) => dayOf(x.start) === day).map((x) => [x.start, `<button class="row appt block" data-block="${esc(x.id)}"><span class="at">${timeOf(x.start)}<small>${timeOf(x.end)}</small></span><span class="slot"><span class="grow"><span class="title soft">Bloqueado</span><span class="small muted">${esc(x.reason || 'Sem motivo informado')}${opts.showPro ? ` · ${esc(first(proOf(x.proId)?.name))}` : ''}</span></span>${icon('ban')}</span></button>`, x.end])].sort((a, b) => a[0] - b[0]);
  const at = day === todayKey() ? items.findIndex(([start]) => start > now) : -2;
  const line = `<li class="now">Agora, ${timeOf(now)}</li>`;
  return items.length ? `<div class="card"><ul class="timeline">${items.map(([, h], i) => `${i === at ? line : ''}<li>${h}</li>`).join('')}${at === -1 ? line : ''}</ul></div>` : '';
}
