// Backup e restauração do banco (um arquivo só: cadastros, agendamentos, configurações e imagens).
//   npm run backup -- [destino.db] [--db caminho]      pode rodar com o servidor ligado
//   npm run restore -- <backup.db> [--db caminho]      exige o servidor parado; guarda o banco atual antes de trocar
// Toda cópia é aberta e conferida antes de ser dada como boa.
import { chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import './env.js';

const TABLES = ['clients', 'bookings', 'services', 'products', 'professionals', 'media'];
class Problem extends Error {}

/** Abre só para leitura e confere: integridade, relações e se é mesmo um banco da Agenda. */
export function inspect(file) {
  if (!existsSync(file)) throw new Problem(`Arquivo não encontrado: ${file}`);
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const bad = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check).filter((x) => x !== 'ok');
    if (bad.length) throw new Problem(`Banco danificado: ${bad.slice(0, 3).join('; ')}`);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Problem(`Banco com ${fk.length} relações quebradas`);
    const kind = db.prepare("SELECT value FROM instance WHERE key = 'kind'").get()?.value;
    const count = Object.fromEntries(TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
    const app = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'app'").get()?.value || '{}');
    return { kind, name: app.name || '', version: db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v, ...count };
  } catch (err) {
    throw err instanceof Problem ? err : new Problem(`${file} não é um banco válido da Agenda (${err.message})`);
  } finally { try { db?.close(); } catch { /* não chegou a abrir */ } }
}
const sync = (path) => { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

export function backup(file, dest) {
  if (!existsSync(file)) throw new Problem(`Banco não encontrado: ${file}`);
  if (existsSync(dest)) throw new Problem(`Já existe um arquivo em ${dest}. Escolha outro nome.`);
  mkdirSync(dirname(dest), { recursive: true });
  const db = new DatabaseSync(file);
  // Uma foto consistente, mesmo com o servidor gravando ao mesmo tempo
  try { db.exec('PRAGMA busy_timeout = 10000'); db.prepare('VACUUM INTO ?').run(dest); } finally { db.close(); }
  chmodSync(dest, 0o600);
  sync(dest);
  const info = inspect(dest);
  if (existsSync(`${file}.key`)) { copyFileSync(`${file}.key`, `${dest}.key`); chmodSync(`${dest}.key`, 0o600); }
  return info;
}

/** O servidor grava o próprio processo em <banco>.pid. Sobra de um encerramento brusco não conta. */
function running(file) {
  const pid = existsSync(`${file}.pid`) && Number(readFileSync(`${file}.pid`, 'utf8'));
  if (!pid) return false;
  // O número pode ter sido reaproveitado por outro programa depois de uma queda: no Linux dá para conferir quem é
  if (existsSync('/proc/self/cmdline')) { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('server/index.js'); } catch { return false; } }
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

export function restore(from, file) {
  if (resolve(from) === resolve(file)) throw new Problem('A origem e o destino são o mesmo arquivo');
  inspect(from);
  if (running(file)) throw new Problem(`O servidor está usando este banco. Pare o servidor antes de restaurar. (Se ele já estiver parado, apague ${file}.pid.)`);
  mkdirSync(dirname(file), { recursive: true });
  const ready = `${file}.restaurando-${process.pid}`;
  // Lê pelo SQLite, e não copiando o arquivo: se a origem ainda tiver um diário (-wal) ao lado, o que está nele vem junto
  const src = new DatabaseSync(from, { readOnly: true });
  try { src.prepare('VACUUM INTO ?').run(ready); } finally { src.close(); }
  chmodSync(ready, 0o600); sync(ready);
  const info = inspect(ready); // confere a cópia pronta, antes de mexer no banco atual
  const old = `${file}.antes-da-restauracao-${stamp()}`;
  let kept = null;
  // O diário (-wal) pertence ao banco antigo: vai junto com ele, senão contaminaria o restaurado
  for (const ext of ['', '-wal', '-shm']) if (existsSync(file + ext)) { renameSync(file + ext, old + ext); kept = old; }
  renameSync(ready, file);
  sync(dirname(file));
  if (existsSync(`${from}.key`)) { if (existsSync(`${file}.key`)) renameSync(`${file}.key`, `${old}.key`); copyFileSync(`${from}.key`, `${file}.key`); chmodSync(`${file}.key`, 0o600); }
  return { ...info, kept };
}

/* ── Linha de comando ── */
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2), at = args.indexOf('--db'), flag = at >= 0 ? args.splice(at, 2)[1] : null, [action, path] = args;
  const root = dirname(dirname(import.meta.filename)), file = resolve(flag || process.env.DB_FILE || join(root, 'data/agenda.db'));
  try {
    if (action === 'backup') {
      const dest = resolve(path || join(dirname(file), 'backups', `agenda-${stamp()}.db`)), i = backup(file, dest);
      console.log(`Origem: ${file}\nBackup conferido: ${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MB)\n  ${i.name}: ${i.clients} clientes, ${i.bookings} agendamentos, ${i.services} serviços, ${i.professionals} colaboradores, ${i.media} imagens`);
      console.log(existsSync(`${dest}.key`) ? '  A chave de cifra foi copiada para o arquivo .key ao lado. Guarde os dois.' : '  Guarde também a TOKEN_ENCRYPTION_KEY, em outro lugar: sem ela, as agendas Google precisam ser reconectadas.');
    } else if (action === 'restore' && path) {
      const i = restore(resolve(path), file);
      console.log(`Restaurado em ${file}\n  ${i.name}: ${i.clients} clientes, ${i.bookings} agendamentos, ${i.media} imagens${i.kept ? `\n  O banco anterior foi guardado em ${i.kept}` : ''}\n  Já pode iniciar o servidor.`);
    } else { console.log('Uso:\n  npm run backup -- [destino.db] [--db banco.db]\n  npm run restore -- <backup.db> [--db banco.db]'); process.exitCode = 1; }
  } catch (err) {
    if (!(err instanceof Problem) && err.code !== 'EACCES') throw err;
    console.error(`Não foi possível concluir: ${err.message}`); process.exitCode = 1;
  }
}
