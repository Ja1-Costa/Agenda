// Backup, conferência e restauração do banco (um arquivo só: cadastros, agendamentos, configurações e imagens).
//   npm run backup                                 com o servidor ligado; grava em BACKUP_DIR e aplica a retenção
//   npm run backup:verify -- <arquivo>             abre, decifra e confere o conteúdo, sem alterar nada
//   npm run restore -- <arquivo> --to <novo.db>    restaura em um arquivo novo (ambiente isolado)
//   npm run restore -- <arquivo> --replace --admin <e-mail>   troca o banco da instância (servidor parado)
// Opções: --db <banco>  --dir <pasta>  --keep <n>  --empresa "<nome>". Nada é dado como bom sem passar por backup-check.js.
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import './env.js';
import { inspect, Problem, TABLES } from './backup-check.js';
import { decrypt, encrypt, makeKey, splitKeys } from './keys.js';
import { applyMigrations, SCHEMA_VERSION } from './migrate.js';
import { holdDatabase, lastActivity, markRestored, noteSwap, readGuard, recoverSwap, restoring, rollbackSwap, serverRunning, swapDatabase, syncPath as sync, wipeSessions, writeGuard } from './restore-guard.js';

const MAGIC = 'AGENDABK1:';

const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Nome e marca do banco de origem: duas instâncias na mesma pasta não se confundem nem apagam as cópias uma da outra. */
const idOf = (file) => `${basename(file).replace(/\.db$/, '').replace(/[^\w-]/g, '_')}-${createHash('sha256').update(resolve(file)).digest('hex').slice(0, 6)}`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23); // com milésimos: a ordem alfabética é a ordem de criação
const backupKeys = () => [process.env.BACKUP_ENCRYPTION_KEY, ...splitKeys(process.env.BACKUP_ENCRYPTION_KEYS_OLD)].filter(Boolean).map((s) => {
  if (s.trim().length < 32) throw new Problem('BACKUP_ENCRYPTION_KEY precisa de 32+ caracteres aleatórios (openssl rand -hex 32)');
  return makeKey(s.trim(), 'agenda-backup');
});

const summary = (i) => `${i.name || 'Sem nome'}: ${Object.entries(TABLES).map(([t, l]) => `${i[t]} ${l}`).join(', ')}`;

