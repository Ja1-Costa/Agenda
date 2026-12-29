// Configuração da instância (variáveis de ambiente ou .env na raiz).
// Uma instância = um estabelecimento, com o próprio banco e o próprio par de endereços.
import { existsSync, readFileSync } from 'node:fs';

const envFile = new URL('../.env', import.meta.url);
if (!process.env.NT_IGNORE_DOTENV && existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const env = process.env;
const list = (v) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const int = (v, dflt, min, max) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= min && n <= max ? n : dflt; };
const problems = [];

const production = env.NODE_ENV === 'production';
const testing = env.NODE_ENV === 'test';
const port = int(env.PORT, 5173, 0, 65535);

function origin(name, value) {
  try {
    const u = new URL(value);
    if (!/^https?:$/.test(u.protocol) || (u.pathname !== '/' && u.pathname !== '')) throw new Error();
    return u;
  } catch {
    problems.push(`${name} inválida ("${value}"). Use só protocolo e domínio, ex.: https://barbearia.agenda.com.br`);
    return new URL('http://localhost');
  }
}
// BASE_URL é o nome antigo de PUBLIC_URL
const publicUrl = origin('PUBLIC_URL', env.PUBLIC_URL || env.BASE_URL || `http://localhost:${port}`);
const adminUrl = origin('ADMIN_URL', env.ADMIN_URL || publicUrl.origin);

const googleClientId = (env.GOOGLE_CLIENT_ID || '').trim();
const googleClientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
const googleEnabled = Boolean(googleClientId && googleClientSecret);
if (Boolean(googleClientId) !== Boolean(googleClientSecret)) problems.push('Preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET juntos (só um deles está definido).');

// O modo demonstração é sempre EXPLÍCITO: nunca liga sozinho, nem por falta de credenciais.
const demoMode = env.DEMO_MODE === 'true';
if (production) {
  if (demoMode) problems.push('DEMO_MODE=true é proibido com NODE_ENV=production.');
  if (publicUrl.protocol !== 'https:') problems.push('Em produção PUBLIC_URL precisa ser https://.');
  if (adminUrl.protocol !== 'https:') problems.push('Em produção ADMIN_URL precisa ser https://.');
  if (!googleEnabled) problems.push('Em produção configure GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET (é a única forma de login).');
  if ((env.TOKEN_ENCRYPTION_KEY || '').length < 32) problems.push('Em produção defina TOKEN_ENCRYPTION_KEY com 32+ caracteres aleatórios (openssl rand -hex 32).');
}
if (problems.length) throw new Error(`Configuração inválida:\n  - ${problems.join('\n  - ')}`);

const dataDir = new URL('../data/', import.meta.url).pathname;
const google = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
  certs: 'https://www.googleapis.com/oauth2/v3/certs',
  calendar: 'https://www.googleapis.com/calendar/v3',
};
// Só nos testes automatizados: servidor OAuth falso local
if (testing && env.GOOGLE_FAKE_URL) for (const k of Object.keys(google)) google[k] = `${env.GOOGLE_FAKE_URL}/${k}`;

export const config = {
  port, production, testing, demoMode,
  publicOrigin: publicUrl.origin,
  adminOrigin: adminUrl.origin,
  publicHost: publicUrl.host.toLowerCase(),
  adminHost: adminUrl.host.toLowerCase(),
  https: publicUrl.protocol === 'https:' && adminUrl.protocol === 'https:',
  trustProxy: env.TRUST_PROXY === 'true',
  timezone: env.TIMEZONE || 'America/Sao_Paulo',

  // Dados fictícios e reais ficam em arquivos diferentes.
  dbFile: env.DB_FILE || `${dataDir}${demoMode ? 'demo.db' : 'agenda.db'}`,
  establishmentName: (env.ESTABLISHMENT_NAME || 'Meu estabelecimento').slice(0, 80),
  // Primeiro(s) administrador(es): entram com Google usando estes e-mails.
  ownerEmails: list(env.OWNER_EMAILS || env.ADMIN_EMAILS),

  googleClientId, googleClientSecret, googleEnabled, google,
  tokenKey: env.TOKEN_ENCRYPTION_KEY || '',

  holdMinutes: int(env.HOLD_MINUTES, 5, 1, 30),
  minNoticeMin: int(env.MIN_NOTICE_MIN, 30, 0, 10080),
  bookingWindowDays: int(env.BOOKING_WINDOW_DAYS, 30, 1, 120),
  logLevel: env.LOG_LEVEL || (testing ? 'error' : 'info'),

  sessions: {
    site: { absoluteMs: 30 * 86400_000, idleMs: 30 * 86400_000 },
    staff: { absoluteMs: 14 * 86400_000, idleMs: 3 * 86400_000 },
  },
};

// Todas as contas de data/hora do servidor usam o fuso do estabelecimento.
process.env.TZ = config.timezone;
