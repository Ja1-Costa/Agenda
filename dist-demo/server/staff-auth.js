// Autenticação da EQUIPE (painel). Sessão própria (cookie nt_staff, Path=/api/painel, SameSite=Strict),
// separada da sessão do site. Só ganha sessão quem tem vínculo ativo com algum estabelecimento.
import { audit } from './audit.js';
import { eq } from './auth.js';
import { config } from './config.js';
import { db, getEstablishment, getSettings, sha256, token, uid } from './db.js';
import { authUrl, exchangeCode, upsertGoogleUser } from './google.js';
import { HttpError } from './http-error.js';
import { effectivePerms, isPrivileged, PERMS, ROLES } from './permissions.js';
import { limit } from './ratelimit.js';
import { appendCookie, cookie, createSession, destroySession, parseCookies, readSession, revokeSessions, sessionId } from './sessions.js';
import { painelBase, painelOrigin } from './tenancy.js';
import { newSecret, otpauthUri, verifyTotp } from './totp.js';

const states = new Map();
const OAUTH_COOKIE = { name: 'nt_staff_oauth', path: '/api/painel/auth', sameSite: 'Lax' };
const ip = (req) => (req.socket?.remoteAddress || '').replace(/^::ffff:/, '');

export const activeMemberships = (userId) => db.prepare(`SELECT m.*, e.name AS est_name, e.slug AS est_slug, e.status AS est_status FROM memberships m
  JOIN establishments e ON e.id = m.establishment_id WHERE m.user_id = ? AND m.status = 'active' AND e.status = 'active' ORDER BY e.name`).all(userId);

/**
 * Monta o contexto da requisição do painel. Revalida a cada chamada:
 * sessão válida, vínculo ainda ativo, estabelecimento ativo e MFA concluído.
 */
export function staffContext(req, { allowPending = false } = {}) {
  const s = readSession(req, 'staff');
  if (!s) throw new HttpError(401, 'Entre no painel para continuar', { code: 'login_required' });
  const { session, user } = s;
  const base = { user, session, kind: 'staff', ip: ip(req) };
  if (!session.mfa_ok) {
    if (allowPending) return { ...base, pending: 'mfa' };
    throw new HttpError(401, 'Confirme o código do seu aplicativo autenticador', { code: 'mfa_required' });
  }
  if (!session.establishment_id) {
    if (allowPending) return { ...base, pending: 'establishment' };
    throw new HttpError(409, 'Escolha um estabelecimento', { code: 'choose_establishment' });
  }
  const membership = db.prepare("SELECT * FROM memberships WHERE establishment_id = ? AND user_id = ? AND status = 'active'").get(session.establishment_id, user.id);
  const est = getEstablishment(session.establishment_id);
  if (!membership || !est || est.status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash);
    throw new HttpError(403, 'Seu acesso a este estabelecimento foi removido', { code: 'membership_revoked' });
  }
  const settings = getSettings(est.id);
  const needsEnroll = settings.requireMfaPrivileged && isPrivileged(membership.role) && !user.totp_enabled;
  const ctx = { ...base, est, membership, perms: effectivePerms(membership), settings, establishmentId: est.id };
  if (needsEnroll) {
    if (allowPending) return { ...ctx, pending: 'mfa_enroll' };
    throw new HttpError(403, 'Este estabelecimento exige verificação em duas etapas. Ative-a para continuar.', { code: 'mfa_enroll_required' });
  }
  return ctx;
}

export function me(ctx) {
  const u = ctx.user;
  const out = {
    user: { id: u.id, name: u.name, email: u.email, picture: u.picture, mfa: Boolean(u.totp_enabled), calendarLinked: Boolean(u.refresh_token) && config.googleEnabled, demo: Boolean(u.demo) },
    pending: ctx.pending || null,
    prefs: JSON.parse(u.prefs || '{}'),
    memberships: activeMemberships(u.id).map((m) => ({ establishmentId: m.establishment_id, name: m.est_name, slug: m.est_slug, role: m.role })),
  };
  if (ctx.est) {
    out.establishment = { id: ctx.est.id, name: ctx.est.name, slug: ctx.est.slug };
    out.role = ctx.membership.role;
    out.roleLabel = ROLES[ctx.membership.role].label;
    out.proId = ctx.membership.pro_id;
    out.perms = [...ctx.perms];
  }
  return out;
}

