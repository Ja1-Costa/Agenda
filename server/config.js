// Configuração lida de variáveis de ambiente (ou do arquivo .env na raiz).
import { existsSync, readFileSync } from 'node:fs';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const env = process.env;
const port = Number(env.PORT) || 5173;
const googleClientId = env.GOOGLE_CLIENT_ID || '';
const googleClientSecret = env.GOOGLE_CLIENT_SECRET || '';
const googleEnabled = Boolean(googleClientId && googleClientSecret);

export const config = {
  port,
  baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, ''),
  timezone: env.TIMEZONE || 'America/Sao_Paulo',
  dbFile: env.DB_FILE || new URL('../data/agenda.db', import.meta.url).pathname,

  googleClientId,
  googleClientSecret,
  googleEnabled,
  // Login de demonstração (sem Google). Ligado por padrão só quando o Google não está configurado.
  demoLogin: env.DEMO_LOGIN ? env.DEMO_LOGIN === 'true' : !googleEnabled,

  adminEmails: (env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),

  holdMinutes: Number(env.HOLD_MINUTES) || 5,     // quanto tempo o horário fica travado no checkout
  minNoticeMin: Number(env.MIN_NOTICE_MIN) || 30,  // antecedência mínima para agendar
  bookingWindowDays: Number(env.BOOKING_WINDOW_DAYS) || 21,
};

// Todas as contas de data/hora do servidor usam o fuso do estúdio.
process.env.TZ = config.timezone;
