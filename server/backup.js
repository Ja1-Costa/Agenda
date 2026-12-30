// Backup, conferência e restauração do banco (um arquivo só: cadastros, agendamentos, configurações e imagens).
//   npm run backup                                 com o servidor ligado; grava em BACKUP_DIR e aplica a retenção
//   npm run backup:verify -- <arquivo>             abre, decifra e confere, sem alterar nada
//   npm run restore -- <arquivo> --to <novo.db>    restaura em um arquivo novo (ambiente isolado)
//   npm run restore -- <arquivo> --replace         troca o banco da instância: exige o servidor parado e guarda o atual
// Opções: --db <banco>  --dir <pasta>  --keep <n>. Toda cópia é aberta e conferida antes de ser dada como boa.
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import './env.js';
import { decrypt, encrypt, makeKey, splitKeys } from './keys.js';

const TABLES = { clients: 'clientes', bookings: 'agendamentos', services: 'serviços', products: 'produtos', professionals: 'colaboradores', crm_interactions: 'contatos do CRM', media: 'imagens' };
const MAGIC = 'AGENDABK1:';
export class Problem extends Error {}

const sync = (path) => { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Nome e marca do banco de origem: duas instâncias na mesma pasta não se confundem nem apagam as cópias uma da outra. */
const idOf = (file) => `${basename(file).replace(/\.db$/, '').replace(/[^\w-]/g, '_')}-${createHash('sha256').update(resolve(file)).digest('hex').slice(0, 6)}`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23); // com milésimos: a ordem alfabética é a ordem de criação
const backupKeys = () => [process.env.BACKUP_ENCRYPTION_KEY, ...splitKeys(process.env.BACKUP_ENCRYPTION_KEYS_OLD)].filter(Boolean).map((s) => {
  if (s.trim().length < 32) throw new Problem('BACKUP_ENCRYPTION_KEY precisa de 32+ caracteres aleatórios (openssl rand -hex 32)');
  return makeKey(s.trim(), 'agenda-backup');
});

/** Abre só para leitura e confere: integridade, relações, horários e se é mesmo um banco da Agenda. */
export function inspect(file) {
  if (!existsSync(file)) throw new Problem(`Arquivo não encontrado: ${file}`);
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const bad = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check).filter((x) => x !== 'ok');
    if (bad.length) throw new Problem(`Banco danificado: ${bad.slice(0, 3).join('; ')}`);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    if (fk.length) throw new Problem(`Banco com ${fk.length} relações quebradas`);
    const loose = db.prepare("SELECT COUNT(*) AS n FROM slot_units u WHERE u.kind = 'booking' AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = u.ref)").get().n;
    if (loose) throw new Problem(`Banco com ${loose} horários ocupados sem agendamento`);
    const count = Object.fromEntries(Object.keys(TABLES).map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
    const app = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'app'").get()?.value || '{}');
    return { name: app.name || '', version: db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v, ...count };
  } catch (err) {
    throw err instanceof Problem ? err : new Problem(`${file} não é um banco válido da Agenda (${err.message})`);
  } finally { try { db?.close(); } catch { /* não chegou a abrir */ } }
}
const summary = (i) => `${i.name || 'Sem nome'}: ${Object.entries(TABLES).map(([t, l]) => `${i[t]} ${l}`).join(', ')}`;

/** Grava uma foto consistente em `out`, inclusive do que ainda só está no diário (-wal). Nunca copia o arquivo direto. */
function snapshot(file, out, readOnly = false) {
  const db = new DatabaseSync(file, { readOnly });
  try { db.exec('PRAGMA busy_timeout = 10000'); db.prepare('VACUUM INTO ?').run(out); } finally { db.close(); }
  chmodSync(out, 0o600); sync(out);
}
const isEncrypted = (file) => { const fd = openSync(file, 'r'), b = Buffer.alloc(MAGIC.length); try { readSync(fd, b, 0, b.length, 0); return b.toString() === MAGIC; } finally { closeSync(fd); } };

