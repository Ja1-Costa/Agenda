// Gestão da equipe: convites, papéis, permissões e revogação de acesso.
import { audit } from './audit.js';
import { config } from './config.js';
import { db } from './db.js';
import { HttpError } from './http-error.js';
import { canAssign, canManageMember, effectivePerms, GRANTABLE, PERMS, requirePerm, ROLE_PERMS, ROLES } from './permissions.js';
import { revokeSessions } from './sessions.js';
import { createInvite } from './staff-auth.js';

export function teamData(ctx) {
  requirePerm(ctx, 'staff.manage');
  const members = db.prepare(`SELECT m.*, u.name, u.email, u.picture, u.totp_enabled, (u.refresh_token IS NOT NULL) AS linked, u.last_login_at, u.demo
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.establishment_id = ? ORDER BY m.status, m.role, u.name`).all(ctx.est.id)
    .map((m) => ({
      userId: m.user_id, name: m.name, email: m.email, picture: m.picture, role: m.role, roleLabel: ROLES[m.role].label, proId: m.pro_id,
      status: m.status, mfa: Boolean(m.totp_enabled), calendarLinked: Boolean(m.linked) && config.googleEnabled, lastLoginAt: m.last_login_at,
      permsAdd: JSON.parse(m.perms_add), permsRemove: JSON.parse(m.perms_remove), perms: [...effectivePerms(m)],
      self: m.user_id === ctx.user.id, manageable: canManageMember(ctx, m), demo: Boolean(m.demo),
    }));
  const invites = db.prepare('SELECT * FROM invites WHERE establishment_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC')
    .all(ctx.est.id, Date.now()).map((i) => ({ id: i.id, email: i.email, role: i.role, roleLabel: ROLES[i.role].label, proId: i.pro_id, expiresAt: i.expires_at }));
  return {
    members, invites,
    roles: Object.entries(ROLES).map(([id, r]) => ({ id, label: r.label, assignable: canAssign(ctx, id), defaults: ROLE_PERMS[id] })),
    perms: Object.entries(PERMS).map(([id, label]) => ({ id, label, grantable: GRANTABLE.includes(id) })),
  };
}

const cleanPerms = (list) => (Array.isArray(list) ? [...new Set(list.filter((p) => GRANTABLE.includes(p)))] : []);

export function invite(ctx, body) {
  requirePerm(ctx, 'staff.manage');
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, 'E-mail inválido');
  if (!canAssign(ctx, body.role)) throw new HttpError(403, 'Você não pode convidar alguém com este papel');
  if (body.proId && !db.prepare('SELECT 1 FROM professionals WHERE id = ? AND establishment_id = ?').get(body.proId, ctx.est.id)) throw new HttpError(400, 'Profissional inválido');
  if (body.role === 'professional' && !body.proId) throw new HttpError(400, 'Escolha qual profissional da agenda esta pessoa é');
  const member = db.prepare("SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.establishment_id = ? AND u.email = ? COLLATE NOCASE AND m.status = 'active'").get(ctx.est.id, email);
  if (member) throw new HttpError(400, 'Esta pessoa já faz parte da equipe');
  const inv = createInvite(ctx, { establishmentId: ctx.est.id, email, role: body.role, proId: body.proId || null, permsAdd: cleanPerms(body.permsAdd) });
  audit(ctx, 'invite.created', email, { role: body.role });
  return inv; // o link é exibido UMA vez para o proprietário enviar à pessoa
}

export function revokeInvite(ctx, id) {
  requirePerm(ctx, 'staff.manage');
  const r = db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND establishment_id = ? AND accepted_at IS NULL').run(Date.now(), id, ctx.est.id);
  if (!r.changes) throw new HttpError(404, 'Convite não encontrado');
  audit(ctx, 'invite.revoked', id);
  return { ok: true };
}

function targetOf(ctx, userId) {
  const t = db.prepare('SELECT * FROM memberships WHERE establishment_id = ? AND user_id = ?').get(ctx.est.id, userId);
  if (!t) throw new HttpError(404, 'Membro não encontrado');
  if (t.user_id === ctx.user.id) throw new HttpError(403, 'Você não pode alterar o seu próprio acesso');
  if (!canManageMember(ctx, t)) throw new HttpError(403, 'Você não pode alterar alguém com nível igual ou superior ao seu');
  return t;
}

export function updateMember(ctx, userId, body) {
  requirePerm(ctx, 'staff.manage');
  const t = targetOf(ctx, userId);
  const role = body.role ?? t.role;
  if (role !== t.role && !canAssign(ctx, role)) throw new HttpError(403, 'Você não pode atribuir este papel');
  let proId = body.proId !== undefined ? body.proId || null : t.pro_id;
  if (proId && !db.prepare('SELECT 1 FROM professionals WHERE id = ? AND establishment_id = ?').get(proId, ctx.est.id)) throw new HttpError(400, 'Profissional inválido');
  if (role === 'professional' && !proId) throw new HttpError(400, 'Vincule a um profissional da agenda');
  const add = body.permsAdd !== undefined ? cleanPerms(body.permsAdd) : JSON.parse(t.perms_add);
  const remove = body.permsRemove !== undefined ? cleanPerms(body.permsRemove) : JSON.parse(t.perms_remove);
  db.prepare('UPDATE memberships SET role = ?, pro_id = ?, perms_add = ?, perms_remove = ? WHERE establishment_id = ? AND user_id = ?')
    .run(role, proId, JSON.stringify(add), JSON.stringify(remove), ctx.est.id, userId);
  audit(ctx, 'member.updated', userId, { from: { role: t.role, add: JSON.parse(t.perms_add), remove: JSON.parse(t.perms_remove) }, to: { role, add, remove, proId } });
  return { ok: true };
}

export function removeMember(ctx, userId) {
  requirePerm(ctx, 'staff.manage');
  targetOf(ctx, userId);
  db.prepare("UPDATE memberships SET status = 'revoked' WHERE establishment_id = ? AND user_id = ?").run(ctx.est.id, userId);
  const n = revokeSessions({ userId, kind: 'staff', establishmentId: ctx.est.id });
  audit(ctx, 'member.removed', userId, { sessionsRevoked: n });
  return { ok: true };
}

export function revokeMemberSessions(ctx, userId) {
  requirePerm(ctx, 'staff.manage');
  targetOf(ctx, userId);
  const n = revokeSessions({ userId, kind: 'staff', establishmentId: ctx.est.id });
  audit(ctx, 'member.sessions_revoked', userId, { count: n });
  return { ok: true, count: n };
}
