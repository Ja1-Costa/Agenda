// node:sqlite (DatabaseSync) sobre o SQLite oficial compilado para WebAssembly (sql.js).
const SQL = globalThis.__SQL, norm = (a) => a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : typeof v === 'bigint' ? Number(v) : v));
class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; }
  open(args) { const s = this.db.cached(this.sql); s.reset(); s.bind(norm(args)); return s; }
  get(...a) { const s = this.open(a); try { return s.step() ? s.getAsObject() : undefined; } finally { s.reset(); this.touch(); } }
  all(...a) { const s = this.open(a), rows = []; try { while (s.step()) rows.push(s.getAsObject()); return rows; } finally { s.reset(); this.touch(); } }
  run(...a) { const s = this.open(a); try { s.step(); return { changes: this.db.raw.getRowsModified() }; } finally { s.reset(); this.touch(); } }
  touch() { if (!/^\s*(SELECT|PRAGMA|WITH[^;]*SELECT)/i.test(this.sql)) globalThis.__SIM_DIRTY?.(); }
}
export class DatabaseSync {
  constructor(file) {
    const main = file === '/dados/demo.db', saved = main && globalThis.__SIM_DB_BYTES;
    this.raw = saved ? new SQL.Database(saved) : new SQL.Database(); this.cache = new Map();
    if (!main) return;
    globalThis.__SIM_FILES?.set(file, new Uint8Array(1)); // "o arquivo existe"
    globalThis.__SIM_EXPORT = () => { this.clear(); const b = this.raw.export(); this.raw.exec('PRAGMA foreign_keys = ON'); return b; };
  }
  get isTransaction() { try { this.raw.exec('SAVEPOINT x; RELEASE x'); } catch { return true; } return false; }
  clear() { for (const s of this.cache.values()) s.free(); this.cache.clear(); }
  cached(sql) { let s = this.cache.get(sql); if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); } return s; }
  exec(sql) { if (/^\s*PRAGMA journal_mode/i.test(sql)) return; if (/\b(CREATE|DROP|ALTER|VACUUM)\b/i.test(sql)) this.clear(); this.raw.exec(sql); }
  prepare(sql) { return new Statement(this, sql); }
  close() { this.clear(); this.raw.close(); }
}
