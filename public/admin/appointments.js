// Peças de atendimento usadas em várias telas: linha da lista, detalhe e bloqueio de horário.
import { date, dayOf, duration, esc, first, instant, money, priceLabel, timeOf, todayKey, waUrl } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { bindOrder, menuFor, orderBody, orderPicker, orderTag, orderText, orderTotal } from '../shared/order.js';
import { $, ask, busy, fail, field, invalid, onSubmit, sheet, toast } from '../shared/ui.js';
import { api, proOf, T } from './session.js';

export const STATUS = { confirmed: ['brand', 'Confirmado'], completed: ['ok', 'Realizado'], cancelled: ['', 'Cancelado'], no_show: ['warn', 'Não compareceu'] };
export const statusTag = (b) => { const open = b.status === 'confirmed' && b.end < Date.now(); const [c, l] = open ? ['warn', 'Dar baixa'] : STATUS[b.status]; return `<span class="tag ${c}">${l}</span>`; };

/** Marca curta para a grade: a situação aparece em texto, não só na cor. */
export const mark = (b) => (b.status === 'confirmed' ? (b.end < Date.now() ? ['late', 'Dar baixa'] : ['confirmed', '']) : { completed: ['completed', 'Realizado'], no_show: ['no_show', 'Faltou'], cancelled: ['cancelled', 'Cancelado'] }[b.status]);

export const row = (b, { showPro = false, showDay = false } = {}) => `<button class="row appt ${mark(b)[0]} ${b.end < Date.now() ? 'past' : ''}" data-appt="${esc(b.id)}">
  <span class="at">${timeOf(b.start)}<small>${showDay ? date.short(dayOf(b.start)) : timeOf(b.end)}</small></span>
  <span class="slot"><span class="grow"><span class="title">${esc(b.clientName)}</span><span class="small soft">${esc(b.serviceName)}${showPro ? ` · ${esc(first(proOf(b.proId)?.name))}` : ''}</span>${b.status === 'cancelled' ? '' : orderTag(b.items)}</span>${b.status === 'confirmed' && b.end > Date.now() ? '' : statusTag(b)}</span></button>`;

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
    body: `<dl class="kv">${kv('Quando', `${date.near(day)}, ${timeOf(b.start)} às ${timeOf(b.end)}`)}${kv('Duração', duration((b.end - b.start) / 60000))}${kv('Profissional', esc(p?.name))}${kv('Valor', priceLabel(b.price))}${b.items?.length ? kv('Pedido', `${esc(orderText(b.items))}${orderTotal(b.items) ? `, ${money(orderTotal(b.items))}` : ''}`) : ''}${kv('WhatsApp', esc(b.clientPhone))}${kv('Marcado por', { site: 'Cliente, pelo aplicativo', telefone: 'Telefone', presencial: 'No local', painel: 'Equipe' }[b.channel])}</dl>
      ${b.notes ? `<div class="notice plain">${icon('note')}<span>${esc(b.notes)}</span></div>` : ''}<div id="sync" hidden></div>
      <div class="actions">${mainActions(b)}${b.clientPhone && b.status === 'confirmed' ? `<a class="btn wa" target="_blank" rel="noopener" href="${esc(greet(b))}">${icon('whatsapp')} WhatsApp</a>` : ''}
      ${extra.remind && b.status === 'confirmed' && b.start > Date.now() && b.customerId ? `<button class="btn" data-x="remind">${icon('bell')} Lembrar horário</button>` : ''}
      ${extra.reschedule && b.status === 'confirmed' ? `<button class="btn" data-x="reschedule">${icon('move')} Remarcar</button>` : ''}
      ${b.status !== 'cancelled' && (b.items?.length || T.cat.orderMenu.length) ? `<button class="btn" data-order>${icon('box')} ${b.items?.length ? 'Alterar pedido' : 'Adicionar pedido'}</button>` : ''}
      ${b.status === 'completed' || b.status === 'no_show' ? '<button class="btn" data-do="confirmed">Desfazer baixa</button>' : ''}</div>
      <div class="between">${extra.client && b.customerId ? `<a class="link" href="#/clientes/${esc(b.customerId)}">Ver cliente</a>` : '<span></span>'}${b.status === 'confirmed' ? `<button class="btn quiet danger" data-x="cancel">${icon('x')} Cancelar atendimento</button>` : ''}</div>`,
  });
  syncRow(b, $('#sync', s.el), onChange);
  s.el.addEventListener('click', (e) => {
    const d = e.target.closest('[data-do]'), x = e.target.closest('[data-x]');
    if (d) busy(d, async () => { try { await setStatus(b, d.dataset.do); s.close(true); toast({ completed: 'Atendimento concluído.', no_show: 'Falta registrada.', confirmed: 'Baixa desfeita.' }[d.dataset.do]); onChange(); } catch (err) { fail(err); } });
    if (e.target.closest('[data-order]')) { s.close(true); editOrder(b, onChange); }
    if (x?.dataset.x === 'cancel') { s.close(true); cancel(b, onChange); } else if (x) extra[x.dataset.x](b, s);
  });
}

