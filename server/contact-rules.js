// Quando um cliente pode receber um contato COMERCIAL. Uma regra só, para todos os papéis, serviços, motivos e telas.
//
//   Preparada (10 min)  → ninguém mais prepara outra para a mesma pessoa
//   WhatsApp aberto     → não prova o envio: antes de um novo contato, alguém registra o que aconteceu (ou vence a carência)
//   Contato realizado   → carência a partir do momento do registro, no mínimo 7 dias
//
// Vale por número de WhatsApp, não só por cadastro: quem recebe a mensagem é a mesma pessoa, ainda que o cadastro esteja repetido.
// Lembrete de um horário já marcado é operacional: não passa por aqui, não reinicia e não encurta a carência.
import { db, EST } from './db.js';

const DAY = 86400_000;
export const PREPARING_MS = 10 * 60_000;
export const OPERATIONAL = new Set(['confirmation']);
export const HAPPENED = ['contacted', 'awaiting', 'interested', 'booked', 'no_interest', 'do_not_contact'];
const list = (a) => a.map((x) => `'${x}'`).join(',');
const COMMERCIAL = `i.establishment_id = ? AND i.reason NOT IN (${list([...OPERATIONAL])})`;
const keyOf = (c) => c.phone_e164 || c.id;

const when = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');

/** Lê de uma vez o que aconteceu com cada número. `only`: um cliente (dentro da transação que grava). */
export function contactHistory(only = null) {
  const who = only ? ' AND (c.id = ? OR (c.phone_e164 IS NOT NULL AND c.phone_e164 = ?))' : '', args = [EST, ...(only ? [only.id, only.phone_e164] : [])];
  const last = new Map(), open = new Map(), refused = new Set();
  for (const r of db.prepare(`SELECT c.id, c.phone_e164, MAX(COALESCE(i.contacted_at, i.created_at)) AS at FROM crm_interactions i JOIN clients c ON c.id = i.client_id WHERE ${COMMERCIAL} AND i.status IN (${list(HAPPENED)})${who} GROUP BY c.id`).all(...args)) last.set(keyOf(r), Math.max(r.at, last.get(keyOf(r)) || 0));
  for (const r of db.prepare(`SELECT c.id, c.phone_e164, i.id AS interaction, i.status, i.user_id, u.name AS user, COALESCE(i.opened_at, i.created_at) AS at FROM crm_interactions i JOIN clients c ON c.id = i.client_id LEFT JOIN users u ON u.id = i.user_id
    WHERE ${COMMERCIAL} AND i.status IN ('pending','whatsapp_opened')${who} ORDER BY i.status = 'whatsapp_opened', at`).all(...args)) open.set(keyOf(r), r); // o "aberto" prevalece sobre o "preparado"
  for (const c of db.prepare(`SELECT c.id, c.phone_e164 FROM clients c WHERE c.establishment_id = ? AND (c.do_not_contact = 1 OR c.consent = 'denied')${who}`).all(...args)) refused.add(keyOf(c));
  return { last, open, refused };
}

const BLOCKED = { ok: false, code: 'blocked', title: 'Preferência de contato do cliente', short: 'Prefere não receber contatos', why: 'Este cliente informou que não deseja receber contatos. Respeitar essa escolha ajuda a manter uma relação de confiança com o estabelecimento.' };

/**
 * @param operational  lembrete de um horário marcado: respeita a preferência da pessoa, mas não a carência
 * @param userId       quem está pedindo (a própria preparação não bloqueia a si mesma)
 * @param except       contato que está sendo aberto agora
 */
export function contactState(client, history, rules, { operational = false, userId = null, except = null, now = Date.now() } = {}) {
  const key = keyOf(client);
  if (!client.phone_e164) return { ok: false, code: 'no_phone', title: 'Sem WhatsApp cadastrado', short: 'Sem WhatsApp cadastrado', why: 'Cadastre o número do cliente para entrar em contato.' };
  if (client.do_not_contact || client.consent === 'denied' || history.refused.has(key)) return BLOCKED;
  if (operational) return { ok: true };
  if (rules.requireConsent && client.consent !== 'granted') return { ok: false, code: 'no_consent', title: 'Falta a autorização do cliente', short: 'Falta registrar a autorização', why: 'Pergunte ao cliente se ele aceita receber mensagens e registre a resposta no cadastro.' };

  const cooldown = rules.contactCooldownDays * DAY, last = history.last.get(key), until = last && last + cooldown;
  if (until > now) {
    const left = Math.ceil((until - now) / DAY);
    return {
      ok: false, code: 'resting', title: 'Cliente contatado recentemente', short: `Novo contato a partir de ${when(until)}`, lastContact: last, until, daysLeft: left,
      why: `Este cliente recebeu uma mensagem há pouco tempo. Para preservar a confiança e evitar que o atendimento seja percebido como insistência, recomendamos respeitar o tempo de resposta dele. Um novo contato comercial poderá ser realizado a partir de ${when(until)}. Contatar no momento certo é tão importante quanto realizar o contato.`,
    };
  }
  const o = history.open.get(key);
  if (o && o.interaction !== except) {
    if (o.status === 'whatsapp_opened' && o.at + cooldown > now) {
      return { ok: false, code: 'unresolved', interactionId: o.interaction, title: 'Falta registrar o último contato', short: `WhatsApp aberto em ${when(o.at)}, sem resultado`, why: `${o.user || 'Alguém da equipe'} abriu o WhatsApp deste cliente em ${when(o.at)}. Registre se a mensagem foi enviada antes de iniciar outro contato.` };
    }
    if (o.status === 'pending' && o.user_id !== userId && o.at + PREPARING_MS > now) {
      return { ok: false, code: 'in_progress', title: 'Contato em andamento', short: `${o.user || 'Alguém da equipe'} está preparando uma mensagem`, why: `${o.user || 'Alguém da equipe'} já está preparando uma mensagem para este cliente. Aguarde o resultado para não enviar duas.` };
    }
  }
  return { ok: true };
}
