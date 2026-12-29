// Configuração lida de variáveis de ambiente (ou do arquivo .env na raiz).
import { existsSync, readFileSync } from 'node:fs';

const envFile = new URL('../.env', import.meta.url);
if (existsSync(envFile) && !process.env.NT_IGNORE_DOTENV) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const env = process.env;
const list = (v) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const port = Number(env.PORT) || 5173;
const production = env.NODE_ENV === 'production';
const googleClientId = env.GOOGLE_CLIENT_ID || '';
const googleClientSecret = env.GOOGLE_CLIENT_SECRET || '';
const googleEnabled = Boolean(googleClientId && googleClientSecret);
const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/$/, '');
const https = baseUrl.startsWith('https://');
const rootDomain = (env.ROOT_DOMAIN || '').toLowerCase();   // ex.: agenda.com.br (vazio = desenvolvimento local)
const portSuffix = (() => { const p = new URL(baseUrl).port; return p ? `:${p}` : ''; })();

export const config = {
  port,
  production,
  baseUrl,
  https,
  protocol: https ? 'https' : 'http',
  portSuffix,
  timezone: env.TIMEZONE || 'America/Sao_Paulo',
  dbFile: env.DB_FILE || new URL('../data/agenda.db', import.meta.url).pathname,

  /* Hosts. Em produção, cada estabelecimento responde em <slug>.ROOT_DOMAIN;
     o painel em ADMIN_HOST e a plataforma em PLATFORM_HOST. Localmente tudo roda em localhost
     (painel em /painel, plataforma em /plataforma) e também em <slug>.localhost / painel.localhost. */
  rootDomain,
  adminHost: (env.ADMIN_HOST || (rootDomain ? `painel.${rootDomain}` : 'painel.localhost')).toLowerCase(),
  platformHost: (env.PLATFORM_HOST || (rootDomain ? `plataforma.${rootDomain}` : 'plataforma.localhost')).toLowerCase(),
  // O Google não aceita curinga em URIs de redirecionamento: o login público tem um callback central.
  publicAuthHost: (env.PUBLIC_AUTH_HOST || (rootDomain ? `entrar.${rootDomain}` : new URL(baseUrl).hostname)).toLowerCase(),
  devHosts: rootDomain ? [] : ['localhost', '127.0.0.1', '[::1]'],
  defaultEstablishment: (env.DEFAULT_ESTABLISHMENT || 'navalha-tinta').toLowerCase(),

  googleClientId,
  googleClientSecret,
  googleEnabled,

  platformAdminEmails: list(env.PLATFORM_ADMIN_EMAILS),
  legacyAdminEmails: list(env.ADMIN_EMAILS), // v2: viram proprietários do estabelecimento migrado

  // Dados e contas de demonstração: só fora de produção.
  demoMode: env.DEMO_MODE ? env.DEMO_MODE === 'true' : (!googleEnabled && !production),

  holdMinutes: Number(env.HOLD_MINUTES) || 5,
  minNoticeMin: Number(env.MIN_NOTICE_MIN) || 30,
  bookingWindowDays: Number(env.BOOKING_WINDOW_DAYS) || 21,

  sessions: {
    site: { absoluteMs: 30 * 86400_000, idleMs: 30 * 86400_000 },
    staff: { absoluteMs: 12 * 3600_000, idleMs: 2 * 3600_000 },
    platform: { absoluteMs: 8 * 3600_000, idleMs: 3600_000 },
  },
};

if (production && config.demoMode) {
  throw new Error('DEMO_MODE não pode ser usado com NODE_ENV=production (dados fictícios em produção).');
}
if (production && !https) console.warn('[aviso] Em produção use BASE_URL com https:// para cookies Secure.');

// Todas as contas de data/hora do servidor usam o fuso do estúdio.
process.env.TZ = config.timezone;
