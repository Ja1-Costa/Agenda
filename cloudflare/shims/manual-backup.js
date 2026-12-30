// No Cloudflare não há arquivo de backup para gerar: o próprio objeto durável guarda cada mudança dos últimos 30 dias.
import { HttpError } from '../../server/http-error.js';
import { requirePerm } from '../../server/permissions.js';

const TEXT = 'O Cloudflare guarda sozinho todas as mudanças dos últimos 30 dias. Para voltar a um momento anterior, fale com quem cuida do servidor.';
export function backupStatus(ctx) { requirePerm(ctx, 'settings.manage'); return { managed: TEXT, failed: false, message: null, failedAt: null, lastValidAt: null, bytes: null, running: false }; }
export const backupNotice = () => null;
export function createBackup(ctx) { requirePerm(ctx, 'settings.manage'); throw new HttpError(409, TEXT, { code: 'managed' }); }
