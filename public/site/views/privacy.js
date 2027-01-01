// Privacidade: o que é guardado, para quê e como pedir a exclusão. Descreve o que o sistema faz de fato.
import { esc, waUrl } from '../../shared/core.js';
import { S } from '../state.js';

export function render(el) {
  const s = S.cat.settings, { google } = S.cat.auth, reach = [s.whatsapp && `<a target="_blank" rel="noopener" href="${esc(waUrl(s.whatsapp))}">WhatsApp</a>`, s.email && `<a href="mailto:${esc(s.email)}">${esc(s.email)}</a>`, s.phone && esc(s.phone)].filter(Boolean).join(', ');
  const part = (title, items) => `<section class="card pad stack tight"><h2>${title}</h2><ul class="plain-list">${items.filter(Boolean).map((x) => `<li>${x}</li>`).join('')}</ul></section>`;
  el.innerHTML = `<div class="narrow stack" style="gap:var(--s4)"><h1>Privacidade</h1><p class="soft">${esc(s.name)} é responsável pelos seus dados e usa a plataforma TeuRitmo para organizar a agenda.</p>
    ${part('O que guardamos', ['Seu nome e o contato que você informou: WhatsApp ou e-mail.', 'Se você criou uma senha, ela fica embaralhada: ninguém consegue ler.', 'Seus horários, valores e observações.', google && 'Se você usar o Google: nome, e-mail e foto. A agenda só entra se você conectar.', 'O endereço de rede de quem está conectado, por segurança.'])}
    ${part('Para que usamos', ['Marcar, remarcar e cancelar seus horários.', 'Falar com você sobre um horário marcado.', 'Convidar você a voltar, só se você autorizar no Perfil.', 'Impedir que alguém lote a agenda.'])}
    ${part('Quem vê', ['A equipe do estabelecimento.', 'As empresas que hospedam o sistema, só para ele funcionar.', google && 'Se um profissional conectou o Google Agenda, o seu nome e WhatsApp aparecem no evento dele.', 'Não vendemos seus dados.'])}
    ${part('Suas escolhas', ['Mudar a autorização de mensagens no Perfil, quando quiser.', `Excluir seus dados ${S.me ? 'em <a href="#/perfil">Perfil</a>' : 'no Perfil'}. Eles saem do sistema na hora, e os horários futuros são cancelados. Se houver horários com o mesmo contato marcados em outro aparelho, peça ao estabelecimento para excluir tudo.`, 'Depois da exclusão, os atendimentos feitos continuam no financeiro, sem o seu nome. Cópias de segurança podem guardar os dados por mais algum tempo.', 'Se você recusou mensagens, guardamos só o número, para não chamar você de novo.', reach ? `Dúvidas, cópia ou correção dos dados: ${reach}.` : 'Dúvidas, cópia ou correção dos dados: fale com o estabelecimento.'])}</div>`;
}