/* ───────────── Login com Google ───────────── */
const callbackUrl = () => `${painelOrigin()}/api/painel/auth/google/callback`;

export function googleStart(req, res, query) {
  if (!config.googleEnabled) throw new HttpError(404, 'Login com Google não configurado');
  limit(`staff-oauth:${ip(req)}`, 20, 60_000);
  const state = token(24), nonce = token(18);
  const invite = query.get('invite') || null;
  states.set(state, { nonce, invite, exp: Date.now() + 10 * 60_000 });
  for (const [k, v] of states) if (v.exp < Date.now()) states.delete(k);
  appendCookie(res, cookie(OAUTH_COOKIE.name, nonce, 600, OAUTH_COOKIE));
  res.writeHead(302, { Location: authUrl(state, callbackUrl()) }).end();
}

export async function googleCallback(req, res, query) {
  const st = states.get(query.get('state') || '');
  states.delete(query.get('state') || '');
  const nonce = parseCookies(req)[OAUTH_COOKIE.name];
  const home = `${painelOrigin()}${painelBase()}/`;
  if (!st || st.exp < Date.now() || !eq(nonce, st.nonce)) throw new HttpError(400, 'Sessão de login inválida. Tente de novo.');
  appendCookie(res, cookie(OAUTH_COOKIE.name, '', 0, OAUTH_COOKIE));
  if (query.get('error')) { res.writeHead(302, { Location: `${home}?erro=cancelado` }).end(); return; }
  const tokens = await exchangeCode(query.get('code'), callbackUrl());
  const { user, error } = upsertGoogleUser(tokens);
  if (error) throw new HttpError(403, error);
  const result = finishLogin(req, res, user, { inviteToken: st.invite });
  res.writeHead(302, { Location: result.ok ? home : `${home}?erro=${result.reason}` }).end();
}

/** Comum ao Google e ao modo demonstração. */
export function finishLogin(req, res, user, { inviteToken = null } = {}) {
  if (inviteToken) {
    const r = acceptInvite(user, inviteToken, { ip: ip(req) });
    if (!r.ok) return r;
  }
  const list = activeMemberships(user.id);
  if (!list.length) {
    audit({ user, kind: 'staff', ip: ip(req) }, 'login.denied', user.email, { reason: 'sem vínculo' });
    return { ok: false, reason: 'sem_acesso' };
  }
  const estId = list.length === 1 ? list[0].establishment_id : null;
  createSession(req, res, { kind: 'staff', userId: user.id, establishmentId: estId, mfaOk: !user.totp_enabled });
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(Date.now(), user.id);
  for (const m of list) audit({ user, kind: 'staff', ip: ip(req), establishmentId: m.establishment_id }, 'login', user.email, { mfa: Boolean(user.totp_enabled) });
  return { ok: true };
}

export function chooseEstablishment(req, ctx, estId) {
  if (!activeMemberships(ctx.user.id).some((m) => m.establishment_id === estId)) throw new HttpError(403, 'Você não faz parte deste estabelecimento');
  db.prepare('UPDATE sessions SET establishment_id = ? WHERE token_hash = ?').run(estId, ctx.session.token_hash);
  return { ok: true };
}

export function logout(req, res) {
  const s = readSession(req, 'staff');
  if (s) audit({ user: s.user, kind: 'staff', establishmentId: s.session.establishment_id, ip: ip(req) }, 'logout');
  destroySession(req, res, 'staff');
  return { ok: true };
}

