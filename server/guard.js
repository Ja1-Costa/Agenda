// Proteção da agenda contra quem marca sem intenção de ir: teto por cliente, teto por conexão e bloqueio pela equipe.
// Vale só para o aplicativo do cliente. A equipe marca quantos quiser.
import { mailOf } from './auth.js';
import { config } from './config.js';
import { db, EST, getSettings, sha256 } from './db.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { formatPhone, normalizePhone } from './phone.js';
import { limit } from './ratelimit.js';

const DAY = 86400_000;
/** O endereço de rede nunca é guardado: só um código que não volta ao original fora desta instalação, e por um dia. */
const origin = (ip) => sha256(`${db.prepare("SELECT value FROM instance WHERE key = 'id'").get()?.value}:${ip}`);
const blocked = (where, x) => db.prepare(`SELECT 1 FROM clients WHERE establishment_id = ? AND booking_blocked = 1 AND ${where} = ?`).get(EST, x);
/** Quem entrou com o Google ou já foi atendido não é uma conta criada agora para encher a agenda. */
const known = (user) => user.demo || user.google_sub || db.prepare("SELECT 1 FROM bookings WHERE client_id = ? AND status = 'completed' LIMIT 1").get(user.id);

export function checkHold(ip) { if (ip) limit(`hold-ip:${ip}`, 90, 10 * 60_000); }

/** Antes de reservar e, de novo, dentro da gravação. Remarcar não passa por aqui: não ocupa um horário a mais. */
export function checkBooking(user, { ip, phone = null } = {}) {
  if (blocked('user_id', user.id) || (user.linked_client && blocked('id', user.linked_client)) || (phone && blocked('phone_e164', phone))) throw new HttpError(403, 'Não foi possível agendar pelo aplicativo. Fale com o estabelecimento.', { code: 'booking_blocked' });
  const max = getSettings(EST).maxUpcoming;
  // Mesma conta, mesmo número ou mesmo e-mail: trocar de aparelho não zera a conta. De quem já é conhecido, só conta o que é dele:
  // ninguém gasta o teto de outra pessoa digitando o contato dela
  const sure = known(user), e164 = sure ? null : phone || normalizePhone(user.phone), mail = sure ? null : mailOf(user);
  const n = max && db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE establishment_id = ? AND status = 'confirmed' AND channel = 'site' AND start > ? AND (client_id = ? OR (client_phone <> '' AND client_phone = ?) OR (client_email <> '' AND lower(client_email) = lower(?)))").get(EST, Date.now(), user.id, formatPhone(e164), mail || '').n;
  const own = max && n >= max && db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE client_id = ? AND establishment_id = ? AND status = 'confirmed' AND channel = 'site' AND start > ?").get(user.id, EST, Date.now()).n;
  if (max && n >= max && own < max) throw new HttpError(409, 'Este contato já chegou ao limite de horários marcados. Fale com o estabelecimento para marcar outro.', { code: 'too_many_contact' });
  if (max && n >= max) throw new HttpError(409, `Você já tem ${n === 1 ? '1 horário marcado' : `${n} horários marcados`}, o máximo por pessoa. Cancele um em Meus horários ou fale com o estabelecimento.`, { code: 'too_many' });
  if (!ip || sure) return;
  const made = db.prepare('SELECT COUNT(*) AS n FROM booking_origins WHERE origin = ? AND at > ?').get(origin(ip), Date.now() - DAY).n;
  if (made >= config.bookingsPerIp) {
    log.warn('security.booking_flood', { made });
    throw new HttpError(429, 'Muitos agendamentos saíram desta conexão hoje. Tente por outra rede ou fale com o estabelecimento.', { code: 'too_many_origin' });
  }
}
export function countBooking(user, ip) {
  if (!ip || known(user)) return;
  db.prepare('DELETE FROM booking_origins WHERE at < ?').run(Date.now() - DAY);
  db.prepare('INSERT INTO booking_origins (origin, at) VALUES (?,?)').run(origin(ip), Date.now());
}