/* Conteúdo aberto só existe ao lado do próprio banco, nunca na pasta das cópias (que pode estar sincronizada com outro lugar). */
const TEMP = /^\.agenda-tmp-(\d+)-/;
const tempIn = (dir) => join(dir, `.agenda-tmp-${process.pid}-${randomBytes(4).toString('hex')}.db`);
const drop = (f) => { for (const e of ['', '-wal', '-shm', '-journal']) rmSync(f + e, { force: true }); };
/** Uma interrupção forçada pode deixar um temporário para trás: a próxima operação apaga os de processos que já terminaram. */
function sweepTemps(dir) {
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const pid = Number(TEMP.exec(f)?.[1]);
    if (!pid || pid === process.pid) continue;
    try { process.kill(pid, 0); } catch (err) { if (err.code === 'ESRCH') rmSync(join(dir, f), { force: true }); }
  }
}
function decode(file) {
  const raw = readFileSync(file), at = raw.indexOf('\n'), head = raw.subarray(0, at + 1).toString(), kid = head.slice(MAGIC.length, -1);
  const key = backupKeys().find((k) => k.kid === kid);
  if (!key) throw new Problem(`Este backup foi cifrado com outra chave (${kid}). Defina a BACKUP_ENCRYPTION_KEY usada na época, ou inclua-a em BACKUP_ENCRYPTION_KEYS_OLD.`);
  try { return decrypt(key, raw.subarray(at + 1), head); } catch { throw new Problem(`${file} foi alterado ou está danificado: a autenticação do conteúdo falhou`); }
}
/** Entrega um banco aberto para `fn`. Se estiver cifrado, decifra em `near`, em um arquivo temporário que é apagado no fim. */
function withPlain(file, near, fn) {
  if (!existsSync(file)) throw new Problem(`Arquivo não encontrado: ${file}`);
  if (!isEncrypted(file)) return fn(file);
  const plain = decode(file), temp = tempIn(near);
  try { writeFileSync(temp, plain, { mode: 0o600 }); return fn(temp); } finally { drop(temp); }
}
export const verify = (file, near) => { mkdirSync(near, { recursive: true }); sweepTemps(near); return withPlain(file, near, inspect); };

export function backup(file, dest) {
  if (!existsSync(file)) throw new Problem(`Banco não encontrado: ${file}`);
  if (existsSync(dest)) throw new Problem(`Já existe um arquivo em ${dest}. Escolha outro nome.`);
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  sweepTemps(dirname(file));
  const [key] = process.env.BACKUP_ENCRYPTION_KEY ? backupKeys() : [], temp = tempIn(dirname(file)), part = `${dest}.${randomBytes(4).toString('hex')}.parcial`;
  try {
    snapshot(file, temp);
    const info = inspect(temp);
    if (key) { const head = `${MAGIC}${key.kid}\n`; writeFileSync(part, Buffer.concat([Buffer.from(head), encrypt(key, readFileSync(temp), head)]), { mode: 0o600 }); } else { copyFileSync(temp, part); chmodSync(part, 0o600); }
    sync(part);
    // Relê do disco e compara com a foto conferida, antes de o arquivo ganhar o nome definitivo
    if ((key ? createHash('sha256').update(decode(part)).digest('hex') : hash(part)) !== hash(temp)) throw new Problem('A cópia gravada não confere com o banco. Verifique o disco.');
    renameSync(part, dest); sync(dirname(dest));
    if (!key && existsSync(`${file}.key`)) { copyFileSync(`${file}.key`, `${dest}.key`); chmodSync(`${dest}.key`, 0o600); }
    return { ...info, encrypted: Boolean(key) };
  } finally { drop(temp); rmSync(part, { force: true }); }
}