/* ───────────── Demonstração ───────────── */
export function demoUsers() {
  if (!config.demoMode) return [];
  return db.prepare(`SELECT u.id, u.name, u.email, m.role, e.name AS establishment FROM users u
    JOIN memberships m ON m.user_id = u.id AND m.status = 'active' JOIN establishments e ON e.id = m.establishment_id
    WHERE u.demo = 1 ORDER BY e.name, CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'receptionist' THEN 2 ELSE 3 END, u.name`).all()
    .map((u) => ({ ...u, roleLabel: ROLES[u.role].label }));
}

export function demoLogin(req, res, body) {
  if (!config.demoMode) throw new HttpError(404, 'Login de demonstração desativado');
  limit(`staff-demo:${ip(req)}`, 60, 60_000);
  const user = db.prepare('SELECT * FROM users WHERE id = ? AND demo = 1').get(body?.userId);
  if (!user) throw new HttpError(404, 'Usuário de demonstração não encontrado');
  const r = finishLogin(req, res, user);
  if (!r.ok) throw new HttpError(403, 'Esta conta não tem acesso ao painel', { code: r.reason });
  return { ok: true };
}

/** Demonstração de convite sem Google: cria a conta com o e-mail convidado. */
export function demoAcceptInvite(req, res, body) {
  if (!config.demoMode) throw new HttpError(404, 'Indisponível');
  const inv = inviteByToken(body?.token);
  if (!inv) throw new HttpError(404, 'Convite inválido ou expirado');
  let user = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(inv.email);
  if (!user) {
    const id = uid('u_');
    db.prepare("INSERT INTO users (id, email, name, role, demo, created_at) VALUES (?,?,?, 'client', 1, ?)").run(id, inv.email, String(body?.name || inv.email.split('@')[0]).slice(0, 80), Date.now());
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  }
  const r = finishLogin(req, res, user, { inviteToken: body.token });
  if (!r.ok) throw new HttpError(403, r.message || 'Não foi possível aceitar o convite', { code: r.reason });
  return { ok: true };
}

/* ───────────── Convites ───────────── */
export function inviteByToken(t) {
  if (!t || typeof t !== 'string' || t.length > 100) return null;
  return db.prepare('SELECT * FROM invites WHERE token_hash = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?').get(sha256(t), Date.now());
}

export function invitePreview(t) {
  const inv = inviteByToken(t);
  if (!inv) throw new HttpError(404, 'Convite inválido, expirado ou já usado');
  const est = getEstablishment(inv.establishment_id);
  return { establishment: est.name, role: ROLES[inv.role].label, email: inv.email.replace(/^(.).*(@.*)$/, '$1•••$2') };
}

