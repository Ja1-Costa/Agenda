// Banco SQLite embutido no Node (node:sqlite), sem dependências externas.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { DEFAULT_TEMPLATES } from './defaults.js';
import { log } from './log.js';
import { applyMigrations, pendingMigrations, SCHEMA_VERSION } from './migrate.js';
import { claimDatabase, guardSessions } from './restore-guard.js';
import { checkVault, seal } from './vault.js';

mkdirSync(dirname(config.dbFile), { recursive: true });
claimDatabase(config.dbFile, (undone) => log.warn('db.restore_interrupted', { undone })); // não abre no meio de uma restauração
const isNewFile = !existsSync(config.dbFile);
export const db = new DatabaseSync(config.dbFile);
// WAL + synchronous FULL: uma confirmação respondida ao cliente já está gravada no disco.
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');

export const uid = (prefix = '') => prefix + randomBytes(9).toString('base64url');
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Transação com lock de escrita imediato: serializa escritores concorrentes. */
export function tx(fn) {
  if (db.transact) return db.transact(fn); // Cloudflare: lá a transação é uma chamada, não um comando (cloudflare/shims/sqlite.js)
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* ───────────── Migrations ───────────── */
function migrate() {
  const { applied, v2Existing, pending } = pendingMigrations(db), upgrade = applied.size > 0 || v2Existing;
  const newest = Math.max(0, ...applied);
  if (newest > SCHEMA_VERSION) throw new Error(`O banco é da versão ${newest}, e este programa conhece até a ${SCHEMA_VERSION}. Atualize o programa; não use uma versão antiga com este banco.`);
  if (!pending.length) return;
  let backup = null;
  if (upgrade) {
    backup = `${config.dbFile}.antes-da-v${pending[0].version}-${Date.now()}.bak`;
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    log.info('db.backup', { file: backup });
  }
  try {
    applyMigrations(db, { seal, ownerEmails: config.ownerEmails, onDone: (m) => log.info('db.migration', { version: m.version, name: m.name }) });
  } catch (err) {
    // A transação desta versão foi desfeita: o banco continua inteiro, na versão anterior
    log.error('db.migration_failed', { version: err.version, message: err.message });
    if (backup && !err.done) { rmSync(backup, { force: true }); backup = null; } // nada mudou: sem isto, cada nova subida deixaria outra cópia
    throw new Error(`A atualização do banco para a versão ${err.version} falhou e foi desfeita. Nada foi perdido: o banco continua na versão anterior${backup ? `, e há uma cópia em ${backup}` : ''}. Causa: ${err.message}`, { cause: err });
  }
  // Páginas livres ainda guardariam os tokens em texto puro das versões anteriores: reescreve o arquivo sem elas
  if (upgrade) db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE);');
  const broken = db.prepare('PRAGMA foreign_key_check').all();
  if (broken.length) log.warn('db.foreign_keys', { broken: broken.slice(0, 5) });
}
migrate();
checkVault(db, tx);
db.exec('PRAGMA foreign_keys = ON');
export const INSTANCE_ID = db.prepare("SELECT value FROM instance WHERE key = 'id'").get().value;
/** Conta cada entrada e saída, no banco e em um arquivo ao lado. É o que revela um banco que voltou no tempo (restore-guard.js). */
export const sessionsChanged = guardSessions(db, config.dbFile, INSTANCE_ID, (n) => log.warn('security.sessions_invalidated', { sessions: n, reason: 'older_database' }));

/* ───────────── Dados fictícios × reais ───────────── */
const kindNow = config.demoMode ? 'demo' : 'real';
const kindRow = db.prepare("SELECT value FROM instance WHERE key = 'kind'").get();
if (kindRow && kindRow.value !== kindNow) {
  throw new Error(`O banco ${config.dbFile} tem dados ${kindRow.value === 'demo' ? 'de demonstração' : 'reais'} e não pode ser aberto no modo ${kindNow === 'demo' ? 'demonstração' : 'real'}. Use outro DB_FILE.`);
}
if (!kindRow) {
  const fake = db.prepare('SELECT 1 FROM users WHERE demo = 1 LIMIT 1').get();
  if (fake && kindNow === 'real') throw new Error(`O banco ${config.dbFile} contém contas de demonstração. Comece com um banco novo (DB_FILE) para dados reais.`);
  db.prepare("INSERT INTO instance (key, value) VALUES ('kind', ?)").run(kindNow);
}

