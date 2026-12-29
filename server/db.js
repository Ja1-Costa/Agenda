// Banco SQLite embutido no Node (node:sqlite), sem dependências externas.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { MIGRATIONS } from './migrations.js';

mkdirSync(dirname(config.dbFile), { recursive: true });
export const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

export const uid = (prefix = '') => prefix + randomBytes(9).toString('base64url');
export const token = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Transação com lock de escrita imediato: serializa escritores concorrentes. */
export function tx(fn) {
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
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  // Bancos da v2 já têm as tabelas de base mas não têm o registro de migrations.
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const v2Existing = !applied.size && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slot_units'").get();
  db.exec('PRAGMA foreign_keys = OFF'); // necessário para reconstruir tabelas
  let firstAdmin = false;
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    tx(() => {
      if (!(m.version === 1 && v2Existing)) db.exec(m.sql);
      m.run?.(db, {
        uid, defaultSlug: config.defaultEstablishment, legacyAdminEmails: config.legacyAdminEmails,
        firstAdmin: () => (config.legacyAdminEmails.length || firstAdmin ? false : (firstAdmin = true)),
      });
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)').run(m.version, m.name, Date.now());
    });
    console.log(`[db] migration ${m.version} aplicada: ${m.name}`);
  }
  const broken = db.prepare('PRAGMA foreign_key_check').all();
  if (broken.length) console.warn('[db] referências inválidas após migration:', broken.slice(0, 5));
  db.exec('PRAGMA foreign_keys = ON');
}
migrate();

/* ───────────── Estabelecimentos ───────────── */
export const getEstablishment = (id) => db.prepare('SELECT * FROM establishments WHERE id = ?').get(id);
export const establishmentBySlug = (slug) => db.prepare('SELECT * FROM establishments WHERE slug = ?').get(slug);
export const establishmentByDomain = (host) => db.prepare('SELECT * FROM establishments WHERE custom_domain = ?').get(host);

/* ───────────── Catálogo (sempre filtrado por estabelecimento) ───────────── */
const parsePro = (r) => r && ({
  ...r, specialties: JSON.parse(r.specialties), hours: JSON.parse(r.hours), breaks: JSON.parse(r.breaks), active: !!r.active,
});
const parseSvc = (r) => r && ({ ...r, active: !!r.active });

export const getPros = (est, all = false) => db.prepare(`SELECT * FROM professionals WHERE establishment_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, name`).all(est).map(parsePro);
export const getPro = (est, id) => parsePro(db.prepare('SELECT * FROM professionals WHERE id = ? AND establishment_id = ?').get(id, est));
export const getServices = (est, all = false) => db.prepare(`SELECT * FROM services WHERE establishment_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, name`).all(est).map(parseSvc);
export const getService = (est, id) => parseSvc(db.prepare('SELECT * FROM services WHERE id = ? AND establishment_id = ?').get(id, est));

/* ───────────── Configurações ───────────── */
export const DEFAULT_CRM = {
  minVisitsForHabit: 3,        // atendimentos realizados para usar o intervalo pessoal
  defaultIntervalDays: 30,     // quando nem o serviço tem frequência definida
  tolerancePct: 0.25,          // folga sobre o intervalo antes de considerar atraso
  toleranceMinDays: 3,
  dueSoonDays: 5,              // "próximo do retorno" começa N dias antes da data provável
  inactiveMultiplier: 3,       // inativo quando passa de N × intervalo …
  inactiveMinDays: 60,         // … e de pelo menos estes dias
  recoveredWindowDays: 60,     // "recuperado" vale por estes dias após o retorno
  contactCooldownDays: 7,      // evita contatos repetidos
  attributionWindowDays: 14,   // retorno "assistido" até N dias após o contato
  requireConsentForMarketing: true,
  autoCompleteHours: 2,        // atendimento passado vira "realizado" após N horas (se não marcado como falta)
};

export const DEFAULT_SETTINGS = {
  studioName: 'Meu estabelecimento',
  monogram: 'AG',
  heroTitle: 'Seu horário na régua, do corte à tattoo.',
  heroHighlight: 'na régua',
  heroSubtitle: 'Escolha o profissional, o serviço e o melhor horário. A confirmação cai direto no seu Google Agenda.',
  theme: 'dark',
  accentBarber: '#e0a84f',
  accentTattoo: '#ec4a7b',
  radius: 'soft',
  font: 'classic',
  categories: { barber: true, tattoo: true },
  defaultCommission: 40,
  tattooDepositNote: true,
  cancelNoticeHours: 2,        // cliente pode cancelar/reagendar até N horas antes
  requireMfaPrivileged: false, // exige MFA de proprietário e gerente
  crm: DEFAULT_CRM,
};

export function getSettings(est) {
  const row = db.prepare("SELECT value FROM settings WHERE establishment_id = ? AND key = 'app'").get(est);
  const saved = row ? JSON.parse(row.value) : {};
  return { ...DEFAULT_SETTINGS, ...saved, crm: { ...DEFAULT_CRM, ...(saved.crm || {}) } };
}
export function saveSettings(est, s) {
  db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'app', ?) ON CONFLICT(establishment_id, key) DO UPDATE SET value = excluded.value")
    .run(est, JSON.stringify(s));
}

/* ───────────── Dados de demonstração (nunca em produção) ───────────── */
if (config.demoMode && !db.prepare('SELECT 1 FROM establishments LIMIT 1').get()) {
  const { seedDemo } = await import('./seed.js');
  tx(() => seedDemo(db));
  console.log('[db] dados de demonstração criados');
}