/** Grava uma foto consistente em `out`, inclusive do que ainda só está no diário (-wal). Nunca copia o arquivo direto. */
function snapshot(file, out, readOnly = false) {
  const db = new DatabaseSync(file, { readOnly });
  try { db.exec('PRAGMA busy_timeout = 10000'); db.prepare('VACUUM INTO ?').run(out); } finally { db.close(); }
  chmodSync(out, 0o600); sync(out);
}
/** Altera uma cópia ainda não entregue. secure_delete: o que sai dela não fica nas páginas livres. */
function edit(file, fn) {
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; BEGIN'); const out = fn(db); db.exec('COMMIT'); return out; } finally { db.close(); }
}
const setKey = (db, k, v) => db.prepare('INSERT INTO instance (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
/** Leva uma cópia de versão anterior até a atual. Se não der, ela não serve para restaurar. */
async function upgrade(file) {
  const from = inspect(file).version;
  if (from === SCHEMA_VERSION) return;
  // Só bancos muito antigos guardavam segredos abertos, e precisam da chave para cifrá-los na atualização
  const seal = from < 3 ? (await import('./vault.js')).seal : undefined, db = new DatabaseSync(file);
  try { applyMigrations(db, { seal }); db.exec('VACUUM'); } catch (err) { throw new Problem(`Não foi possível atualizar os dados da versão ${from} para a ${SCHEMA_VERSION} (${err.message})`); } finally { db.close(); }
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
async function withPlain(file, near, fn) {
  if (!existsSync(file)) throw new Problem(`Arquivo não encontrado: ${file}`);
  if (!isEncrypted(file)) return await fn(file);
  const plain = decode(file), temp = tempIn(near);
  try { writeFileSync(temp, plain, { mode: 0o600 }); return await fn(temp); } finally { drop(temp); }
}
/** Conferência completa: além de ler, ensaia a restauração em uma cópia quando o arquivo é de uma versão anterior. */
export async function verify(file, near) {
  mkdirSync(near, { recursive: true }); sweepTemps(near);
  return withPlain(file, near, async (plain) => {
    const info = inspect(plain);
    if (info.version === SCHEMA_VERSION) return info;
    const temp = tempIn(near);
    try { snapshot(plain, temp, true); await upgrade(temp); return { ...inspect(temp), version: info.version }; } finally { drop(temp); }
  });
}

export function backup(file, dest) {
  if (!existsSync(file)) throw new Problem(`Banco não encontrado: ${file}`);
  if (existsSync(dest)) throw new Problem(`Já existe um arquivo em ${dest}. Escolha outro nome.`);
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  sweepTemps(dirname(file));
  const [key] = process.env.BACKUP_ENCRYPTION_KEY ? backupKeys() : [], temp = tempIn(dirname(file)), part = `${dest}.${randomBytes(4).toString('hex')}.parcial`;
  try {
    snapshot(file, temp);
    // Sessões e logins em andamento não vão para a cópia: quem saiu não volta com ela
    edit(temp, (db) => { wipeSessions(db); if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'instance'").get()) setKey(db, 'backup_at', Date.now()); });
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

/** Só o dono dos arquivos do banco opera sobre ele. Outro usuário (inclusive root) deixaria arquivos que o servidor não consegue abrir. */
function sameUser(file) {
  const at = existsSync(file) ? file : dirname(file);
  if (process.getuid && existsSync(at) && statSync(at).uid !== process.getuid()) throw new Problem('Sem autorização: execute com o mesmo usuário do servidor da Agenda (por exemplo, sudo -u agenda …)');
}
/** O banco atual, se ainda der para ler. Danificado não impede a restauração: é para isso que ela existe. */
const readable = (file) => { try { return existsSync(file) ? inspect(file, { full: false }) : null; } catch { return null; } };
/** true, false, ou null se a lista da equipe não puder ser lida (banco danificado). */
function isOwner(file, email) {
  let db;
  try { db = new DatabaseSync(file, { readOnly: true }); return Boolean(db.prepare("SELECT 1 FROM staff WHERE lower(email) = lower(?) AND role = 'owner' AND active = 1").get(email)); } catch { return null; } finally { try { db?.close(); } catch { /* não abriu */ } }
}

/** As chaves que o servidor vai usar conseguem abrir os segredos desta cópia? Melhor saber antes de trocar. */
function checkKeys(info, from, file) {
  const secrets = [process.env.TOKEN_ENCRYPTION_KEY, ...splitKeys(process.env.TOKEN_ENCRYPTION_KEYS_OLD)].filter(Boolean).map((x) => x.trim());
  if (!secrets.length) for (const f of [`${from}.key`, `${file}.key`]) if (existsSync(f)) { secrets.push(readFileSync(f, 'utf8').trim()); break; }
  const have = new Set(secrets.map((x) => makeKey(x, 'agenda-vault').kid));
  return info.kids.filter((k) => !have.has(k)).length === 0;
}

/**
 * O backup traz os dados de volta no tempo, mas não as decisões de segurança e de respeito ao cliente tomadas depois dele:
 * recusas e contatos feitos, acessos retirados, agendas desconectadas e verificação em duas etapas vêm do banco que está saindo.
 * `current`: cópia do banco atual, já na estrutura desta versão. Devolve os e-mails que ficaram sem acesso.
 */
function carryOver(db, current, sourceAt) {
  db.prepare('ATTACH DATABASE ? AS atual').run(current);
  try {
    const kv = (k) => Number(db.prepare('SELECT value FROM atual.instance WHERE key = ?').get(k)?.value) || 0;
    // O banco atual já veio de uma restauração: ele não sabe o que houve entre a data daquele backup e a troca. Desfazer uma
    // restauração errada traz justamente esse período, e ali quem sabe mais é o arquivo que está entrando.
    const blind = [kv('restored_backup_at'), kv('restored_at')], undo = blind[1] > 0 && sourceAt > blind[0] && sourceAt <= blind[1];
    const columns = db.prepare("SELECT name FROM pragma_table_info('users')").all().map((c) => c.name).join(', ');
    db.exec(`BEGIN;
      INSERT OR IGNORE INTO contact_refusals SELECT phone_e164, at FROM atual.contact_refusals;
      INSERT OR IGNORE INTO contact_refusals SELECT phone_e164, MAX(updated_at) FROM atual.clients WHERE phone_e164 IS NOT NULL AND (do_not_contact = 1 OR consent = 'denied') GROUP BY phone_e164;
      UPDATE clients SET consent = 'denied', do_not_contact = 1 WHERE id IN (SELECT id FROM atual.clients WHERE do_not_contact = 1 OR consent = 'denied');
      INSERT INTO contact_carry SELECT phone_e164, MAX(at) FROM (
          SELECT phone_e164, COALESCE(contacted_at, opened_at, created_at) AS at FROM atual.crm_interactions WHERE phone_e164 IS NOT NULL AND reason <> 'confirmation' AND status NOT IN ('pending','not_sent')
          UNION ALL SELECT phone_e164, at FROM atual.contact_carry) WHERE true GROUP BY phone_e164
        ON CONFLICT(phone_e164) DO UPDATE SET at = MAX(at, excluded.at);
      INSERT OR IGNORE INTO restored_sessions SELECT token_hash FROM atual.sessions;`);
    const out = db.prepare(`SELECT s.email FROM staff s WHERE s.active = 1 AND NOT EXISTS (SELECT 1 FROM atual.staff a WHERE a.email = s.email AND a.establishment_id = s.establishment_id AND a.active = 1)
      AND (EXISTS (SELECT 1 FROM atual.staff a WHERE a.email = s.email AND a.establishment_id = s.establishment_id) OR NOT (? AND s.created_at > ?))`).all(undo ? 1 : 0, blind[0]).map((x) => x.email);
    for (const email of out) db.prepare('UPDATE staff SET active = 0 WHERE email = ?').run(email);
    if (!undo) db.exec(`
      UPDATE staff SET (role, perms_add, perms_remove) = (SELECT a.role, a.perms_add, a.perms_remove FROM atual.staff a WHERE a.email = staff.email AND a.establishment_id = staff.establishment_id) WHERE active = 1 AND email IN (SELECT email FROM atual.staff);
      -- Quem entrou pela primeira vez depois do backup: a conta vem junto, com as duas etapas que ativou
      INSERT OR IGNORE INTO users (${columns}) SELECT ${columns} FROM atual.users WHERE id IN (SELECT user_id FROM atual.staff WHERE active = 1);
      INSERT OR REPLACE INTO credentials SELECT * FROM atual.credentials WHERE user_id IN (SELECT id FROM users);
      UPDATE staff SET user_id = (SELECT a.user_id FROM atual.staff a WHERE a.email = staff.email AND a.user_id IN (SELECT id FROM users)) WHERE active = 1 AND user_id IS NULL;
      UPDATE users SET (refresh_token, access_token, token_expiry, calendar_linked, calendar_status, calendar_error) =
          (SELECT a.refresh_token, a.access_token, a.token_expiry, a.calendar_linked, a.calendar_status, a.calendar_error FROM atual.users a WHERE a.id = users.id)
        WHERE id IN (SELECT id FROM atual.users);`);
    // Duas etapas: ao desfazer, só soma proteção; no caso comum, vale o estado atual
    db.exec(`UPDATE users SET (totp_secret, totp_enabled, totp_last_step) = (SELECT a.totp_secret, a.totp_enabled, a.totp_last_step FROM atual.users a WHERE a.id = users.id)
      WHERE id IN (SELECT id FROM atual.users ${undo ? 'WHERE totp_enabled = 1' : ''}) ${undo ? 'AND totp_enabled = 0' : ''}; COMMIT;`);
    return out;
  } catch (err) { if (db.isTransaction) db.exec('ROLLBACK'); throw err; } finally { db.exec('DETACH DATABASE atual'); }
}
/** Leva o banco atual, em uma cópia, à estrutura desta versão, para poder lê-lo. null se não der. */
async function currentCopy(file) {
  const temp = tempIn(dirname(file));
  try { snapshot(file, temp); const db = new DatabaseSync(temp); try { applyMigrations(db, { seal: undefined }); } finally { db.close(); } return temp; } catch { drop(temp); return null; }
}

/** Só nos testes: falha ou queda em um ponto escolhido da troca. */
const testStep = (name) => {
  if (process.env.NODE_ENV !== 'test') return;
  if (process.env.RESTORE_FAIL_AT === name) throw new Error(`falha simulada em ${name}`);
  if (process.env.RESTORE_KILL_AT === name) process.kill(process.pid, 'SIGKILL');
  if (process.env.RESTORE_WAIT_AT === name) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
};

/** Restaura em um arquivo novo, para conferir. Não toca na instância. */
export async function restoreTo(from, file) {
  if (existsSync(file)) throw new Problem(`Já existe um arquivo em ${file}. Escolha outro nome.`);
  mkdirSync(dirname(file), { recursive: true }); sweepTemps(dirname(file));
  const ready = tempIn(dirname(file));
  try {
    await withPlain(from, dirname(file), (plain) => { inspect(plain); snapshot(plain, ready, true); });
    await upgrade(ready);
    edit(ready, (db) => { wipeSessions(db); db.exec('DELETE FROM sync_jobs'); });
    const info = inspect(ready);
    for (const e of ['-wal', '-shm', '-journal']) rmSync(file + e, { force: true }); // sobra de um banco que já não existe
    renameSync(ready, file); sync(dirname(file));
    if (existsSync(`${from}.key`)) { copyFileSync(`${from}.key`, `${file}.key`); chmodSync(`${file}.key`, 0o600); }
    return info;
  } finally { drop(ready); }
}

/** Troca o banco da instância. Tudo é preparado e conferido em uma cópia; a troca em si é uma operação só, e o anterior fica guardado. */
export async function restoreInstance(from, file, { replace = false, admin = '', company = '' } = {}) {
  if (resolve(from) === resolve(file)) throw new Problem('A origem e o destino são o mesmo arquivo');
  mkdirSync(dirname(file), { recursive: true });
  sameUser(file);
  if (existsSync(file) && !replace) throw new Problem(`Já existe um banco em ${file}. Para conferir o backup sem tocar nele, use --to <novo.db>. Para trocá-lo de propósito, acrescente --replace (o atual é guardado ao lado).`);
  if (!admin) throw new Problem('Informe quem autorizou: --admin <e-mail do proprietário>');
  const old = `${file}.antes-da-restauracao-${stamp()}`, newKey = `${file}.key.nova`;
  // A trava é a mesma que o servidor segura enquanto está no ar: uma restauração por vez, e nunca com ele ligado
  const release = serverRunning(file) ? null : holdDatabase(file);
  if (!release) { await new Promise((x) => { setTimeout(x, 100); }); throw new Problem(restoring(file) || !existsSync(`${file}.pid`) ? 'Já há uma restauração em andamento neste banco. Espere ela terminar.' : 'O servidor está usando este banco. Pare o servidor antes de restaurar.'); }
  let ready = null, currentTemp = null, swapping = false, before = null, forget = () => {};
  try {
    recoverSwap(file); // uma restauração anterior interrompida é desfeita antes de começar outra
    before = existsSync(file) ? statSync(file).ino : null;
    forget = noteSwap(file, old);
    sweepTemps(dirname(file));
    ready = tempIn(dirname(file));
    let source;
    await withPlain(from, dirname(file), (plain) => { source = inspect(plain); snapshot(plain, ready, true); });
    await upgrade(ready);
    const info = inspect(ready), current = readable(file), guard = readGuard(file);

    // De quem é? O banco atual manda. Sem ele, vale a identificação guardada ao lado; sem nada, a pessoa confirma o nome.
    const used = current && current.clients + current.bookings + current.services + current.professionals > 0;
    const same = used ? (source.instance && current.instance ? source.instance === current.instance : source.origin === current.origin) : null;
    const other = () => new Problem(`Este backup pertence a outra empresa (${info.name}). Nada foi alterado.`);
    if (used && !same) throw other();
    if (!used && !(source.instance && guard?.instance === source.instance)) {
      if (!company) throw new Problem(`Não há dados atuais para comparar. O backup é de “${info.name}”. Confirme com --empresa "${info.name}".`);
      if (company.trim().toLowerCase() !== info.name.trim().toLowerCase()) throw other();
    }
    if (current?.kind && info.kind && current.kind !== info.kind) throw new Problem('Dados de demonstração e dados reais não se misturam');
    const allowed = (used ? isOwner(file, admin) : null) ?? isOwner(ready, admin); // equipe ilegível no banco atual: vale a do backup
    if (!allowed) throw new Problem(`Sem autorização: ${admin} não é proprietário ativo de ${info.name}. Nada foi alterado.`);
    if (!checkKeys(info, from, file) && process.env.ACCEPT_LOST_KEY !== 'true') throw new Problem('A chave configurada (TOKEN_ENCRYPTION_KEY) não abre os segredos deste backup. Inclua a chave da época em TOKEN_ENCRYPTION_KEYS_OLD. Nada foi alterado.');

    const now = Date.now(), seq = Math.max(guard?.seq || 0, 0) + 1;
    const sourceAt = source.backupAt || (() => { const db = new DatabaseSync(ready, { readOnly: true }); try { return lastActivity(db); } finally { db.close(); } })() || Math.trunc(statSync(from).mtimeMs), backupAt = sourceAt;
    let carried = false, removed = [];
    if (used) currentTemp = await currentCopy(file);
    if (currentTemp) { const db = new DatabaseSync(ready); try { db.exec('PRAGMA secure_delete = ON'); removed = carryOver(db, currentTemp, sourceAt); carried = true; } catch { /* o banco atual não permite: a pessoa é avisada */ } finally { db.close(); } }
    edit(ready, (db) => {
      wipeSessions(db);
      markRestored(db, { at: now, backupAt, carried });
      if (used) setKey(db, 'id', current.instance || info.instance);
      setKey(db, 'session_seq', seq);
      const est = db.prepare("SELECT id FROM establishments WHERE status = 'active' ORDER BY created_at, rowid").get().id;
      db.prepare("INSERT INTO audit_log (establishment_id, actor_kind, action, target, details, created_at) VALUES (?, 'system', 'backup.restored', ?, ?, ?)").run(est, admin.toLowerCase(), JSON.stringify({ backupAt, carried, accessRemoved: removed }), now);
    });
    const final = inspect(ready);
    sync(ready);
    if (existsSync(file)) try { const db = new DatabaseSync(file); try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { db.close(); } } catch { /* danificado: vai como está */ }

    // A chave dos segredos (só em desenvolvimento) entra junto: fica pronta ao lado antes da troca
    const withKey = existsSync(`${from}.key`) && !process.env.TOKEN_ENCRYPTION_KEY;
    if (withKey) { copyFileSync(`${from}.key`, newKey); chmodSync(newKey, 0o600); if (existsSync(`${file}.key`)) copyFileSync(`${file}.key`, `${old}.key`); }
    swapping = true;
    testStep('antes-de-guardar');
    swapDatabase(file, ready, old, testStep);
    inspect(file); // no lugar definitivo, antes de dar por concluído
    if (withKey) renameSync(newKey, `${file}.key`);
    testStep('conferido');
    swapping = false;
    // Se este arquivo não puder ser gravado, nada se perde: o banco já está sem sessões, e o servidor o refaz ao iniciar
    try { writeGuard(file, final.instance, seq); } catch { /* idem */ }
    return { ...final, kept: before === null ? null : old, carried, removed, backupAt };
  } catch (err) {
    if (swapping) {
      const swapped = existsSync(file) && statSync(file).ino !== before;
      if (swapped) rollbackSwap(file, old, before); else for (const e of ['', '-wal', '-shm', '-journal']) if (existsSync(old + e)) { if (existsSync(file + e)) rmSync(old + e); else renameSync(old + e, file + e); }
      if (existsSync(`${old}.key`)) renameSync(`${old}.key`, `${file}.key`);
      if (!(err instanceof Problem)) throw new Problem(`A restauração falhou e foi desfeita. Os dados atuais continuam como estavam. (${err.message})`);
    }
    throw err;
  } finally { if (ready) drop(ready); if (currentTemp) drop(currentTemp); rmSync(newKey, { force: true }); forget(); release(); }
}

/* ── Registro: uma linha por operação, e a última situação para o painel avisar ── */
const statusFile = (file) => `${file}.backup.json`;
export const lastBackup = (file) => { try { return JSON.parse(readFileSync(statusFile(file), 'utf8')); } catch { return null; } };
function record(file, dir, op, ok, fields) {
  const at = new Date().toISOString(), line = `${at} ${ok ? 'INFO' : 'ERROR'} ${op}.${ok ? 'ok' : 'failed'} ${Object.entries(fields).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ')}`;
  // Separados: se a pasta de backup sumiu, a falha ainda precisa chegar ao painel
  if (op === 'backup') try {
    const last = lastBackup(file), good = ok ? { okAt: Date.now(), okFile: join(dir, fields.file), okBytes: fields.bytes } : { okAt: last?.okAt ?? null, okFile: last?.okFile ?? null, okBytes: last?.okBytes ?? null };
    writeFileSync(`${statusFile(file)}.${process.pid}`, JSON.stringify({ ok, at: Date.now(), ...good }), { mode: 0o600 }); renameSync(`${statusFile(file)}.${process.pid}`, statusFile(file));
  } catch { /* o resultado já foi para a tela */ }
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); appendFileSync(join(dir, 'registro.log'), `${line}\n`, { mode: 0o600 }); } catch { /* idem */ }
}

/* ── Linha de comando ── */
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const args = process.argv.slice(2), take = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; }, flag = (name) => { const i = args.indexOf(name); return i >= 0 && Boolean(args.splice(i, 1)); };
  const root = dirname(dirname(import.meta.filename)), replace = flag('--replace'), to = take('--to'), admin = take('--admin') || '', company = take('--empresa') || '';
  const file = resolve(take('--db') || process.env.DB_FILE || join(root, 'data/agenda.db')), dir = resolve(take('--dir') || process.env.BACKUP_DIR || join(dirname(file), 'backups'));
  const keep = Number(take('--keep') ?? process.env.BACKUP_KEEP ?? 14), [action, path] = args;
  let where = dir;
  try {
    if (action === 'backup') {
      if (!Number.isInteger(keep) || keep < 1) throw new Problem('A retenção (--keep ou BACKUP_KEEP) precisa ser um número inteiro a partir de 1');
      sameUser(file);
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
      const { size } = statSync(dest); // antes da retenção: outra cópia ao mesmo tempo pode já ter passado desta
      const gone = path ? 0 : prune(dir, keep, file) + (mirror ? prune(dirname(mirror), keep, file) : 0);
      record(file, where, 'backup', true, { file: basename(dest), bytes: size, encrypted: enc, mirror: Boolean(mirror), removed: gone });
      console.log(`Origem: ${file}\nBackup conferido: ${dest} (${(size / 1048576).toFixed(1)} MB${enc ? ', cifrado' : ''})\n  ${summary(i)}${mirror ? `\n  Segunda cópia: ${mirror}` : ''}${gone ? `\n  Retenção: ${gone} arquivo(s) antigo(s) removido(s)` : ''}`);
      console.log(existsSync(`${dest}.key`) ? '  A chave dos segredos foi copiada para o arquivo .key ao lado. Guarde os dois.' : `  Guarde em outro lugar a TOKEN_ENCRYPTION_KEY${enc ? ' e a BACKUP_ENCRYPTION_KEY. Sem esta última, o backup não abre' : ''}.`);
      if (!enc) console.log('  Este arquivo NÃO está cifrado e contém dados de clientes. Defina BACKUP_ENCRYPTION_KEY para cifrar.');
    } else if (action === 'verify' && path) {
      const i = await verify(resolve(path), dirname(file));
      record(file, dirname(resolve(path)), 'verify', true, { file: basename(path) });
      console.log(`Backup íntegro: ${resolve(path)}\n  ${summary(i)}\n  Estrutura: versão ${i.version}`);
    } else if (action === 'restore' && path) {
      where = dirname(resolve(path));
      if (to) {
        const i = await restoreTo(resolve(path), resolve(to));
        record(file, where, 'restore', true, { from: basename(path), to: basename(to), isolated: true });
        console.log(`Restaurado à parte em ${resolve(to)}\n  ${summary(i)}`);
      } else {
        const i = await restoreInstance(resolve(path), file, { replace, admin, company });
        record(file, where, 'restore', true, { from: basename(path), admin, backupAt: new Date(i.backupAt).toISOString(), carried: i.carried });
        console.log(`A restauração foi concluída. Por segurança, as sessões anteriores foram encerradas. Entre novamente para continuar utilizando o sistema.\n  ${summary(i)}\n  Dados de ${new Date(i.backupAt).toLocaleString('pt-BR')}${i.kept ? `\n  O banco anterior foi guardado em ${i.kept}` : ''}`);
        console.log(i.carried ? '  Mantidos do banco anterior: recusas e contatos com clientes, acessos retirados, agendas e verificação em duas etapas.' + (i.removed.length ? `\n  Continuam sem acesso, porque ele foi retirado depois do backup: ${i.removed.join(', ')}. Confira em Permissões.` : '') : '  Não havia banco anterior legível: confira as Permissões e as recusas de contato registradas depois da data do backup.');
      }
    } else { console.log('Uso:\n  npm run backup -- [destino] [--db banco.db] [--dir pasta] [--keep n]\n  npm run backup:verify -- <arquivo>\n  npm run restore -- <arquivo> --to <novo.db>\n  npm run restore -- <arquivo> --replace --admin <e-mail do proprietário> [--db banco.db] [--empresa "nome"]'); process.exitCode = 1; }
  } catch (err) {
    if (['backup', 'verify', 'restore'].includes(action)) record(file, where, action, false, { error: err.message, ...(admin ? { admin } : {}) });
    if (!(err instanceof Problem) && !err.code) throw err;
    console.error(`Não foi possível concluir: ${err.message}`); process.exitCode = 1;
  }
}
