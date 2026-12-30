// "Gerar novo backup" pelo painel. Usa o MESMO comando da rotina, em outro processo, para não travar o atendimento.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { audit } from './audit.js';
import { lastBackup } from './backup.js';
import { config } from './config.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { requirePerm } from './permissions.js';
import { limit } from './ratelimit.js';

const FAILED = 'Não foi possível concluir o backup dos seus dados. O último backup válido foi preservado. Para manter suas informações protegidas, recomendamos gerar um novo backup manual.';
const STALE = 48 * 3600_000;
let running = null;

export function backupStatus(ctx) {
  requirePerm(ctx, 'settings.manage');
  const last = lastBackup(config.dbFile);
  return { failed: last?.ok === false, message: last?.ok === false ? FAILED : null, failedAt: last?.ok === false ? last.at : null, lastValidAt: last?.okAt || null, bytes: last?.okBytes || null, running: Boolean(running) };
}
/** Aviso do Início: some só quando um backup dá certo, automático ou manual. Uma situação só, por isso nunca se repete. */
export function backupNotice(ctx) {
  if (!ctx.perms.has('settings.manage') || config.demoMode) return null;
  const s = backupStatus(ctx);
  return s.failed || (config.production && !(s.lastValidAt > Date.now() - STALE)) ? s : null;
}
export async function createBackup(ctx) {
  requirePerm(ctx, 'settings.manage');
  limit('backup:manual', 10, 3600_000);
  running ??= new Promise((done) => {
    execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('./backup.js', import.meta.url)), 'backup', '--db', config.dbFile], { timeout: 10 * 60_000 }, (err, _out, why) => { if (err) log.error('backup.manual_failed', { message: String(why || err.message).trim().slice(0, 300) }); done(!err); });
  }).finally(() => { running = null; });
  const ok = await running;
  audit(ctx, ok ? 'backup.created' : 'backup.failed');
  if (!ok) throw new HttpError(409, FAILED, { code: 'backup_failed' });
  return backupStatus(ctx);
}
