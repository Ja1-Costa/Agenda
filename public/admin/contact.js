// Contato manual pelo WhatsApp: sugere → a pessoa edita → o servidor confere e libera → abre o WhatsApp → registra o que aconteceu.
import { date, dayOf, esc, plural, timeOf } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { $, busy, fail, field, sheet, toast } from '../shared/ui.js';
import { api } from './session.js';

const full = (ms) => `${date.full(dayOf(ms))} às ${timeOf(ms)}`;

/** Por que este cliente não pode ser contatado agora. `c`: situação vinda do servidor (ou o erro de uma tentativa). */
export function explain(c) {
  const kv = (l, v) => `<div><dt>${l}</dt><dd>${v}</dd></div>`;
  sheet({
    title: c.title || 'Contato indisponível', body: `<p>${esc(c.why || c.message)}</p>${c.until ? `<dl class="kv">${kv('Último contato', full(c.lastContact))}${kv('Faltam', plural(c.daysLeft, 'dia'))}${kv('Disponível a partir de', full(c.until))}</dl>` : ''}`,
    foot: '<button class="btn primary" data-close>Entendi</button>',
  });
}
const RULES = ['resting', 'blocked', 'in_progress', 'no_consent', 'no_phone'];
/** Erro de contato: regra vira explicação; contato sem resultado abre o registro; o resto é aviso comum. */
function refuse(err, onDone) {
  if (err.code === 'unresolved') return result({ interactionId: err.data.interactionId, client: { name: '' }, why: err.message }, onDone);
  if (RULES.includes(err.code)) return explain({ ...err.data, why: err.message });
  return fail(err);
}

/** Botão e explicação de contato, iguais em todas as telas. `attrs` vai no botão quando o contato é possível. */
export function contactButton(c, attrs, { label = 'Chamar', name = '' } = {}) {
  const who = name ? ` ${esc(name)}` : '';
  if (c.ok) return `<button class="btn wa" ${attrs} aria-label="${label}${who} no WhatsApp">${icon('whatsapp')}<span>${label}</span></button>`;
  if (c.code === 'unresolved') return `<button class="btn" data-result="${esc(c.interactionId)}" aria-label="Registrar resultado do contato com${who}">Registrar resultado</button>`;
  return `<button class="btn wa" disabled aria-label="${label}${who}: indisponível">${icon('whatsapp')}<span>${label}</span></button>`;
}
export const contactNote = (c) => (c.ok || ['no_consent', 'no_phone'].includes(c.code) ? '' : `<span class="xs muted">${esc(c.short)}${c.code === 'unresolved' ? '' : ' <button type="button" class="link tiny" data-why>Por quê?</button>'}</span>`);

export async function contact({ clientId, reason = 'recovery', bookingId = null, offerId = null, serviceId = null, onDone = () => {} }) {
  let c;
  try { c = await api('crm/contacts', { method: 'POST', body: { clientId, reason, bookingId, offerId, serviceId } }); } catch (err) { refuse(err, onDone); return; }
  const s = sheet({
    title: `${c.operational ? 'Lembrete' : 'Mensagem'} para ${c.client.name}`, sub: esc(c.client.phone),
    body: `${c.templates.length > 1 ? field('tpl', 'Modelo', { type: 'select', options: c.templates.map((t) => [t.id, t.name]), value: c.templateId }) : ''}
      ${field('message', 'Mensagem', { type: 'textarea', value: c.message, attrs: 'rows="6" maxlength="1500"', hint: c.operational ? 'Lembrete de um horário já marcado. O envio é feito por você, no WhatsApp.' : 'Edite à vontade. O envio é feito por você, no WhatsApp.' })}<div id="manual"></div>`,
    foot: `<button class="btn primary" id="wa">${icon('whatsapp')} Abrir WhatsApp</button>`,
  });
  const msg = $('[name=message]', s.el);
  $('[name=tpl]', s.el)?.addEventListener('change', (e) => { msg.value = c.templates.find((t) => t.id === e.target.value).message; });
  $('#wa', s.el).addEventListener('click', (e) => {
    if (msg.value.trim().length < 2) { toast('Escreva a mensagem.', 'bad'); return; }
    // A janela abre no toque (senão o navegador bloqueia) e só vai para o WhatsApp depois que o servidor confere tudo de novo
    const win = window.open('about:blank', '_blank');
    busy(e.currentTarget, async () => {
      let r;
      try { r = await api(`crm/contacts/${c.interactionId}/open`, { method: 'POST', body: { message: msg.value } }); } catch (err) { win?.close(); s.close(true); refuse(err, onDone); onDone(); return; }
      if (win) { win.opener = null; win.location.href = r.url; s.close(true); result(c, onDone); return; }
      $('#manual', s.el).innerHTML = `<div class="notice plain">${icon('info')}<span class="grow">O navegador não abriu a nova janela.</span><a class="btn" target="_blank" rel="noopener" href="${esc(r.url)}">Abrir conversa</a></div>`;
      $('#manual a', s.el).addEventListener('click', () => setTimeout(() => { s.close(true); result(c, onDone); }, 300));
    });
  });
}

