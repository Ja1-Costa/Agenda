// Exclusão dos dados de um cliente, pedida por ele (Perfil) ou pela equipe a pedido dele. O atendimento fica, sem identificação,
// para o financeiro continuar certo. De quem recusou mensagens, guarda-se só o número na lista de recusas, para respeitar a recusa.
import { audit } from './audit.js';
import { cancelQuietly } from './booking.js';
import { sharedWith } from './clients.js';
import { rememberRefusal } from './contact-rules.js';
import { db, EST, tx } from './db.js';
import { broadcast } from './events.js';
import { disconnectCalendar } from './google.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { destroySession, revokeSessions } from './sessions.js';

/** `client`: cadastro que sai inteiro (ou null). `users`: acessos que saem. `mine`: atendimentos que perdem a identificação. */
async function erase({ client, users, mine, actorId }) {
  for (const b of mine) if (b.status === 'confirmed' && b.start > Date.now()) cancelQuietly(b, actorId);
  const staff = new Set(users.filter((u) => db.prepare('SELECT 1 FROM staff WHERE user_id = ?').get(u.id)).map((u) => u.id));
  for (const u of users) if (!staff.has(u.id)) await disconnectCalendar(u);
  tx(() => {
    const clean = db.prepare("UPDATE bookings SET client_name = 'Cliente excluído', client_phone = NULL, client_email = NULL, notes = '', placement = NULL, size = NULL, cancel_reason = NULL, client_id = NULL, customer_id = NULL WHERE id = ?");
    for (const b of mine) clean.run(b.id);
    if (client) {
      if ((client.do_not_contact || client.consent === 'denied') && client.phone_e164) rememberRefusal(client.phone_e164);
      db.prepare('DELETE FROM tracking_links WHERE client_id = ?').run(client.id);
      db.prepare('DELETE FROM clients WHERE id = ?').run(client.id); // lista de espera e contatos saem junto
      db.prepare('UPDATE users SET linked_client = NULL WHERE linked_client = ?').run(client.id);
    }
    for (const u of users) {
      db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(u.id);
      db.prepare('DELETE FROM holds WHERE user_id = ?').run(u.id);
      if (staff.has(u.id)) { db.prepare("DELETE FROM credentials WHERE user_id = ? AND area = 'site'").run(u.id); db.prepare('UPDATE users SET phone = NULL WHERE id = ?').run(u.id); } // a conta da equipe continua
      else db.prepare('DELETE FROM users WHERE id = ?').run(u.id); // um cadastro que fica perde só a ligação com este acesso
    }
  });
  broadcast({ type: 'bookings' });
}

export async function eraseOwn(req, res, user) {
  if (user.demo) throw new HttpError(400, 'Contas de demonstração não são excluídas.');
  const client = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, user.id);
  // O cadastro tem visitas de outros acessos com o mesmo contato? Sai só o que é deste: o contato digitado não prova que o resto é dele
  const others = client && sharedWith(client, user.id) && (user.guest || db.prepare('SELECT 1 FROM users WHERE linked_client = ?').get(client.id)), whole = client && !others;
  const kept = Boolean(others || (user.linked_client && db.prepare('SELECT 1 FROM clients WHERE id = ?').get(user.linked_client)));
  await erase({ client: whole ? client : null, users: [user], mine: db.prepare('SELECT * FROM bookings WHERE establishment_id = ? AND (client_id = ? OR customer_id = ?)').all(EST, user.id, whole ? client.id : ''), actorId: user.id });
  audit(null, 'client.erased_self');
  destroySession(req, res, 'site');
  return { ok: true, kept };
}
export async function eraseClient(ctx, id) {
  requirePerm(ctx, 'clients.merge');
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!client) throw new HttpError(404, 'Cliente não encontrado');
  const mine = db.prepare('SELECT * FROM bookings WHERE establishment_id = ? AND customer_id = ?').all(EST, id);
  const users = db.prepare('SELECT * FROM users WHERE id = ? OR (guest = 1 AND linked_client = ?)').all(client.user_id || '', id);
  if (users.some((u) => u.demo)) throw new HttpError(400, 'Contas de demonstração não são excluídas.');
  for (const u of users) revokeSessions({ userId: u.id, kind: 'site' });
  await erase({ client, users, mine, actorId: ctx.user.id });
  audit(ctx, 'client.erased');
  return { ok: true };
}
