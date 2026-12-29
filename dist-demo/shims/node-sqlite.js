// node:sqlite (DatabaseSync) sobre sql.js (SQLite em WebAssembly).
const SQL = globalThis.__SQL;
const norm = (args) => args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : typeof v === 'bigint' ? Number(v) : v));

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; }
  stmt() { return this.db._cache(this.sql); }
  get(...args) {
    const s = this.stmt(); s.bind(norm(args));
    const row = s.step() ? s.getAsObject() : undefined;
    s.reset();
    return row;
  }
  all(...args) {
    const s = this.stmt(); s.bind(norm(args));
    const rows = [];
    while (s.step()) rows.push(s.getAsObject());
    s.reset();
    return rows;
  }
  run(...args) {
    const s = this.stmt(); s.bind(norm(args));
    s.step(); s.reset();
    globalThis.__NT_DIRTY?.();
    return { changes: this.db.raw.getRowsModified() };
  }
}

export class DatabaseSync {
  constructor() {
    this.raw = globalThis.__NT_DB_BYTES ? new SQL.Database(globalThis.__NT_DB_BYTES) : new SQL.Database();
    this.cache = new Map();
    globalThis.__NT_DB = this.raw;
    // export() do sql.js libera as consultas preparadas e volta os PRAGMAs ao padrão
    globalThis.__NT_CLEAR_CACHE = () => { this.cache.clear(); this.raw.exec('PRAGMA foreign_keys = ON'); };
  }
  _cache(sql) {
    let s = this.cache.get(sql);
    if (!s) { s = this.raw.prepare(sql); this.cache.set(sql, s); }
    return s;
  }
  exec(sql) {
    if (/^\s*PRAGMA journal_mode|^\s*PRAGMA busy_timeout/i.test(sql)) return;
    // Mudanças de esquema invalidam statements preparados
    if (/\b(CREATE|DROP|ALTER)\b/i.test(sql)) { for (const s of this.cache.values()) s.free(); this.cache.clear(); }
    this.raw.exec(sql);
    globalThis.__NT_DIRTY?.();
  }
  prepare(sql) { return new Statement(this, sql); }
}