const RESULTS = [['contacted', 'Enviei a mensagem', 'check'], ['awaiting', 'Enviei e aguardo resposta', 'clock'], ['interested', 'Tem interesse', 'bell'], ['booked', 'Já agendou', 'calendar'], ['no_interest', 'Não quer voltar agora', 'x'], ['do_not_contact', 'Pediu para não receber mensagens', 'ban']];
/** O sistema não vê a conversa: a pessoa conta o que aconteceu. Sem registro, ninguém inicia outro contato. */
export function result(c, onDone) {
  const row = ([v, l, i]) => `<button class="row" data-s="${v}">${icon(i)}<span class="grow"><span class="title">${l}</span></span></button>`;
  const s = sheet({
    title: 'Como foi o contato?', sub: `${c.client.name ? `${esc(c.client.name)}. ` : ''}${esc(c.why || 'O sistema não vê a conversa: registre o que aconteceu.')}`,
    body: `<div class="card">${RESULTS.map(row).join('')}</div>`, foot: '<button class="btn" data-s="not_sent">Não enviei</button>', onClose: onDone,
  });
  s.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (b) busy(b, async () => { try { await api(`crm/contacts/${c.interactionId}`, { method: 'PATCH', body: { status: b.dataset.s } }); s.close(true); toast(b.dataset.s === 'not_sent' ? 'Certo, nada foi enviado.' : 'Contato registrado.'); onDone(); } catch (err) { fail(err); } });
  });
}
/** Liga os botões "Por quê?" e "Registrar resultado" de uma lista. find(id do cliente ou da oferta) → situação de contato. */
export function bindContactNotes(box, find, onDone) {
  box.addEventListener('click', (e) => {
    const w = e.target.closest('[data-why]'), r = e.target.closest('[data-result]');
    if (w) explain(find(w));
    if (r) { const c = find(r); result({ interactionId: r.dataset.result, client: { name: '' }, why: c?.why }, onDone); }
  });
}

/** Contato feito por telefone ou pessoalmente. */
export function registerContact(client, onDone) {
  const s = sheet({ title: 'Registrar contato', sub: `${esc(client.name)} · ${date.near(dayOf(Date.now()))}`, body: field('note', 'O que foi combinado', { type: 'textarea', optional: true, attrs: 'maxlength="500"', hint: 'Conta como contato: o próximo convite respeita o intervalo.' }), foot: '<button class="btn primary" id="ok">Registrar</button>' });
  $('#ok', s.el).onclick = (e) => busy(e.currentTarget, async () => { try { await api('crm/contacts/register', { method: 'POST', body: { clientId: client.id, note: $('[name=note]', s.el).value } }); s.close(true); toast('Contato registrado.'); onDone(); } catch (err) { fail(err); } });
}
