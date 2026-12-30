// node:sqlite (DatabaseSync) sobre o SQLite do objeto durável. As duas interfaces são síncronas, então as consultas não mudam.
import { storage } from './state.js';

const MAIN = '/dados/teuritmo.db';
const value = (v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : typeof v === 'bigint' ? Number(v) : v);
const row = (r) => { for (const k in r) if (r[k] instanceof ArrayBuffer) r[k] = new Uint8Array(r[k]); return r; };

class Statement {
  constructor(sql) { this.sql = sql; }
  exec(args) { return storage().sql.exec(this.sql, ...args.map(value)); }
  get(...args) { const r = this.exec(args).next(); return r.done ? undefined : row(r.value); }
  all(...args) { return this.exec(args).toArray().map(row); }
  // rowsWritten conta também os índices; changes() é o número de linhas, como no Node
  run(...args) { this.exec(args).toArray(); return { changes: storage().sql.exec('SELECT changes() AS n').one().n }; }
}

export class DatabaseSync {
  constructor(file) { this.main = file === MAIN; }
  prepare(sql) { return new Statement(sql); }
  /** Grava tudo ou nada. Uma falha dentro da função desfaz o que ela fez. */
  transact(fn) { return storage().transactionSync(fn); }
  exec(sql) {
    if (!this.main) return; // a trava entre processos não existe aqui: o Cloudflare garante um objeto só
    if (/^\s*BEGIN IMMEDIATE;\s*ROLLBACK\s*$/i.test(sql)) { storage().transactionSync(() => {}); return; }
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(sql)) throw new Error('Use transact(): transação por comando não existe no Cloudflare');
    if (/^\s*PRAGMA (journal_mode|foreign_keys|wal_checkpoint)|^\s*VACUUM/i.test(sql)) return; // chaves estrangeiras já vêm ligadas
    storage().sql.exec(sql).toArray();
  }
  close() {}
}
