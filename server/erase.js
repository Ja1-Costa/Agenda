// Exclusão dos dados de um cliente, pedida por ele (Perfil) ou pela equipe a pedido dele. O atendimento fica, sem identificação,
// para o financeiro continuar certo. De quem recusou mensagens, guarda-se só o número na lista de recusas, para respeitar a recusa.
import { audit } from './audit.js';
import { cancelQuietly } from './booking.js';
import { rememberRefusal } from './contact-rules.js';
import { db, EST, tx } from './db.js';
import { broadcast } from './events.js';
import { disconnectCalendar } from './google.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { destroySession, revokeSessions } from './sessions.js';

async function erase(client, user, actorId) {
  const mine = db.prepare(`SELECT * FROM bookings WHERE establishment_id = ? AND (customer_id = ? OR client_id = ?)`).all(EST, client?.id ?? '', user?.id ?? '');
  for (const b of mine) if (b.status === 'confirmed' && b.start > Date.now()) cancelQuietly(b, actorId);
  const staff = user && db.prepare('SELECT 1 FROM staff WHERE user_id = ?').get(user.id);
  if (user && !staff) await disconnectCalendar(user);
  tx(() => {
    const clean = db.prepare("UPDATE bookings SET client_name = 'Cliente excluído', client_phone = NULL, client_email = NULL, notes = '', placement = NULL, size = NULL, cancel_reason = NULL, client_id = NULL, customer_id = NULL WHERE id = ?");
    for (const b of mine) clean.run(b.id);
    if (client) {
      if ((client.do_not_contact || client.consent === 'denied') && client.phone_e164) rememberRefusal(client.phone_e164);
      db.prepare('DELETE FROM tracking_links WHERE client_id = ?').run(client.id);
      db.prepare('DELETE FROM clients WHERE id = ?').run(client.id); // lista de espera e contatos saem junto
    }
    if (!user) return;
    db.prepare("DELETE FROM slot_units WHERE kind = 'hold' AND owner = ?").run(user.id);
    db.prepare('DELETE FROM holds WHERE user_id = ?').run(user.id);
    if (staff) { db.prepare("DELETE FROM credentials WHERE user_id = ? AND area = 'site'").run(user.id); db.prepare('UPDATE users SET phone = NULL WHERE id = ?').run(user.id); } // a conta da equipe continua
    else db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  });
  broadcast({ type: 'bookings' });
}

export async function eraseOwn(req, res, user) {
  if (user.demo) throw new HttpError(400, 'Contas de demonstração não são excluídas.');
  const client = db.prepare('SELECT * FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, user.id);
  await erase(client, user, user.id);
  audit(null, 'client.erased_self');
  destroySession(req, res, 'site');
  return { ok: true };
}
export async function eraseClient(ctx, id) {
  requirePerm(ctx, 'clients.merge');
  const client = db.prepare('SELECT * FROM clients WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!client) throw new HttpError(404, 'Cliente não encontrado');
  const user = client.user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(client.user_id) : null;
  if (user?.demo) throw new HttpError(400, 'Contas de demonstração não são excluídas.');
  if (user) revokeSessions({ userId: user.id, kind: 'site' });
  await erase(client, user, ctx.user.id);
  audit(ctx, 'client.erased');
  return { ok: true };
}
