// O que protege o banco de uma restauração: quem pode abri-lo, como desfazer uma troca interrompida e quais sessões ainda valem.
import { copyFileSync, existsSync, fsyncSync, linkSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const EXTS = ['', '-wal', '-shm', '-journal'];
export const syncPath = (path) => { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };
const journalOf = (file) => `${file}.restaurando.json`;
const ino = (f) => (existsSync(f) ? statSync(f).ino : null);
const linkOrCopy = (a, b) => { try { linkSync(a, b); } catch { copyFileSync(a, b); } };

/** O processo existe e é mesmo o programa esperado? O número pode ter sido reaproveitado depois de uma queda. */
function alive(pid, program) {
  if (!pid) return false;
  if (existsSync('/proc/self/cmdline')) { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(program); } catch { return false; } }
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
export const serverRunning = (file) => existsSync(`${file}.pid`) && alive(Number(readFileSync(`${file}.pid`, 'utf8')), 'server/index.js');

/* ───────────── Troca do banco: anotada antes de começar, desfeita se não terminar ───────────── */
const readJournal = (file) => { try { return JSON.parse(readFileSync(journalOf(file), 'utf8')); } catch { return existsSync(journalOf(file)) ? {} : null; } };

/** Volta ao estado anterior, a não ser que o banco novo já tenha entrado no lugar. Devolve true se desfez alguma coisa. */
export function undoSwap(file, j) {
  const swapped = j.old && existsSync(file) && ino(file) !== j.ino;
  if (j.old && !swapped) for (const e of EXTS) {
    if (!existsSync(j.old + e)) continue;
    if (existsSync(file + e)) rmSync(j.old + e, { force: true }); else renameSync(j.old + e, file + e);
  }
  return !swapped;
}
/** Uma por vez, por banco. `file` fica reservado até o fim, inclusive contra a subida do servidor. */
export function lockForRestore(file, old) {
  const mine = JSON.stringify({ pid: process.pid, at: Date.now(), old, ino: ino(file) });
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(journalOf(file), mine, { flag: 'wx', mode: 0o600 }); syncPath(journalOf(file)); return () => rmSync(journalOf(file), { force: true }); } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const j = readJournal(file);
      if (!j || alive(j.pid, 'backup.js') || (!j.pid && Date.now() - statSync(journalOf(file)).mtimeMs < 10_000)) return null;
      undoSwap(file, j); rmSync(journalOf(file), { force: true });
    }
  }
  return null;
}
/** Coloca `ready` no lugar de `file`. O anterior continua existindo em `old` o tempo todo: não há instante sem banco. */
export function swapDatabase(file, ready, old, step = () => {}) {
  for (const e of EXTS) if (existsSync(file + e)) linkOrCopy(file + e, old + e);
  syncPath(dirname(file)); step('guardado');
  // O diário (-wal) é do banco antigo. Ao lado do restaurado, o corromperia, mesmo que o banco em si tenha sumido.
  for (const e of EXTS.slice(1)) rmSync(file + e, { force: true });
  step('antes-da-troca');
  renameSync(ready, file); syncPath(dirname(file)); step('depois-da-troca');
}
export function rollbackSwap(file, old, before) {
  if (before === null) { for (const e of EXTS) rmSync(file + e, { force: true }); return; }
  for (const e of EXTS.slice(1)) rmSync(file + e, { force: true });
  for (const e of [...EXTS.slice(1), '']) if (existsSync(old + e)) renameSync(old + e, file + e);
  syncPath(dirname(file));
}

/** O servidor chama antes de abrir. Primeiro se anuncia, depois olha: junto com a ordem inversa da restauração, um dos dois sempre vê o outro. */
export function claimDatabase(file, onRecovered) {
  try { writeFileSync(`${file}.pid`, String(process.pid)); } catch { /* sem permissão: o SQLite dirá o motivo ao abrir */ }
  const j = readJournal(file);
  if (!j) return;
  if (alive(j.pid, 'backup.js')) { rmSync(`${file}.pid`, { force: true }); throw new Error('Há uma restauração em andamento neste banco. Espere ela terminar e inicie de novo.'); }
  const undone = undoSwap(file, j);
  rmSync(journalOf(file), { force: true });
  onRecovered(undone);
}

/* ───────────── Sessões: um banco mais antigo nunca traz de volta quem já saiu ───────────── */
const guardFile = (file) => `${file}.sessoes.json`;
export const readGuard = (file) => { try { return JSON.parse(readFileSync(guardFile(file), 'utf8')); } catch { return null; } };
export function writeGuard(file, instance, seq) {
  writeFileSync(`${guardFile(file)}.novo`, JSON.stringify({ instance, seq }), { mode: 0o600 });
  renameSync(`${guardFile(file)}.novo`, guardFile(file));
}
export const wipeSessions = (db) => { const n = db.prepare('DELETE FROM sessions').run().changes; db.exec('DELETE FROM oauth_states'); return n; };

/**
 * Cada entrada, saída ou revogação aumenta um contador no banco e no arquivo ao lado. O arquivo não faz parte do backup: se o banco
 * aberto estiver atrás dele (restaurado, copiado à mão ou voltado por outro meio), todas as sessões dele são descartadas.
 */
export function guardSessions(db, file, instance, onStale) {
  const get = () => Number(db.prepare("SELECT value FROM instance WHERE key = 'session_seq'").get()?.value || 0);
  const set = (n) => { db.prepare("INSERT INTO instance (key, value) VALUES ('session_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n)); writeGuard(file, instance, n); };
  const g = readGuard(file), seq = get();
  if (!g || g.instance !== instance || seq < g.seq) { const n = wipeSessions(db); if (n) onStale(n); set(Math.max(seq, g?.seq || 0) + 1); }
  return () => set(get() + 1);
}
