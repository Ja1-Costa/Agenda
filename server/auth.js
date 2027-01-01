// Sessão do CONSUMIDOR no site público. Nunca concede acesso à área da equipe.
import { config } from './config.js';
import { db, EST, uid } from './db.js';
import { consentOf } from './clients.js';
import { HttpError } from './http-error.js';
import { clientIp, limit } from './ratelimit.js';
import { createSession, destroySession, readSession } from './sessions.js';
import { parse, v } from './validate.js';

export const siteUser = (req) => readSession(req, 'site')?.user || null;

export function finishSiteLogin(req, res, user) {
  // Liga a um cadastro feito pela equipe com o mesmo e-mail (verificado pelo Google) e ainda sem conta
  if (!user.linked_client && !db.prepare('SELECT 1 FROM clients WHERE establishment_id = ? AND user_id = ?').get(EST, user.id)) {
    const c = db.prepare('SELECT id FROM clients WHERE establishment_id = ? AND email = ? AND user_id IS NULL').get(EST, user.email);
    if (c) db.prepare('UPDATE clients SET user_id = ?, updated_at = ? WHERE id = ?').run(user.id, Date.now(), c.id);
  }
  createSession(req, res, { kind: 'site', userId: user.id, establishmentId: EST });
}

export function calendarOf(user) {
  return { available: config.googleEnabled && !user.demo, status: user.calendar_status, error: user.calendar_status === 'error' ? user.calendar_error : null };
}

/** E-mail para falar com a pessoa. O do visitante foi digitado e nunca identifica ninguém. */
export const mailOf = (user) => (user.guest ? user.contact_email : user.demo ? null : user.email);
export function publicMe(user) {
  if (!user) return null;
  return {
    id: user.id, name: user.name, email: mailOf(user), guest: Boolean(user.guest), picture: user.picture,
    phone: user.phone || '', consent: consentOf(user), demo: Boolean(user.demo), calendar: calendarOf(user),
  };
}

export function logout(req, res) { destroySession(req, res, 'site'); return { ok: true }; }

/* ── Demonstração (só com DEMO_MODE=true) ── */
const onlyDemo = () => { if (!config.demoMode) throw new HttpError(404, 'Rota não encontrada'); };

export function demoUsers() {
  if (!config.demoMode) return [];
  return db.prepare(`SELECT u.id, u.name FROM users u JOIN clients c ON c.user_id = u.id AND c.establishment_id = ?
    WHERE u.demo = 1 AND NOT EXISTS (SELECT 1 FROM staff s WHERE s.user_id = u.id) ORDER BY u.created_at, u.name LIMIT 3`).all(EST);
}

export function demoLogin(req, res, body) {
  onlyDemo();
  limit(`demo:${clientIp(req)}`, 60, 60_000);
  const { userId, name } = parse(body, { userId: v.id(), name: v.text(80, { min: 2 }) });
  let user;
  if (userId) user = demoUsers().some((u) => u.id === userId) && db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  else if (name) {
    const id = uid('u_');
    db.prepare("INSERT INTO users (id, email, name, role, demo, created_at) VALUES (?,?,?, 'client', 1, ?)").run(id, `${id}@visitante.demo`, name, Date.now());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }
  if (!user) throw new HttpError(400, 'Escolha uma conta ou informe seu nome');
  createSession(req, res, { kind: 'site', userId: user.id, establishmentId: EST });
  return { me: publicMe(user) };
}