export function createInvite(actor, { establishmentId, email, role, proId = null, permsAdd = [] }) {
  const t = token(32);
  const id = uid('inv_');
  db.prepare(`INSERT INTO invites (id, establishment_id, email, role, pro_id, perms_add, token_hash, expires_at, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, establishmentId, email.toLowerCase(), role, proId, JSON.stringify(permsAdd), sha256(t), Date.now() + 7 * 86400_000, actor?.user?.id || null, Date.now());
  return { id, token: t, url: `${painelOrigin()}${painelBase()}/convite/${t}` };
}

function acceptInvite(user, t, { ip: addr }) {
  const inv = inviteByToken(t);
  if (!inv) return { ok: false, reason: 'convite_invalido' };
  // O convite é pessoal: só o e-mail convidado pode aceitar.
  if (inv.email.toLowerCase() !== user.email.toLowerCase()) return { ok: false, reason: 'convite_outro_email', message: 'Este convite foi enviado para outro e-mail.' };
  const exists = db.prepare('SELECT * FROM memberships WHERE establishment_id = ? AND user_id = ?').get(inv.establishment_id, user.id);
  if (exists && exists.status === 'active') return { ok: false, reason: 'ja_membro', message: 'Você já faz parte desta equipe.' };
  const now = Date.now();
  db.prepare(`INSERT INTO memberships (establishment_id, user_id, role, pro_id, perms_add, status, created_at, created_by) VALUES (?,?,?,?,?, 'active', ?, ?)
    ON CONFLICT(establishment_id, user_id) DO UPDATE SET role = excluded.role, pro_id = excluded.pro_id, perms_add = excluded.perms_add, perms_remove = '[]', status = 'active'`)
    .run(inv.establishment_id, user.id, inv.role, inv.pro_id, inv.perms_add, now, inv.created_by);
  db.prepare('UPDATE invites SET accepted_at = ?, accepted_by = ? WHERE id = ?').run(now, user.id, inv.id);
  audit({ user, kind: 'staff', ip: addr, establishmentId: inv.establishment_id }, 'invite.accepted', inv.email, { role: inv.role });
  return { ok: true };
}

/* ───────────── MFA (TOTP) ───────────── */
export function mfaSetup(ctx) {
  if (ctx.user.totp_enabled) throw new HttpError(400, 'A verificação em duas etapas já está ativa');
  const secret = newSecret();
  db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = NULL WHERE id = ?').run(secret, ctx.user.id);
  return { secret, uri: otpauthUri(secret, ctx.user.email, 'Agenda (painel)') };
}

function checkCode(req, user, code) {
  limit(`mfa:${user.id}`, 6, 5 * 60_000);
  const fresh = db.prepare('SELECT totp_secret, totp_last_step FROM users WHERE id = ?').get(user.id);
  if (!fresh.totp_secret) throw new HttpError(400, 'Configure o aplicativo autenticador primeiro');
  const step = verifyTotp(fresh.totp_secret, code, { lastStep: fresh.totp_last_step });
  if (step === null) throw new HttpError(400, 'Código inválido ou já usado. Confira o horário do celular.', { code: 'mfa_invalid' });
  db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
}

export function mfaEnable(req, ctx, code) {
  checkCode(req, ctx.user, code);
  db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(ctx.user.id);
  db.prepare('UPDATE sessions SET mfa_ok = 1 WHERE token_hash = ?').run(ctx.session.token_hash);
  revokeSessions({ userId: ctx.user.id, kind: 'staff', exceptHash: ctx.session.token_hash });
  audit(ctx, 'mfa.enabled', ctx.user.email);
  return { ok: true };
}

export function mfaVerify(req, ctx, code) {
  checkCode(req, ctx.user, code);
  db.prepare('UPDATE sessions SET mfa_ok = 1 WHERE token_hash = ?').run(ctx.session.token_hash);
  audit({ ...ctx, establishmentId: ctx.session.establishment_id }, 'mfa.verified', ctx.user.email);
  return { ok: true };
}

export function mfaDisable(req, ctx, code) {
  if (ctx.settings?.requireMfaPrivileged && isPrivileged(ctx.membership?.role)) throw new HttpError(403, 'O estabelecimento exige verificação em duas etapas para o seu perfil');
  checkCode(req, ctx.user, code);
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(ctx.user.id);
  audit(ctx, 'mfa.disabled', ctx.user.email);
  return { ok: true };
}

/* ───────────── Sessões ───────────── */
export function listSessions(ctx) {
  return db.prepare("SELECT * FROM sessions WHERE user_id = ? AND kind = 'staff' ORDER BY last_seen DESC").all(ctx.user.id)
    .map((s) => ({ id: sessionId(s.token_hash), current: s.token_hash === ctx.session.token_hash, createdAt: s.created_at, lastSeen: s.last_seen, expiresAt: s.expires_at, ip: s.ip, userAgent: s.user_agent }));
}

export function revokeOwnSession(ctx, id) {
  const row = db.prepare("SELECT token_hash FROM sessions WHERE user_id = ? AND kind = 'staff'").all(ctx.user.id).find((s) => sessionId(s.token_hash) === id);
  if (!row) throw new HttpError(404, 'Sessão não encontrada');
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
  audit(ctx, 'session.revoked', id);
  return { ok: true };
}

export function revokeOtherSessions(ctx) {
  const n = revokeSessions({ userId: ctx.user.id, kind: 'staff', exceptHash: ctx.session.token_hash });
  audit(ctx, 'session.revoked_others', null, { count: n });
  return { ok: true, count: n };
}

export { PERMS };
