// Cadastro de cliente (novo e edição).
import { maskPhone } from '../../shared/core.js';
import { $, decide, field, onSubmit, sheet, toast } from '../../shared/ui.js';
import { api } from '../session.js';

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
  const read = (f) => ({ name: f.name.value, phone: f.phone.value, email: f.email.value, notes: f.notes.value, consent: f.consent.value, doNotContact: f.consent.value === 'denied' });
  const before = read((s.el.matches('form') ? s.el : $('form', s.el)).elements);
  let shared = false;
  onSubmit(s.el, async (f) => {
    // Na edição vai só o que mudou: um campo que a tela não carregou nunca apaga o que está salvo
    const now = read(f), body = c ? Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== before[k])) : now;
    if (shared) body.shared = true;
    shared = false;
    let r;
    try { r = await api(c ? `clients/${c.id}` : 'clients', { method: c ? 'PATCH' : 'POST', body }); } catch (err) {
      if (err.code !== 'duplicate') throw err;
      decide(s.form, `${err.message} Se duas pessoas usam o mesmo número, pode ${c ? 'salvar' : 'cadastrar'} mesmo assim.`, [[c ? 'Salvar mesmo assim' : 'Cadastrar mesmo assim', true]], (x) => { shared = x; });
      return;
    }
    s.close(true); toast(c ? 'Cliente salvo.' : 'Cliente cadastrado.'); onDone(r.id || c.id);
  });
}
