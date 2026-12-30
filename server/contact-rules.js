// Quando um cliente pode receber um contato COMERCIAL. Uma regra só, para todos os papéis, serviços, motivos e telas.
//
//   Preparada (10 min)  → ninguém mais prepara outra para a mesma pessoa
//   WhatsApp aberto     → não prova o envio: antes de um novo contato, alguém registra o que aconteceu (ou vence a carência)
//   Contato realizado   → carência a partir do momento do registro, no mínimo 7 dias
//
// Vale por número de WhatsApp E por cadastro: quem recebe a mensagem é a mesma pessoa, ainda que o cadastro mude ou se repita.
// Lembrete de um horário já marcado é operacional: não passa por aqui, não reinicia e não encurta a carência.
import { db, EST } from './db.js';

const DAY = 86400_000;
export const PREPARING_MS = 10 * 60_000;
export const OPERATIONAL = new Set(['confirmation']);
export const HAPPENED = ['contacted', 'awaiting', 'interested', 'booked', 'no_interest', 'do_not_contact'];
const list = (a) => a.map((x) => `'${x}'`).join(',');
const COMMERCIAL = `i.establishment_id = ? AND i.reason NOT IN (${list([...OPERATIONAL])})`;

const when = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');

/**
 * O que já aconteceu, por cadastro E pelo número gravado em cada contato. Trocar o telefone, juntar ou refazer um cadastro não
 * apaga nada: vale o mais restritivo entre a pessoa e o número. `only`: um cliente (dentro da transação que grava).
 */
export function contactHistory(only = null) {
  const who = only ? ' AND (i.client_id = ? OR (i.phone_e164 IS NOT NULL AND i.phone_e164 = ?))' : '', args = [EST, ...(only ? [only.id, only.phone_e164] : [])];
  const h = { last: new Map(), opened: new Map(), preparing: new Map(), refused: new Set(db.prepare('SELECT phone_e164 AS p FROM contact_refusals').all().map((r) => r.p)) };
  const keep = (map, r, value) => { for (const k of [r.client_id, r.phone_e164]) if (k && !(map.get(k)?.at >= value.at)) map.set(k, value); };
  for (const r of db.prepare(`SELECT i.client_id, i.phone_e164, MAX(COALESCE(i.contacted_at, i.created_at)) AS at FROM crm_interactions i WHERE ${COMMERCIAL} AND i.status IN (${list(HAPPENED)})${who} GROUP BY i.client_id, i.phone_e164`).all(...args)) keep(h.last, r, { at: r.at });
  for (const r of db.prepare('SELECT phone_e164, at FROM contact_carry').all()) keep(h.last, r, { at: r.at }); // veio do banco anterior, em uma restauração
  for (const r of db.prepare(`SELECT i.client_id, i.phone_e164, i.id AS interaction, i.status, i.user_id, u.name AS user, COALESCE(i.opened_at, i.created_at) AS at FROM crm_interactions i LEFT JOIN users u ON u.id = i.user_id
    WHERE ${COMMERCIAL} AND i.status IN ('pending','whatsapp_opened')${who}`).all(...args)) keep(r.status === 'pending' ? h.preparing : h.opened, r, r);
  for (const c of db.prepare("SELECT phone_e164 AS p FROM clients WHERE establishment_id = ? AND phone_e164 IS NOT NULL AND (do_not_contact = 1 OR consent = 'denied')").all(EST)) h.refused.add(c.p);
  return h;
}
const latest = (map, c) => [map.get(c.id), map.get(c.phone_e164)].filter(Boolean).sort((a, b) => b.at - a.at)[0];

/* Recusas por número */
export const rememberRefusal = (e164) => { if (e164) db.prepare('INSERT OR REPLACE INTO contact_refusals (phone_e164, at) VALUES (?,?)').run(e164, Date.now()); };
export const forgetRefusal = (e164) => { if (e164) db.prepare('DELETE FROM contact_refusals WHERE phone_e164 = ?').run(e164); };
export const hasRefused = (e164) => Boolean(e164 && db.prepare('SELECT 1 FROM contact_refusals WHERE phone_e164 = ?').get(e164));

const BLOCKED = { ok: false, code: 'blocked', title: 'Preferência de contato do cliente', short: 'Prefere não receber contatos', why: 'Este cliente informou que não deseja receber contatos. Respeitar essa escolha ajuda a manter uma relação de confiança com o estabelecimento.' };

/**
 * @param operational  lembrete de um horário marcado: respeita a preferência da pessoa, mas não a carência
 * @param userId       quem está pedindo (a própria preparação não bloqueia a si mesma)
 * @param except       contato que está sendo aberto agora
 */
export function contactState(client, history, rules, { operational = false, userId = null, except = null, now = Date.now() } = {}) {
  if (!client.phone_e164) return { ok: false, code: 'no_phone', title: 'Sem WhatsApp cadastrado', short: 'Sem WhatsApp cadastrado', why: 'Cadastre o número do cliente para entrar em contato.' };
  if (client.do_not_contact || client.consent === 'denied' || history.refused.has(client.phone_e164)) return BLOCKED;
  if (operational) return { ok: true };
  if (rules.requireConsent && client.consent !== 'granted') return { ok: false, code: 'no_consent', title: 'Falta a autorização do cliente', short: 'Falta registrar a autorização', why: 'Pergunte ao cliente se ele aceita receber mensagens e registre a resposta no cadastro.' };

  const cooldown = rules.contactCooldownDays * DAY, last = latest(history.last, client)?.at, until = last && last + cooldown;
  if (until > now) {
    const left = Math.ceil((until - now) / DAY);
    return {
      ok: false, code: 'resting', title: 'Cliente contatado recentemente', short: `Novo contato a partir de ${when(until)}`, lastContact: last, until, daysLeft: left,
      why: `Este cliente recebeu uma mensagem há pouco tempo. Para preservar a confiança e evitar que o atendimento seja percebido como insistência, recomendamos respeitar o tempo de resposta dele. Um novo contato comercial poderá ser realizado a partir de ${when(until)}. Contatar no momento certo é tão importante quanto realizar o contato.`,
    };
  }
  // Aberto há mais tempo que a carência: vence sozinho, e não esconde quem está preparando agora
  const o = latest(history.opened, client), p = latest(history.preparing, client);
  if (o && o.interaction !== except && o.at + cooldown > now) {
    return { ok: false, code: 'unresolved', interactionId: o.interaction, title: 'Falta registrar o último contato', short: `WhatsApp aberto em ${when(o.at)}, sem resultado`, why: `${o.user || 'Alguém da equipe'} abriu o WhatsApp deste cliente em ${when(o.at)}. Registre se a mensagem foi enviada antes de iniciar outro contato.` };
  }
  if (p && p.interaction !== except && p.user_id !== userId && p.at + PREPARING_MS > now) {
    return { ok: false, code: 'in_progress', title: 'Contato em andamento', short: `${p.user || 'Alguém da equipe'} está preparando uma mensagem`, why: `${p.user || 'Alguém da equipe'} já está preparando uma mensagem para este cliente. Aguarde o resultado para não enviar duas.` };
  }
  return { ok: true };
}
