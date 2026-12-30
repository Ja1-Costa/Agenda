// O que muda para as pessoas depois de restaurar um backup: novo login, conferência manual e período com valores incertos.
import { audit } from './audit.js';
import { db, sha256 } from './db.js';
import { requirePerm } from './permissions.js';
import { COOKIES, parseCookies } from './sessions.js';

const get = (k) => Number(db.prepare('SELECT value FROM instance WHERE key = ?').get(k)?.value) || 0;
const info = () => { const at = get('restored_at'); return at ? { at, backupAt: get('restored_backup_at'), carried: Boolean(get('restored_carried')) } : null; };

/** Esta sessão foi encerrada pela restauração, e não por ter vencido: a tela de entrada explica, uma vez. */
export function sessionEndedByRestore(req, kind) {
  const t = parseCookies(req)[COOKIES[kind].name];
  if (!t || !db.prepare('DELETE FROM restored_sessions WHERE token_hash = ?').run(sha256(t)).changes) return null;
  return 'A restauração foi concluída. Por segurança, as sessões anteriores foram encerradas. Entre novamente para continuar utilizando o sistema.';
}
export function restoreNotice(ctx) {
  const r = info();
  if (!r || get('restored_ack') || !ctx.perms.has('settings.manage')) return null;
  return { ...r, text: 'Após restaurar um backup, recomendamos conferir os agendamentos e os registros financeiros do período recuperado. Algumas informações posteriores à data do backup podem precisar de conferência manual.' };
}
export function acknowledgeRestore(ctx) {
  requirePerm(ctx, 'settings.manage');
  db.prepare("UPDATE instance SET value = '1' WHERE key = 'restored_ack'").run();
  audit(ctx, 'restore.acknowledged');
  return { ok: true };
}
/** Entre a data do backup e a restauração, o sistema não sabe tudo: os valores desse período não são definitivos. */
export function restoreGap(from, to) {
  const r = info();
  return r && r.backupAt < to && r.at > from ? { from: r.backupAt, to: r.at } : null;
}
