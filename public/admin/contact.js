// Contato manual pelo WhatsApp: sugere → a pessoa edita → abre o WhatsApp → registra o que aconteceu.
import { date, dayOf, esc } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { $, busy, fail, field, sheet, toast } from '../shared/ui.js';
import { api } from './session.js';

export async function contact({ clientId, reason = 'recovery', bookingId = null, offerId = null, serviceId = null, onDone = () => {} }) {
  let c;
  try { c = await api('crm/contacts', { method: 'POST', body: { clientId, reason, bookingId, offerId, serviceId } }); } catch (err) { fail(err); return; }
  const s = sheet({
    title: `Mensagem para ${c.client.name}`, sub: esc(c.client.phone),
    body: `${c.warning ? `<div class="notice warn">${icon('info')}<span>${esc(c.warning)}. Evite mensagens repetidas.</span></div>` : ''}
      ${c.templates.length > 1 ? field('tpl', 'Modelo', { type: 'select', options: c.templates.map((t) => [t.id, t.name]), value: c.templateId }) : ''}
      ${field('message', 'Mensagem', { type: 'textarea', value: c.message, attrs: 'rows="6" maxlength="1500"', hint: 'Edite à vontade. O envio é feito por você, no WhatsApp.' })}`,
    foot: `<a class="btn primary" id="wa" target="_blank" rel="noopener">${icon('whatsapp')} Abrir WhatsApp</a>`,
  });
  const msg = $('[name=message]', s.el), link = $('#wa', s.el), digits = c.client.phoneE164.replace(/\D/g, '');
  const sync = () => { link.href = `https://wa.me/${digits}?text=${encodeURIComponent(msg.value)}`; link.toggleAttribute('data-off', msg.value.trim().length < 2); };
  sync();
  msg.addEventListener('input', sync);
  $('[name=tpl]', s.el)?.addEventListener('change', (e) => { msg.value = c.templates.find((t) => t.id === e.target.value).message; sync(); });
  // É um link comum (o navegador não bloqueia). O registro "WhatsApp aberto" segue em paralelo.
  link.addEventListener('click', (e) => {
    if (msg.value.trim().length < 2) { e.preventDefault(); toast('Escreva a mensagem.', 'bad'); return; }
    api(`crm/contacts/${c.interactionId}/open`, { method: 'POST', body: { message: msg.value }, keepalive: true }).catch(fail);
    setTimeout(() => { s.close(true); result(c, onDone); }, 300);
  });
}

function result(c, onDone) {
  const options = [['contacted', 'Enviei a mensagem', 'check'], ['booked', 'Já agendou', 'calendar'], ['no_interest', 'Não quer voltar agora', 'x'], ['do_not_contact', 'Pediu para não receber mensagens', 'ban']];
  const s = sheet({
    title: 'Como foi o contato?', sub: `${esc(c.client.name)}. O sistema não vê a conversa: registre o que aconteceu.`,
    body: `<div class="card">${options.map(([v, l, i]) => `<button class="row" data-s="${v}">${icon(i)}<span class="grow"><span class="title">${l}</span></span></button>`).join('')}</div>`,
    foot: '<button class="btn" data-close>Não enviei</button>', onClose: onDone,
  });
  s.el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (b) busy(b, async () => { try { await api(`crm/contacts/${c.interactionId}`, { method: 'PATCH', body: { status: b.dataset.s } }); s.close(true); toast('Contato registrado.'); onDone(); } catch (err) { fail(err); } });
  });
}

/** Contato feito por telefone ou pessoalmente. */
export function registerContact(client, onDone) {
  const s = sheet({ title: 'Registrar contato', sub: `${esc(client.name)} · ${date.near(dayOf(Date.now()))}`, body: field('note', 'O que foi combinado', { type: 'textarea', optional: true, attrs: 'maxlength="500"' }), foot: '<button class="btn primary" id="ok">Registrar</button>' });
  $('#ok', s.el).onclick = (e) => busy(e.currentTarget, async () => { try { await api('crm/contacts/register', { method: 'POST', body: { clientId: client.id, note: $('[name=note]', s.el).value } }); s.close(true); toast('Contato registrado.'); onDone(); } catch (err) { fail(err); } });
}