/* ───────────── Estabelecimento (um por instância) ───────────── */
if (!db.prepare('SELECT 1 FROM establishments LIMIT 1').get()) {
  if (config.demoMode) {
    const { seedDemo } = await import('./seed.js');
    tx(() => seedDemo(db));
    log.info('db.demo_seed');
  } else {
    tx(() => {
      db.prepare("INSERT INTO establishments (id, slug, name, created_at) VALUES ('est', 'principal', ?, ?)").run(config.establishmentName, Date.now());
      db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES ('est', 'app', ?)").run(JSON.stringify({ name: config.establishmentName }));
      DEFAULT_TEMPLATES.forEach((t, i) => db.prepare('INSERT INTO message_templates (id, establishment_id, reason, name, body, sort, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(uid('t_'), 'est', t.reason, t.name, t.body, i, Date.now()));
    });
    log.info('db.new_establishment', { name: config.establishmentName, newFile: isNewFile });
  }
}
/** O estabelecimento desta instância. As consultas continuam filtrando por ele. */
const active = db.prepare("SELECT id, slug, name FROM establishments WHERE status = 'active' ORDER BY created_at, rowid").all();
// Só um banco da antiga versão com vários estabelecimentos tem mais de um. Escolher em silêncio esconderia os dados dos outros.
if (active.length > 1 && !config.establishmentSlug) throw new Error(`Este banco tem ${active.length} estabelecimentos (${active.map((e) => e.slug).join(', ')}), e cada instância atende um. Faça uma cópia do banco para cada um e defina ESTABLISHMENT_SLUG em cada instância.`);
export const EST = (config.establishmentSlug ? active.find((e) => e.slug === config.establishmentSlug) : active[0])?.id;
if (!EST) throw new Error('Nenhum estabelecimento ativo neste banco.');

// OWNER_EMAILS: garante o acesso do(s) proprietário(s), inclusive na primeira execução
for (const email of config.demoMode ? [] : config.ownerEmails) {
  db.prepare(`INSERT INTO staff (id, establishment_id, email, role, created_at, created_by) VALUES (?,?,?, 'owner', ?, 'OWNER_EMAILS')
    ON CONFLICT(establishment_id, email) DO UPDATE SET role = 'owner', active = 1`).run(uid('st_'), EST, email, Date.now());
}

/* ───────────── Catálogo ───────────── */
const parseSvc = (r) => r && ({ ...r, active: !!r.active });
const linksOf = () => {
  const map = new Map();
  for (const r of db.prepare('SELECT pro_id, service_id FROM professional_services').all()) {
    if (!map.has(r.pro_id)) map.set(r.pro_id, []);
    map.get(r.pro_id).push(r.service_id);
  }
  return map;
};
const parsePro = (r, links) => r && ({ ...r, hours: JSON.parse(r.hours), breaks: JSON.parse(r.breaks), active: !!r.active, services: links.get(r.id) || [] });

export const getPros = (est, all = false) => { const l = linksOf(); return db.prepare(`SELECT * FROM professionals WHERE establishment_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, name`).all(est).map((r) => parsePro(r, l)); };
export const getPro = (est, id) => parsePro(db.prepare('SELECT * FROM professionals WHERE id = ? AND establishment_id = ?').get(id, est), linksOf());
export const getServices = (est, all = false) => db.prepare(`SELECT * FROM services WHERE establishment_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, name`).all(est).map(parseSvc);
export const getService = (est, id) => parseSvc(db.prepare('SELECT * FROM services WHERE id = ? AND establishment_id = ?').get(id, est));
export const getCategories = (est, kind) => db.prepare('SELECT * FROM categories WHERE establishment_id = ? AND kind = ? ORDER BY sort, name').all(est, kind)
  .map((c) => ({ id: c.id, name: c.name, active: !!c.active, sort: c.sort }));

/* ───────────── Configurações ───────────── */
export const DEFAULT_CRM = {
  minVisitsForHabit: 3,        // atendimentos realizados para usar a frequência do próprio cliente
  toleranceDays: 3,            // folga antes de considerar atraso
  dueSoonDays: 7,              // "retorno próximo" começa N dias antes da data esperada
  inactiveDays: 90,            // sem voltar há mais de N dias (e mais de 2× a frequência)
  contactCooldownDays: 7,      // carência entre contatos comerciais: mínimo de 7 dias, sem exceção
  attributionWindowDays: 14,   // retorno conta para o contato até N dias depois
  requireConsent: true,        // convites de retorno só para quem autorizou
};

/** A carência protege a relação com o cliente. Pode ser ampliada, nunca reduzida. */
export const MIN_COOLDOWN_DAYS = 7;

export const DEFAULT_SETTINGS = {
  name: 'Meu estabelecimento',
  logo: null,
  cover: null,
  brandColor: '#b91c3c',
  headline: 'Seu próximo horário a poucos toques.',
  about: 'Escolha o serviço, o profissional e o melhor horário para você.',
  phone: '', whatsapp: '', email: '',
  address: '', city: '', mapUrl: '',
  instagram: '', facebook: '', tiktok: '', website: '',
  hours: { 0: null, 1: ['09:00', '19:00'], 2: ['09:00', '19:00'], 3: ['09:00', '19:00'], 4: ['09:00', '19:00'], 5: ['09:00', '19:00'], 6: ['09:00', '17:00'] },
  defaultCommission: 40,
  requirePhone: false, // exigir WhatsApp de quem marca pelo aplicativo
  maxUpcoming: 3, // horários futuros por cliente, pelo aplicativo; 0 = sem limite
  cancelNoticeHours: 0, // o cliente cancela até a hora marcada; cada estabelecimento pode exigir antecedência
  crm: DEFAULT_CRM,
};

export function getSettings(est) {
  const row = db.prepare("SELECT value FROM settings WHERE establishment_id = ? AND key = 'app'").get(est);
  const saved = row ? JSON.parse(row.value) : {};
  const crm = {};
  for (const k of Object.keys(DEFAULT_CRM)) crm[k] = saved.crm?.[k] ?? DEFAULT_CRM[k];
  crm.contactCooldownDays = Math.max(MIN_COOLDOWN_DAYS, Number(crm.contactCooldownDays) || 0);
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = saved[k] ?? DEFAULT_SETTINGS[k];
  return { ...out, crm };
}
/** Partes da configuração inicial que alguém já salvou (valores padrão não contam como configurados). */
export const setupDone = (est) => JSON.parse(db.prepare("SELECT value FROM settings WHERE establishment_id = ? AND key = 'setup'").get(est)?.value || '[]');
export function markSetup(est, part) {
  const parts = setupDone(est);
  if (!parts.includes(part)) db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'setup', ?) ON CONFLICT(establishment_id, key) DO UPDATE SET value = excluded.value").run(est, JSON.stringify([...parts, part]));
}
export function saveSettings(est, s) {
  db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'app', ?) ON CONFLICT(establishment_id, key) DO UPDATE SET value = excluded.value")
    .run(est, JSON.stringify(s));
}

/** Comissão em vigor: regra do serviço → padrão do colaborador → padrão da casa. */
/** Comissão em centavos inteiros: o mesmo cálculo na previsão e na baixa, para as partes fecharem com o total. */
export const commissionOf = (price, pct) => Math.round((Math.round(price * 100) * pct) / 100) / 100;
export function commissionResolver(est) {
  const { defaultCommission } = getSettings(est);
  const rules = new Map(db.prepare('SELECT * FROM commission_rules').all().map((r) => [`${r.pro_id}:${r.service_id}`, r.percent]));
  return (proId, serviceId) => rules.get(`${proId}:${serviceId}`) ?? rules.get(`${proId}:*`) ?? defaultCommission;
}
