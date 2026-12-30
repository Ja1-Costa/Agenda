// Entrada com senha, para instalações sem Google (LOCAL_LOGIN=true). A pessoa define a própria senha:
//   equipe  — por um link de primeiro acesso, de uso único. Quem administra gera o link e nunca vê a senha.
//   cliente — cria a própria conta. O e-mail não é verificado, então ele nunca liga a conta a um cadastro que já existia.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { audit } from './audit.js';
import { publicMe } from './auth.js';
import { config } from './config.js';
import { db, EST, getPro, sha256, token, tx, uid } from './db.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import { clientIp, limit } from './ratelimit.js';
import { createSession, revokeSessions } from './sessions.js';
import { finishStaffLogin } from './staff-auth.js';
import { parse, v } from './validate.js';

const DAY = 86400_000, KEEP = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const fieldError = (field, message, status = 400) => new HttpError(status, message, { code: 'validation', fields: { [field]: message } });
const only = () => { if (!config.localLogin) throw new HttpError(404, 'Rota não encontrada'); };

/* ── Senha: scrypt com sal próprio ── */
const derive = (password, salt) => scryptSync(password.normalize('NFKC'), salt, 32, KEEP);
export function hashPassword(password) {
  const salt = randomBytes(16);
  return `s1$${salt.toString('base64url')}$${derive(password, salt).toString('base64url')}`;
}
export function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 's1') return false;
  const want = Buffer.from(hash, 'base64url'), got = derive(password, Buffer.from(salt, 'base64url'));
  return want.length === got.length && timingSafeEqual(want, got);
}
const secret = () => (x) => (typeof x !== 'string' ? { error: 'Informe a senha' } : x.length < 8 ? { error: 'Use pelo menos 8 caracteres' } : x.length > 128 ? { error: 'Use no máximo 128 caracteres' } : { value: x });
const typed = () => (x) => (typeof x === 'string' && x.length > 0 && x.length <= 128 ? { value: x } : { error: 'Informe a senha' });

/** Usuário inexistente custa o mesmo tempo que senha errada, e a resposta é igual. */
let decoy = null;
function verify(req, area, login, password) {
  const ip = clientIp(req), key = login.toLowerCase();
  limit(`senha-ip:${ip}`, 30, 10 * 60_000);
  limit(`senha:${area}:${key}`, 10, 10 * 60_000);
  const row = db.prepare('SELECT c.hash, u.* FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.area = ? AND c.login = ?').get(area, key);
  const ok = checkPassword(password, row?.hash || (decoy ||= hashPassword(token(12))));
  if (row && ok) return row;
  if (area === 'staff') audit({ kind: 'staff', ip }, 'login.denied', key.slice(0, 80));
  throw new HttpError(400, area === 'staff' ? 'Usuário ou senha incorretos.' : 'E-mail ou senha incorretos.', { code: 'bad_password' });
}
const savePassword = (userId, area, login, password) => db.prepare(`INSERT INTO credentials (user_id, area, login, hash, changed_at) VALUES (?,?,?,?,?)
  ON CONFLICT(user_id, area) DO UPDATE SET login = excluded.login, hash = excluded.hash, changed_at = excluded.changed_at`)
  .run(userId, area, login.toLowerCase(), hashPassword(password), Date.now());

/* ── Equipe ── */
export function staffLogin(req, res, body) {
  only();
  const f = parse(body, { login: v.text(160, { min: 1 }), password: typed() }, { required: ['login', 'password'] });
  const r = finishStaffLogin(req, res, verify(req, 'staff', f.login, f.password));
  if (!r.ok) throw new HttpError(403, 'Seu acesso foi encerrado. Fale com o administrador.', { code: r.reason });
  return { ok: true };
}

function invited(req, code) {
  only();
  limit(`primeiro:${clientIp(req)}`, 20, 10 * 60_000);
  const s = typeof code === 'string' && code.length <= 100
    && db.prepare('SELECT s.*, f.expires_at FROM first_access f JOIN staff s ON s.id = f.staff_id WHERE f.code_hash = ? AND s.active = 1 AND s.establishment_id = ?').get(sha256(code), EST);
  if (!s || s.expires_at < Date.now()) throw new HttpError(400, 'Este link de acesso já foi usado ou venceu. Peça um novo a quem administra.', { code: 'invite_invalid' });
  return s;
}
/** Nome de quem ainda não tem um: o do colaborador ou o próprio usuário. */
const nameOf = (s) => (s.pro_id && getPro(EST, s.pro_id)?.name) || s.email.split('@')[0].replace(/^./, (c) => c.toUpperCase());
export function firstAccessInfo(req, body) { const s = invited(req, body?.code); return { login: s.email, name: nameOf(s) }; }

