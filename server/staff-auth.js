// Autenticação da EQUIPE: sessão própria, separada da do site. O acesso é liberado pelo e-mail Google
// cadastrado pelo administrador; no primeiro login a conta fica presa àquele acesso.
import { audit } from './audit.js';
import { calendarOf } from './auth.js';
import { config } from './config.js';
import { db, EST, getPro } from './db.js';
import { HttpError } from './http-error.js';
import { effectivePerms, ROLES } from './permissions.js';
import { clientIp, limit } from './ratelimit.js';
import { createSession, destroySession, readSession, revokeSessions, sessionId } from './sessions.js';
import { newSecret, otpauthUri, verifyTotp } from './totp.js';
import { parse, v } from './validate.js';
import { open, seal } from './vault.js';

const staffOf = (user) => db.prepare('SELECT * FROM staff WHERE establishment_id = ? AND active = 1 AND (user_id = ? OR (user_id IS NULL AND email = ?))').get(EST, user.id, user.email);

/** Revalida a cada requisição: sessão, acesso ainda ativo e segunda etapa concluída. */
export function staffContext(req, { allowPending = false } = {}) {
  const s = readSession(req, 'staff');
  if (!s) throw new HttpError(401, 'Entre para continuar', { code: 'login_required' });
  const staff = db.prepare('SELECT * FROM staff WHERE establishment_id = ? AND user_id = ? AND active = 1').get(EST, s.user.id);
  if (!staff) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.session.token_hash);
    throw new HttpError(401, 'Seu acesso foi encerrado. Fale com o administrador.', { code: 'access_revoked' });
  }
  const ctx = { user: s.user, session: s.session, staff, perms: effectivePerms(staff), kind: 'staff', ip: clientIp(req) };
  if (!s.session.mfa_ok) {
    if (allowPending) return { ...ctx, pending: 'mfa' };
    throw new HttpError(401, 'Confirme o código do aplicativo autenticador', { code: 'mfa_required' });
  }
  return ctx;
}

/** Conta só da equipe não tem e-mail próprio: vale o do acesso. */
const emailOf = (ctx) => (ctx.user.email.endsWith('@equipe.local') ? ctx.staff.email : ctx.user.email);
export function me(ctx) {
  if (ctx.pending) return { pending: ctx.pending };
  const u = ctx.user;
  const pro = ctx.staff.pro_id && getPro(EST, ctx.staff.pro_id);
  return {
    pending: null, id: u.id, name: pro?.name || u.name, email: emailOf(ctx), photo: pro?.photo || null, picture: u.picture, demo: Boolean(u.demo),
    role: ctx.staff.role, roleLabel: ROLES[ctx.staff.role].label, proId: ctx.staff.pro_id,
    perms: [...ctx.perms], mfa: Boolean(u.totp_enabled), calendar: calendarOf(u),
  };
}

export function finishStaffLogin(req, res, user) {
  const staff = staffOf(user);
  const ctx = { user, kind: 'staff', ip: clientIp(req) };
  if (!staff) { audit(ctx, 'login.denied', user.email); return { ok: false, reason: 'sem_acesso' }; }
  if (!staff.user_id) db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').run(user.id, staff.id);
  createSession(req, res, { kind: 'staff', userId: user.id, establishmentId: EST, mfaOk: !user.totp_enabled });
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), user.id);
  audit(ctx, 'login', emailOf({ user, staff }));
  return { ok: true };
}

export function logout(req, res) {
  const s = readSession(req, 'staff');
  if (s) audit({ user: s.user, kind: 'staff', ip: clientIp(req) }, 'logout');
  destroySession(req, res, 'staff');
  return { ok: true };
}

/* ── Demonstração (só com DEMO_MODE=true) ── */
export function demoUsers() {
  if (!config.demoMode) return [];
  return db.prepare(`SELECT u.id, u.name, s.role FROM staff s JOIN users u ON u.id = s.user_id WHERE s.establishment_id = ? AND s.active = 1 AND u.demo = 1
    ORDER BY CASE s.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'receptionist' THEN 2 ELSE 3 END, u.name`).all(EST)
    .map((u) => ({ ...u, roleLabel: ROLES[u.role].label }));
}

export function demoLogin(req, res, body) {
  if (!config.demoMode) throw new HttpError(404, 'Rota não encontrada');
  limit(`demo:${clientIp(req)}`, 60, 60_000);
  const { userId } = parse(body, { userId: v.id() }, { required: ['userId'] });
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND demo = 1').get(userId);
  if (!user) throw new HttpError(404, 'Conta de demonstração não encontrada');
  const r = finishStaffLogin(req, res, user);
  if (!r.ok) throw new HttpError(403, 'Esta conta não faz parte da equipe', { code: r.reason });
  return { ok: true };
}

/* ── Verificação em duas etapas (TOTP), opcional por pessoa ── */
export function mfaSetup(ctx) {
  if (ctx.user.totp_enabled) throw new HttpError(400, 'A verificação em duas etapas já está ativa');
  const secret = newSecret();
  db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = NULL WHERE id = ?').run(seal(secret), ctx.user.id);
  return { secret, uri: otpauthUri(secret, emailOf(ctx), 'Agenda') };
}

function checkCode(user, body) {
  limit(`mfa:${user.id}`, 6, 5 * 60_000);
  const row = db.prepare('SELECT totp_secret, totp_last_step FROM users WHERE id = ?').get(user.id);
  const secret = open(row.totp_secret);
  if (!secret) throw new HttpError(400, 'Configure o aplicativo autenticador primeiro');
  const step = verifyTotp(secret, body?.code, { lastStep: row.totp_last_step });
  if (step === null) throw new HttpError(400, 'Código inválido ou já usado. Confira o horário do celular.', { code: 'mfa_invalid' });
  db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
}

export function mfaEnable(ctx, body) {
  checkCode(ctx.user, body);
  db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(ctx.user.id);
  revokeSessions({ userId: ctx.user.id, kind: 'staff', exceptHash: ctx.session.token_hash });
  audit(ctx, 'mfa.enabled', ctx.user.email);
  return { ok: true };
}
export function mfaVerify(ctx, body) {
  checkCode(ctx.user, body);
  db.prepare('UPDATE sessions SET mfa_ok = 1 WHERE token_hash = ?').run(ctx.session.token_hash);
  return { ok: true };
}
export function mfaDisable(ctx, body) {
  checkCode(ctx.user, body);
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(ctx.user.id);
  audit(ctx, 'mfa.disabled', ctx.user.email);
  return { ok: true };
}

/* ── Sessões ── */
export const listSessions = (ctx) => db.prepare("SELECT * FROM sessions WHERE user_id = ? AND kind = 'staff' ORDER BY last_seen DESC").all(ctx.user.id)
  .map((s) => ({ id: sessionId(s.token_hash), current: s.token_hash === ctx.session.token_hash, lastSeen: s.last_seen, userAgent: s.user_agent }));

export function revokeOtherSessions(ctx) {
  const count = revokeSessions({ userId: ctx.user.id, kind: 'staff', exceptHash: ctx.session.token_hash });
  audit(ctx, 'session.revoked_others', null, { count });
  return { ok: true, count };
}
