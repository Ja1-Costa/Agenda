// Aplica as migrações pendentes. Usado pelo servidor ao iniciar e pela restauração, que ensaia tudo em uma cópia.
import { randomBytes } from 'node:crypto';
import { MIGRATIONS } from './migrations.js';

export const SCHEMA_VERSION = MIGRATIONS.at(-1).version;

export function pendingMigrations(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  // Bancos da v2 já têm as tabelas de base mas não têm o registro de migrations.
  const v2Existing = !applied.size && Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='slot_units'").get());
  return { applied, v2Existing, pending: MIGRATIONS.filter((m) => !applied.has(m.version)) };
}

/** Uma transação por versão. Se uma falhar, ela é desfeita e o erro sai com `version` e `done` (quantas já tinham passado). */
export function applyMigrations(db, { seal = () => { throw new Error('sem chave de cifra'); }, ownerEmails = [], upTo = SCHEMA_VERSION, onDone = () => {} } = {}) {
  const { v2Existing, pending } = pendingMigrations(db);
  db.exec('PRAGMA foreign_keys = OFF'); // necessário para reconstruir tabelas
  let firstAdmin = false, done = 0;
  for (const m of pending.filter((x) => x.version <= upTo)) {
    const run = () => {
      if (!(m.version === 1 && v2Existing)) db.exec(m.sql);
      m.run?.(db, {
        uid: (p = '') => p + randomBytes(9).toString('base64url'), seal, defaultSlug: 'principal', legacyAdminEmails: ownerEmails,
        firstAdmin: () => (ownerEmails.length || firstAdmin ? false : (firstAdmin = true)),
      });
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)').run(m.version, m.name, Date.now());
    };
    try {
      if (db.transact) db.transact(run);
      else { db.exec('BEGIN IMMEDIATE'); run(); db.exec('COMMIT'); }
    } catch (err) { if (!db.transact) db.exec('ROLLBACK'); throw Object.assign(err, { version: m.version, done }); }
    done++; onDone(m);
  }
  return done;
}