/** Apaga os mais antigos entre os criados automaticamente PARA ESTE banco. Arquivo com nome escolhido por alguém nunca é apagado. */
export function prune(dir, keep, file) {
  const mine = new RegExp(`^${idOf(file)}-\\d{4}-\\d\\d-\\d\\dT[\\d-]{12}-[0-9a-f]{4}\\.db(\\.enc)?$`);
  const old = readdirSync(dir).filter((f) => mine.test(f)).sort().reverse().slice(Math.max(1, keep));
  for (const f of old) { rmSync(join(dir, f), { force: true }); rmSync(join(dir, `${f}.key`), { force: true }); }
  return old.length;
}

/** O servidor grava o próprio processo em <banco>.pid. Sobra de um encerramento brusco não conta. */
function running(file) {
  const pid = existsSync(`${file}.pid`) && Number(readFileSync(`${file}.pid`, 'utf8'));
  if (!pid) return false;
  // O número pode ter sido reaproveitado por outro programa depois de uma queda: no Linux dá para conferir quem é
  if (existsSync('/proc/self/cmdline')) { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('server/index.js'); } catch { return false; } }
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

export function restore(from, file, { replace = false } = {}) {
  if (resolve(from) === resolve(file)) throw new Problem('A origem e o destino são o mesmo arquivo');
  if (running(file)) throw new Problem(`O servidor está usando este banco. Pare o servidor antes de restaurar. (Se ele já estiver parado, apague ${file}.pid.)`);
  const exists = existsSync(file);
  if (exists && !replace) throw new Problem(`Já existe um banco em ${file}. Para conferir o backup sem tocar nele, use --to <novo.db>. Para trocá-lo de propósito, acrescente --replace (o atual é guardado ao lado).`);
  mkdirSync(dirname(file), { recursive: true });
  sweepTemps(dirname(file));
  const ready = tempIn(dirname(file)), old = `${file}.antes-da-restauracao-${stamp()}`;
  let info;
  try {
    withPlain(from, dirname(file), (plain) => { inspect(plain); snapshot(plain, ready, true); });
    inspect(ready); // confere a cópia pronta, antes de mexer no banco atual
    // O diário (-wal) pertence ao banco antigo e vai com ele, MESMO que o banco em si tenha sumido: ao lado do restaurado, o corromperia
    for (const ext of ['', '-wal', '-shm', '-journal']) if (existsSync(file + ext)) renameSync(file + ext, old + ext);
    renameSync(ready, file); sync(dirname(file));
    info = inspect(file); // e confere de novo, já no lugar definitivo
  } finally { drop(ready); }
  if (existsSync(`${from}.key`)) { if (existsSync(`${file}.key`)) renameSync(`${file}.key`, `${old}.key`); copyFileSync(`${from}.key`, `${file}.key`); chmodSync(`${file}.key`, 0o600); }
  return { ...info, kept: exists ? old : null };
}

/* ── Registro: uma linha por operação, e a última situação para o painel avisar ── */
const statusFile = (file) => `${file}.backup.json`;
export const lastBackup = (file) => { try { return JSON.parse(readFileSync(statusFile(file), 'utf8')); } catch { return null; } };
function record(file, dir, op, ok, fields) {
  const at = new Date().toISOString(), line = `${at} ${ok ? 'INFO' : 'ERROR'} ${op}.${ok ? 'ok' : 'failed'} ${Object.entries(fields).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`;
  // Separados: se a pasta de backup sumiu, a falha ainda precisa chegar ao painel
  if (op === 'backup') try { writeFileSync(statusFile(file), JSON.stringify({ ok, at: Date.now(), okAt: ok ? Date.now() : lastBackup(file)?.okAt ?? null, error: ok ? null : String(fields.error).slice(0, 200) }), { mode: 0o600 }); } catch { /* o resultado já foi para a tela */ }
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); appendFileSync(join(dir, 'registro.log'), `${line}\n`, { mode: 0o600 }); } catch { /* idem */ }
}

