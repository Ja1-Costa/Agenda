// O que protege o banco de uma restauração: quem pode abri-lo, como desfazer uma troca interrompida e quais sessões ainda valem.
import { copyFileSync, existsSync, fsyncSync, linkSync, openSync, closeSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const EXTS = ['', '-wal', '-shm', '-journal'];
export const syncPath = (path) => { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };
const journalOf = (file) => `${file}.restaurando.json`;
const ino = (f) => (existsSync(f) ? statSync(f).ino : null);
const linkOrCopy = (a, b) => { try { linkSync(a, b); } catch { copyFileSync(a, b); } };

/* ───────────── Um dono por vez ───────────── */
/**
 * O servidor segura esta trava enquanto está no ar, e a restauração, enquanto trabalha. É uma trava do sistema operacional (a do
 * próprio SQLite, em um arquivo à parte): se o processo morrer de qualquer jeito, ela some junto. Devolve null se já tem dono.
 */
export function holdDatabase(file) {
  const db = new DatabaseSync(`${file}.trava`);
  try { db.exec('BEGIN EXCLUSIVE'); } catch (err) { db.close(); if (/locked|busy/i.test(err.message)) return null; throw err; }
  return () => { try { db.close(); } catch { /* já solta */ } };
}
/** Referência permanente: sem ela, o Node recolhe o objeto da memória e a trava se solta com o servidor no ar. */
const held = [];
/** Servidores de versões anteriores só deixavam o número do processo. */
export function serverRunning(file) {
  const pid = existsSync(`${file}.pid`) && Number(readFileSync(`${file}.pid`, 'utf8'));
  if (!pid || pid === process.pid) return false;
  if (existsSync('/proc/self/cmdline')) { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('server/index.js'); } catch { return false; } }
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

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
export const restoring = (file) => existsSync(journalOf(file));
/** Só para quem tem a trava. Se há anotação de uma troca que ninguém está fazendo, ela foi interrompida: desfaz. */
export function recoverSwap(file) {
  const j = readJournal(file);
  if (!j) return null;
  const undone = undoSwap(file, j);
  // A troca já tinha acontecido e só faltava a chave dos segredos
  if (existsSync(`${file}.key.nova`)) { if (undone) rmSync(`${file}.key.nova`); else renameSync(`${file}.key.nova`, `${file}.key`); }
  rmSync(journalOf(file), { force: true });
  return { undone };
}
export function noteSwap(file, old) {
  writeFileSync(journalOf(file), JSON.stringify({ pid: process.pid, at: Date.now(), old, ino: ino(file) }), { mode: 0o600 }); syncPath(journalOf(file)); syncPath(dirname(file));
  return () => rmSync(journalOf(file), { force: true });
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

/** O servidor chama antes de abrir o banco, e segura a trava até sair. */
export function claimDatabase(file, onRecovered) {
  const free = serverRunning(file) ? null : holdDatabase(file);
  held.push(free);
  if (!free) throw new Error(restoring(file) ? 'Há uma restauração em andamento neste banco. Espere ela terminar e inicie de novo.' : 'Este banco já está em uso por outro servidor da Agenda. Encerre-o antes de iniciar este.');
  const done = recoverSwap(file);
  if (done) onRecovered(done.undone);
  const pid = `${file}.pid`;
  try { writeFileSync(pid, String(process.pid)); } catch { /* informativo */ }
  process.once('exit', () => { try { if (readFileSync(pid, 'utf8') === String(process.pid)) rmSync(pid); } catch { /* já não existe */ } });
}

/* ───────────── Sessões: um banco mais antigo nunca traz de volta quem já saiu ───────────── */
const guardFile = (file) => `${file}.sessoes.json`;
export const readGuard = (file) => { try { return JSON.parse(readFileSync(guardFile(file), 'utf8')); } catch { return null; } };
export function writeGuard(file, instance, seq) {
  writeFileSync(`${guardFile(file)}.novo`, JSON.stringify({ instance, seq }), { mode: 0o600 });
  renameSync(`${guardFile(file)}.novo`, guardFile(file));
}
/**
 * O banco voltou no tempo. Fila, avisos e reservas eram daquele momento, e o Google precisa ser comparado antes de qualquer envio.
 * Todo colaborador entra na conferência, mesmo sem agenda conectada agora: se conectar depois, compara primeiro.
 */
export function markRestored(db, { at, backupAt, carried }) {
  db.exec("DELETE FROM slot_units WHERE kind = 'hold'; DELETE FROM holds; DELETE FROM sync_jobs; DELETE FROM agenda_conflicts; DELETE FROM alert_acks; DELETE FROM external_busy; DELETE FROM restore_items; DELETE FROM reconcile_state; DELETE FROM crm_interactions WHERE status = 'pending'; DELETE FROM instance WHERE key = 'backup_at'");
  db.exec('INSERT INTO reconcile_state (user_id, pro_id) SELECT user_id, pro_id FROM staff WHERE active = 1 AND pro_id IS NOT NULL AND user_id IS NOT NULL');
  const set = db.prepare('INSERT INTO instance (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries({ restored_at: at, restored_backup_at: backupAt, restored_carried: carried ? 1 : 0, restored_ack: 0 })) set.run(k, String(v));
}
/** Até quando vão os dados de um banco que não diz quando foi copiado. */
export const lastActivity = (db) => db.prepare('SELECT MAX(at) AS at FROM (SELECT MAX(created_at) AS at FROM audit_log UNION ALL SELECT MAX(created_at) FROM bookings UNION ALL SELECT MAX(updated_at) FROM clients)').get().at || 0;

export const wipeSessions = (db) => { const n = db.prepare('DELETE FROM sessions').run().changes; db.exec('DELETE FROM oauth_states'); return n; };

/**
 * Cada entrada, saída ou revogação aumenta um contador no banco e no arquivo ao lado. O arquivo não faz parte do backup: se o banco
 * aberto estiver atrás dele (restaurado, copiado à mão ou voltado por outro meio), todas as sessões dele são descartadas.
 */
export function guardSessions(db, file, instance, onStale) {
  const get = () => Number(db.prepare("SELECT value FROM instance WHERE key = 'session_seq'").get()?.value || 0);
  const set = (n) => { db.prepare("INSERT INTO instance (key, value) VALUES ('session_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n)); writeGuard(file, instance, n); };
  const g = readGuard(file), seq = get();
  if (!g || g.instance !== instance || seq < g.seq) {
    const n = wipeSessions(db), older = g?.instance === instance && seq < g.seq;
    // Trocado à mão, sem o comando: vale o mesmo cuidado de uma restauração, inclusive o aviso para conferir as Permissões
    if (older) markRestored(db, { at: Date.now(), backupAt: Number(db.prepare("SELECT value FROM instance WHERE key = 'backup_at'").get()?.value) || lastActivity(db), carried: false });
    if (n || older) onStale(n);
    set(Math.max(seq, g?.seq || 0) + 1);
  }
  return () => set(get() + 1);
}
