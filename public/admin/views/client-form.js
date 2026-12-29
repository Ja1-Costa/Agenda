// Cadastro de cliente (novo e edição).
import { maskPhone } from '../../shared/core.js';
import { $, field, onSubmit, sheet, toast } from '../../shared/ui.js';
import { api } from '../../shared/staff/session.js';

export function clientForm(c, onDone) {
  const s = sheet({
    title: c ? 'Editar cliente' : 'Novo cliente', form: true,
    body: `${field('name', 'Nome', { value: c?.name, attrs: 'autocomplete="off" maxlength="120"' })}${field('phone', 'WhatsApp', { type: 'tel', value: c?.phone, attrs: 'inputmode="tel" autocomplete="off" placeholder="(11) 90000-0000"', hint: 'Evita cadastro repetido.' })}
      ${field('consent', 'Pode receber mensagens?', { type: 'select', value: c?.doNotContact ? 'denied' : c?.consent || 'unknown', options: [['granted', 'Sim, autorizou'], ['unknown', 'Ainda não perguntamos'], ['denied', 'Não quer receber']], hint: 'Só quem autorizou recebe convite para voltar.' })}
      ${field('email', 'E-mail', { type: 'email', value: c?.email, optional: true, attrs: 'autocomplete="off"' })}${field('notes', 'Observações internas', { type: 'textarea', value: c?.notes, optional: true, attrs: 'maxlength="2000"', hint: 'Só a equipe vê.' })}`,
    foot: `<button class="btn primary" type="submit">${c ? 'Salvar' : 'Cadastrar'}</button>`,
  });
  const p = $('[name=phone]', s.el);
  p.addEventListener('input', () => { p.value = maskPhone(p.value); });
  onSubmit(s.el, async (f) => {
    const body = { name: f.name.value, phone: f.phone.value, email: f.email.value, notes: f.notes.value, consent: f.consent.value, doNotContact: f.consent.value === 'denied' };
    const r = await api(c ? `clients/${c.id}` : 'clients', { method: c ? 'PATCH' : 'POST', body });
    s.close(true); toast(c ? 'Cliente salvo.' : 'Cliente cadastrado.'); onDone(r.id || c.id);
  });
}