/* ── Linha de comando ── */
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2), take = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; }, flag = (name) => { const i = args.indexOf(name); return i >= 0 && Boolean(args.splice(i, 1)); };
  const root = dirname(dirname(import.meta.filename)), replace = flag('--replace'), to = take('--to');
  const file = resolve(take('--db') || process.env.DB_FILE || join(root, 'data/agenda.db')), dir = resolve(take('--dir') || process.env.BACKUP_DIR || join(dirname(file), 'backups'));
  const keep = Number(take('--keep') ?? process.env.BACKUP_KEEP ?? 14), [action, path] = args;
  let where = dir;
  try {
    if (action === 'backup') {
      if (!Number.isInteger(keep) || keep < 1) throw new Problem('A retenção (--keep ou BACKUP_KEEP) precisa ser um número inteiro a partir de 1');
      const enc = Boolean(process.env.BACKUP_ENCRYPTION_KEY);
      const dest = path ? resolve(path) : join(dir, `${idOf(file)}-${stamp()}-${randomBytes(2).toString('hex')}.db${enc ? '.enc' : ''}`);
      where = dirname(dest);
      const i = backup(file, dest);
      let mirror = null;
      if (process.env.BACKUP_MIRROR_DIR) { // segunda cópia, em outro disco ou pasta montada, também conferida
        mirror = join(resolve(process.env.BACKUP_MIRROR_DIR), basename(dest));
        mkdirSync(dirname(mirror), { recursive: true, mode: 0o700 }); copyFileSync(dest, mirror); chmodSync(mirror, 0o600); sync(mirror);
        if (hash(mirror) !== hash(dest)) throw new Problem(`A segunda cópia, em ${mirror}, não confere com a primeira`);
      }
      const gone = path ? 0 : prune(dir, keep, file) + (mirror ? prune(dirname(mirror), keep, file) : 0);
      record(file, where, 'backup', true, { file: basename(dest), bytes: statSync(dest).size, encrypted: enc, mirror: Boolean(mirror), removed: gone });
      console.log(`Origem: ${file}\nBackup conferido: ${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MB${enc ? ', cifrado' : ''})\n  ${summary(i)}${mirror ? `\n  Segunda cópia: ${mirror}` : ''}${gone ? `\n  Retenção: ${gone} arquivo(s) antigo(s) removido(s)` : ''}`);
      console.log(existsSync(`${dest}.key`) ? '  A chave dos segredos foi copiada para o arquivo .key ao lado. Guarde os dois.' : `  Guarde em outro lugar a TOKEN_ENCRYPTION_KEY${enc ? ' e a BACKUP_ENCRYPTION_KEY. Sem esta última, o backup não abre' : ''}.`);
      if (!enc) console.log('  Este arquivo NÃO está cifrado e contém dados de clientes. Defina BACKUP_ENCRYPTION_KEY para cifrar.');
    } else if (action === 'verify' && path) {
      const i = verify(resolve(path), dirname(file));
      record(file, dirname(resolve(path)), 'verify', true, { file: basename(path) });
      console.log(`Backup íntegro: ${resolve(path)}\n  ${summary(i)}\n  Estrutura: versão ${i.version}`);
    } else if (action === 'restore' && path) {
      const target = to ? resolve(to) : file;
      where = dirname(resolve(path));
      const i = restore(resolve(path), target, { replace: replace && !to });
      record(file, where, 'restore', true, { from: basename(path), to: basename(target), replaced: Boolean(i.kept) });
      console.log(`Restaurado em ${target}\n  ${summary(i)}${i.kept ? `\n  O banco anterior foi guardado em ${i.kept}` : ''}`);
    } else { console.log('Uso:\n  npm run backup -- [destino] [--db banco.db] [--dir pasta] [--keep n]\n  npm run backup:verify -- <arquivo>\n  npm run restore -- <arquivo> --to <novo.db>\n  npm run restore -- <arquivo> --replace [--db banco.db]'); process.exitCode = 1; }
  } catch (err) {
    if (['backup', 'verify', 'restore'].includes(action)) record(file, where, action, false, { error: err.message });
    if (!(err instanceof Problem) && !err.code) throw err;
    console.error(`Não foi possível concluir: ${err.message}`); process.exitCode = 1;
  }
}