function editOrder(b, onChange) {
  const menu = menuFor(T.cat.orderMenu, b.items); let items = b.items || [];
  const s = sheet({ title: `Pedido de ${first(b.clientName)}`, sub: 'Pago no local. Não entra no faturamento nem na comissão.', form: true, body: orderPicker(menu, items), foot: '<button class="btn primary" type="submit">Salvar pedido</button>' });
  bindOrder($('.order-list', s.el), menu, items, (x) => { items = x; });
  onSubmit(s.el, async () => { await api(`bookings/${b.id}/order`, { method: 'PUT', body: { items: orderBody(items) } }); s.close(true); toast('Pedido salvo.'); onChange(); });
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

export function cancel(b, onChange) {
  const s = sheet({
    title: 'Cancelar atendimento?', sub: `${esc(b.clientName)}, ${date.near(dayOf(b.start))} às ${timeOf(b.start)}. O horário volta a ficar livre e sai do Google Agenda de quem conectou.`, form: true,
    body: field('reason', 'Motivo', { optional: true, attrs: 'maxlength="200" autocomplete="off"', hint: 'O cliente vê o motivo no aplicativo e na mensagem.' }),
    foot: '<button class="btn" type="button" data-close>Voltar</button><button class="btn danger solid" type="submit" data-yes>Cancelar atendimento</button>',
  });
  onSubmit(s.el, async (f) => {
    const reason = f.reason.value.trim(), r = await api(`bookings/${b.id}/cancel`, { method: 'POST', body: { reason } });
    s.close(true); toast(r.waiting ? `Cancelado. ${r.waiting === 1 ? 'Há 1 cliente' : `Há ${r.waiting} clientes`} na lista de espera para este horário.` : 'Atendimento cancelado.');
    onChange();
    if (b.start > Date.now()) apologize(b, reason);
  });
}
/** Pedido de desculpas com convite para remarcar. Abre a conversa com o texto pronto; quem envia é a pessoa. */
export const sorryText = (b, reason) => `Oi, ${first(b.clientName)}! Aqui é da ${T.cat.settings.name}. 😊\n\nTivemos um imprevisto e precisamos cancelar o seu horário de ${b.serviceName}, ${date.long(dayOf(b.start)).toLowerCase()}, às ${timeOf(b.start)}.${reason ? ` Motivo: ${reason.replace(/[.\s]+$/, '')}.` : ''}\n\nDesculpa pelo desencontro! Queremos muito receber você. Bora escolher um novo horário? É rapidinho por aqui:\n${T.cat.siteUrl}/#/agendar\n\nSe preferir, é só responder esta mensagem que a gente encontra um horário bom para você.`;
function apologize(b, reason) {
  const phone = b.clientPhone;
  const s = sheet({
    title: phone ? `Avise ${first(b.clientName)}` : `${first(b.clientName)} ainda não sabe`, size: '',
    body: phone ? `${field('text', 'Mensagem', { type: 'textarea', value: sorryText(b, reason), attrs: 'rows="11" maxlength="1500"' })}<p class="small muted">Você pode mudar o texto. O WhatsApp abre com a mensagem pronta, e você toca em enviar.</p>`
      : `<div class="notice warn">${icon('info')}<span>Este cliente não deixou WhatsApp. O cancelamento aparece para ele no aplicativo${b.customerId ? ', mas só quando abrir' : ''}. Se tiver outro contato, avise para ele não vir à toa.</span></div>`,
    foot: phone ? `<button class="btn" data-close>Agora não</button><a class="btn wa" id="send" target="_blank" rel="noopener">${icon('whatsapp')} WhatsApp</a>` : '<button class="btn primary" data-close>Entendi</button>',
  });
  if (!phone) return;
  const text = $('[name=text]', s.el), a = $('#send', s.el), sync = () => { a.href = waUrl(phone, text.value); };
  sync(); text.addEventListener('input', sync); a.addEventListener('click', () => setTimeout(() => s.close(true), 300));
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