export function firstAccess(req, res, body) {
  const s = invited(req, body?.code), f = parse(body, { password: secret() }, { required: ['password'] });
  const userId = tx(() => {
    let id = s.user_id;
    if (!id) {
      // Conta só da equipe: não se mistura com uma conta de cliente que use o mesmo e-mail
      id = uid('u_');
      db.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (?,?,?, 'client', ?)").run(id, `${s.id}@equipe.local`, nameOf(s), Date.now());
      db.prepare('UPDATE staff SET user_id = ? WHERE id = ?').run(id, s.id);
    }
    savePassword(id, 'staff', s.email, f.password);
    db.prepare('DELETE FROM first_access WHERE staff_id = ?').run(s.id);
    return id;
  });
  revokeSessions({ userId, kind: 'staff' }); // senha nova: quem estava dentro com a antiga sai
  audit({ user: { id: userId }, kind: 'staff', ip: clientIp(req) }, 'password.defined', s.email);
  const r = finishStaffLogin(req, res, db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
  if (!r.ok) throw new HttpError(403, 'Seu acesso foi encerrado. Fale com o administrador.', { code: r.reason });
  return { ok: true };
}

/** Link de primeiro acesso, ou de senha nova para quem esqueceu. Só o proprietário gera, e só vale o último. */
export function createInvite(ctx, { staffId = null, proId = null }) {
  requirePerm(ctx, 'staff.manage');
  only();
  const s = db.prepare(`SELECT * FROM staff WHERE establishment_id = ? AND ${staffId ? 'id' : 'pro_id'} = ?`).get(EST, staffId || proId);
  if (!s) throw new HttpError(404, 'Preencha e salve o e-mail desta pessoa primeiro');
  if (!s.active) throw new HttpError(400, 'Esta pessoa está sem acesso. Libere o acesso primeiro.');
  if (s.role === 'owner' && s.user_id !== ctx.user.id) throw new HttpError(403, 'Só o próprio proprietário muda a senha dele');
  const code = token(18), expiresAt = Date.now() + 7 * DAY;
  tx(() => {
    db.prepare('DELETE FROM first_access WHERE staff_id = ? OR expires_at < ?').run(s.id, Date.now());
    db.prepare('INSERT INTO first_access (code_hash, staff_id, expires_at) VALUES (?,?,?)').run(sha256(code), s.id, expiresAt);
  });
  audit(ctx, 'password.invited', s.email);
  return { url: `${config.adminOrigin}/admin/?acesso=${code}`, expiresAt, login: s.email };
}

export function changePassword(ctx, body) {
  only();
  const f = parse(body, { current: typed(), password: secret() }, { required: ['current', 'password'] });
  limit(`trocar-senha:${ctx.user.id}`, 10, 10 * 60_000);
  const row = db.prepare("SELECT * FROM credentials WHERE user_id = ? AND area = 'staff'").get(ctx.user.id);
  if (!row || !checkPassword(f.current, row.hash)) throw fieldError('current', 'Senha atual incorreta');
  savePassword(ctx.user.id, 'staff', row.login, f.password);
  revokeSessions({ userId: ctx.user.id, kind: 'staff', exceptHash: ctx.session.token_hash });
  audit(ctx, 'password.changed', ctx.staff.email);
  return { ok: true };
}

/**
 * Proprietário da instalação (FIRST_ACCESS_CODE). Cada código abre um primeiro acesso, uma única vez. Trocar o código no servidor é
 * também o caminho para quem esqueceu a senha: só quem controla o servidor consegue.
 */
if (config.localLogin && config.firstAccessCode) {
  const hash = sha256(config.firstAccessCode), seen = db.prepare("SELECT value FROM instance WHERE key = 'first_code'").get()?.value;
  const s = hash !== seen && db.prepare("SELECT id FROM staff WHERE establishment_id = ? AND role = 'owner' AND active = 1 ORDER BY created_at LIMIT 1").get(EST);
  if (s) {
    tx(() => {
      db.prepare('DELETE FROM first_access WHERE staff_id = ?').run(s.id);
      db.prepare('INSERT INTO first_access (code_hash, staff_id, expires_at) VALUES (?,?,?)').run(hash, s.id, Date.now() + 7 * DAY);
      db.prepare("INSERT INTO instance (key, value) VALUES ('first_code', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(hash);
    });
  }
}

/* ── Cliente ── */
const enter = (req, res, user) => { createSession(req, res, { kind: 'site', userId: user.id, establishmentId: EST }); return { me: publicMe(user) }; };
export function siteLogin(req, res, body) {
  only();
  const f = parse(body, { email: v.email(), password: typed() }, { required: ['email', 'password'] });
  return enter(req, res, verify(req, 'site', f.email, f.password));
}
export function siteRegister(req, res, body) {
  only();
  limit(`conta:${clientIp(req)}`, 20, 60 * 60_000);
  const f = parse(body, { name: v.text(80, { min: 2, label: 'Nome' }), email: v.email(), password: secret() }, { required: ['name', 'email', 'password'] });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(f.email)) throw fieldError('email', 'Já existe uma conta com este e-mail. Entre com a sua senha.', 409);
  const id = uid('u_');
  tx(() => {
    db.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (?,?,?, 'client', ?)").run(id, f.email, f.name, Date.now());
    savePassword(id, 'site', f.email, f.password);
  });
  return enter(req, res, db.prepare('SELECT * FROM users WHERE id = ?').get(id));
}
