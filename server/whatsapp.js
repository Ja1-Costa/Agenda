// Contato MANUAL pelo WhatsApp: só links oficiais https://wa.me/<número>?text=<mensagem>.
// Sem API, sem automação, sem leitura de conversas: quem envia é o operador, dentro do WhatsApp.
import { formatPhone } from './phone.js';

export const VARIABLES = {
  primeiro_nome: 'Primeiro nome do cliente',
  nome: 'Nome completo do cliente',
  empresa: 'Nome do estabelecimento',
  profissional: 'Nome do profissional',
  ultimo_servico: 'Último serviço realizado',
  link_agendamento: 'Link de agendamento (rastreável)',
  dias_desde_ultimo: 'Dias desde o último atendimento',
  data: 'Data do atendimento',
  hora: 'Hora do atendimento',
};

/** Substitui [variavel] pelos valores; variáveis desconhecidas ficam como estão. */
export function renderTemplate(body, vars) {
  return String(body).replace(/\[([a-z_]+)\]/g, (m, k) => (vars[k] !== undefined && vars[k] !== null && vars[k] !== '' ? String(vars[k]) : m));
}

export const missingVariables = (text) => [...new Set([...String(text).matchAll(/\[([a-z_]+)\]/g)].map((m) => m[1]).filter((k) => VARIABLES[k]))];

/** wa.me exige o número internacional só com dígitos (sem +, espaços ou zeros à esquerda). */
export function waLink(e164, message) {
  const digits = String(e164 || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) throw new Error('Telefone inválido para WhatsApp');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export { formatPhone };
