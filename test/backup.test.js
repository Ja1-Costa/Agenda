// Backup só vale se der para restaurar: cada teste termina com o servidor de pé e os dados conferidos.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, OWNER_EMAIL, realServer } from './helpers.js';

let google, r, server, owner;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
let extraEnv = {};
const cli = (...args) => new Promise((res) => { execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../server/backup.js', import.meta.url)), ...args, '--db', server.dbFile], { env: { ...process.env, NT_IGNORE_DOTENV: '1', BACKUP_DIR: join(server.dir, 'backups'), ...extraEnv } }, (err, out, fail) => res({ code: err?.code || 0, text: out + fail })); });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); });
after(async () => { await server.stop(); await google.stop(); });

test('backup com o servidor gravando → perda dos dados → restauração completa', async () => {
  const logo = ok(await owner.post('/api/staff/media', PNG, { headers: { 'Content-Type': 'image/png' } })).id;
  ok(await owner.put('/api/staff/settings', { name: 'Antes do Desastre', brandColor: '#884400', logo, cancelNoticeHours: 7 }));
  let ana = await enter(server, google, 'ana@exemplo.com'); const slots = await laterSlots(ana, r.rafa, r.curto, 3);
  await linkCalendar(google, ana, { email: 'ana@exemplo.com' });
  const bk = await bookOnSite(ana, r.rafa, r.curto, slots[0]);
  const file = join(server.dir, 'copia.db');
  const busy = Promise.all(Array.from({ length: 12 }, (_, i) => owner.post('/api/staff/clients', { name: `Durante ${i}` }))); // gravações ao mesmo tempo
  const made = await cli('backup', file);
  assert.equal(made.code, 0, made.text);
  assert.match(made.text, /Backup conferido/);
  await busy;
  assert.equal((await cli('backup', file)).code, 1, 'não sobrescreve um backup existente');

  // O desastre
  ok(await owner.put('/api/staff/settings', { name: 'Tudo Errado', logo: null }));
  server.db((d) => { d.exec('PRAGMA foreign_keys = OFF'); d.exec('DELETE FROM slot_units'); d.exec('DELETE FROM bookings'); d.exec('DELETE FROM media'); });
  const live = await cli('restore', file, '--replace', '--admin', OWNER_EMAIL);
  assert.equal(live.code, 1);
  assert.match(live.text, /Pare o servidor/);
  assert.equal(ok(await owner.get('/api/catalog')).settings.name, 'Tudo Errado', 'recusou sem mexer em nada');

  await server.halt();
  const plain = await cli('restore', file);
  assert.equal(plain.code, 1, 'com o servidor parado, ainda exige pedido explícito para trocar o banco');
  assert.match(plain.text, /--replace/);
  const back = await cli('restore', file, '--replace', '--admin', OWNER_EMAIL);
  assert.equal(back.code, 0, back.text);
  await server.start(server.port);
  for (const [who, path] of [[ana, '/api/bookings'], [owner, '/api/staff/clients']]) assert.equal((await who.get(path)).status, 401, 'restaurar encerra todas as sessões');
  ana = await enter(server, google, 'ana@exemplo.com'); owner = await enter(server, google, OWNER_EMAIL, 'staff');
  const cat = ok(await ana.get('/api/catalog'));
  assert.deepEqual([cat.settings.name, cat.settings.brandColor, cat.settings.logo, cat.settings.cancelNoticeHours], ['Antes do Desastre', '#884400', logo, 7], 'configurações');
  assert.deepEqual((await ana.get(`/media/${logo}`)).buffer, PNG, 'imagem idêntica, byte a byte');
  assert.deepEqual(ok(await ana.get('/api/bookings')).bookings.map((b) => [b.id, b.start, b.price]), [[bk.id, slots[0], 60]], 'agendamento');
  assert.equal(cat.me.calendar.status, 'linked');
  assert.equal((await ana.post('/api/holds', { proId: r.rafa, serviceId: r.curto, start: slots[0] })).status, 409, 'a trava do horário voltou junto');
  assert.ok(readdirSync(server.dir).some((f) => /antes-da-restauracao/.test(f)), 'o banco anterior foi guardado');
  const next = await bookOnSite(ana, r.rafa, r.curto, slots[2]); // continua funcionando, inclusive o que depende da chave de cifra
  assert.equal(next.status, 'confirmed');
});

test('backup danificado ou de outra coisa é recusado sem tocar no banco atual', async () => {
  await server.halt();
  const original = readFileSync(server.dbFile);
  const torn = join(server.dir, 'cortado.db'), other = join(server.dir, 'outro.db');
  writeFileSync(torn, readFileSync(join(server.dir, 'copia.db')).subarray(0, 40_000)); writeFileSync(other, 'isto não é um banco');
  for (const f of [torn, other, join(server.dir, 'nao-existe.db')]) assert.equal((await cli('restore', f, '--replace', '--admin', OWNER_EMAIL)).code, 1, f);
  assert.deepEqual(readFileSync(server.dbFile), original);
  await server.start(server.port);
});

test('encerramento brusco: o que foi respondido como confirmado continua lá, e o servidor volta sozinho', async () => {
  const bia = await enter(server, google, 'bia@exemplo.com'), slots = await laterSlots(bia, r.leo, r.curto, 4), done = [];
  const work = (async () => { for (const s of slots.slice(0, 40)) { try { done.push((await bookOnSite(bia, r.leo, r.curto, s)).id); } catch { return; } } })();
  while (done.length < 3) await new Promise((x) => { setTimeout(x, 5); });
  server.run.proc.kill('SIGKILL');
  await server.run.exit; await work;
  assert.ok(existsSync(`${server.dbFile}.pid`), 'sobrou o registro do processo morto');
  const check = await cli('backup', join(server.dir, 'depois-da-queda.db')); // confere a integridade
  assert.equal(check.code, 0, check.text);
  await server.start(server.port);
  const ids = new Set(ok(await bia.get('/api/bookings')).bookings.map((b) => b.id));
  assert.ok(done.length >= 3 && done.every((id) => ids.has(id)));
  assert.deepEqual(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE pro_id = ? AND kind = ?').get(r.leo, 'booking').n), ids.size * 2, 'nem horário sem dono, nem agendamento sem horário');
});

test('desfazer uma restauração: o banco guardado traz também o que só estava no diário', async () => {
  const id = ok(await owner.post('/api/staff/clients', { name: 'Só no Diário' })).id;
  server.run.proc.kill('SIGKILL'); await server.run.exit;
  assert.ok(existsSync(`${server.dbFile}-wal`), 'queda com dados no -wal');
  writeFileSync(`${server.dbFile}.pid`, String(process.pid)); // o número do processo morto foi reaproveitado por outro programa
  assert.equal((await cli('restore', join(server.dir, 'copia.db'), '--replace', '--admin', OWNER_EMAIL)).code, 0);
  const kept = readdirSync(server.dir).filter((f) => /antes-da-restauracao.*\d$/.test(f)).sort().at(-1);
  assert.equal((await cli('restore', join(server.dir, kept), '--replace', '--admin', OWNER_EMAIL)).code, 0);
  assert.ok(!readdirSync(server.dir).some((f) => /restaurando/.test(f)), 'não deixa sobras');
  await server.start(server.port); owner = await enter(server, google, OWNER_EMAIL, 'staff');
  assert.equal(ok(await owner.get(`/api/staff/clients/${id}`)).name, 'Só no Diário');
});

/* ═════ V1.0: rotina, cifra e ambiente isolado ═════ */
const KEY = 'k'.repeat(16) + '0123456789abcdef', KEY2 = 'outra-chave-de-backup-com-mais-de-32-caracteres';
const files = (d = 'backups') => (existsSync(join(server.dir, d)) ? readdirSync(join(server.dir, d)).filter((f) => /^test-[0-9a-f]{6}-/.test(f)).sort() : []);

test('restauração em ambiente isolado: clientes, equipe, agenda, comissões e CRM completos, e a base ativa intocada', async () => {
  const bia = await enter(server, google, 'isolada@exemplo.com'), [a, b] = await laterSlots(bia, r.rafa, r.curto, 6);
  await bookOnSite(bia, r.rafa, r.curto, a);
  const c = ok(await owner.post('/api/staff/clients', { name: 'Cliente do CRM', phone: '11977776666', consent: 'granted' })).id;
  const past = ok(await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.curto, start: b, clientId: c }));
  server.db((d) => { d.prepare('UPDATE bookings SET start = start - 1728000000, end = end - 1728000000 WHERE id = ?').run(past.id); d.prepare('DELETE FROM slot_units WHERE ref = ?').run(past.id); });
  ok(await owner.patch(`/api/staff/bookings/${past.id}`, { status: 'completed' }));
  ok(await owner.post('/api/staff/crm/contacts/register', { clientId: c, note: 'Ligou' }));
  extraEnv = { BACKUP_ENCRYPTION_KEY: KEY };
  assert.equal((await cli('backup')).code, 0);
  const made = join(server.dir, 'backups', files().at(-1)), copy = join(server.dir, 'isolado', 'teste.db');
  const out = await cli('restore', made, '--to', copy);
  assert.equal(out.code, 0, out.text);
  const dump = (file) => { const d = new DatabaseSync(file, { readOnly: true }); try { return Object.fromEntries(['establishments', 'settings', 'clients', 'professionals', 'professional_services', 'services', 'bookings', 'slot_units', 'commission_rules', 'crm_interactions', 'staff', 'media', 'audit_log'].map((t) => [t, d.prepare(`SELECT * FROM ${t}`).all().map((x) => JSON.stringify(x)).sort()])); } finally { d.close(); } };
  const [live, iso] = [dump(server.dbFile), dump(copy)];
  for (const t of Object.keys(live)) assert.deepEqual(iso[t], live[t], t);
  assert.ok(live.crm_interactions.length && live.clients.length && live.slot_units.length && live.bookings.some((x) => JSON.parse(x).commission_value > 0));
  assert.equal((await cli('restore', made, '--to', copy)).code, 1, 'nunca escreve por cima de um arquivo existente');
  // As regras continuam valendo na base restaurada: o mesmo horário não entra duas vezes
  const d = new DatabaseSync(copy), u = d.prepare('SELECT pro_id, unit FROM slot_units LIMIT 1').get();
  try { assert.throws(() => d.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES (?,?, 'booking', 'x')").run(u.pro_id, u.unit), /UNIQUE/); } finally { d.close(); }
  extraEnv = {};
});

test('backup cifrado: ilegível sem a chave, recusado se adulterado, e abre com a chave antiga depois da troca', async () => {
  extraEnv = { BACKUP_ENCRYPTION_KEY: KEY };
  const file = join(server.dir, 'cifrado.enc');
  assert.equal((await cli('backup', file)).code, 0);
  const raw = readFileSync(file);
  for (const s of ['SQLite format', 'Cliente do CRM', '977776666']) assert.ok(!raw.includes(s), s);
  assert.equal(statSync(file).mode & 0o077, 0, 'legível só pelo dono');
  assert.equal((await cli('verify', file)).code, 0);
  extraEnv = { BACKUP_ENCRYPTION_KEY: KEY2 };
  assert.match((await cli('verify', file)).text, /outra chave/);
  extraEnv = { BACKUP_ENCRYPTION_KEY: KEY2, BACKUP_ENCRYPTION_KEYS_OLD: KEY };
  assert.equal((await cli('verify', file)).code, 0);
  for (const at of [15, 40, raw.length - 1]) { const bad = Buffer.from(raw); bad[at] ^= 1; writeFileSync(`${file}.x`, bad); assert.equal((await cli('verify', `${file}.x`)).code, 1, `byte ${at}`); }
  extraEnv = { BACKUP_ENCRYPTION_KEY: 'curta' };
  assert.equal((await cli('backup')).code, 1);
  extraEnv = {};
  assert.ok(!readdirSync(server.dir).some((f) => /agenda-tmp|parcial/.test(f)), 'nenhuma cópia aberta fica para trás');
});

test('rotina: retenção só apaga o que ela criou, segunda cópia conferida, e sucesso e falha registrados', async () => {
  extraEnv = { BACKUP_KEEP: '3', BACKUP_MIRROR_DIR: join(server.dir, 'outro-disco') };
  writeFileSync(join(server.dir, 'backups', 'guardar-para-sempre.db'), 'x');
  for (let i = 0; i < 5; i++) { const r5 = await cli('backup'); assert.equal(r5.code, 0, r5.text); }
  assert.deepEqual([files().filter((f) => !f.endsWith('.key')).length, files('outro-disco').length], [3, 3]);
  assert.ok(existsSync(join(server.dir, 'backups', 'guardar-para-sempre.db')));
  assert.equal((await cli('verify', join(server.dir, 'outro-disco', files('outro-disco')[0]))).code, 0);
  extraEnv = { BACKUP_DIR: join(server.dbFile, 'impossivel') };
  assert.equal((await cli('backup')).code, 1);
  extraEnv = {};
  const st = JSON.parse(readFileSync(`${server.dbFile}.backup.json`, 'utf8'));
  assert.deepEqual([st.ok, st.okAt > Date.now() - 60_000], [false, true], 'a falha fica registrada sem apagar a data do último bom');
  assert.match(readFileSync(join(server.dir, 'backups', 'registro.log'), 'utf8'), /INFO backup\.ok/);
});

/* ═════ Achados da revisão adversarial ═════ */
test('o banco sumiu e o diário antigo ficou: a restauração não mistura os dois', async () => {
  const file = join(server.dir, 'orfao.db'); assert.equal((await cli('backup', file)).code, 0);
  for (let i = 0; i < 40; i++) ok(await owner.post('/api/staff/clients', { name: `Depois da cópia ${i}` }));
  server.run.proc.kill('SIGKILL'); await server.run.exit;
  assert.ok(statSync(`${server.dbFile}-wal`).size > 0); rmSync(server.dbFile);
  const x = await cli('restore', file, '--admin', OWNER_EMAIL); // não existe banco: dispensa --replace; a empresa é reconhecida pelo arquivo ao lado
  assert.equal(x.code, 0, x.text);
  await server.start(server.port);
  const d = new DatabaseSync(server.dbFile, { readOnly: true }); assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); d.close();
  owner = await enter(server, google, OWNER_EMAIL, 'staff');
  assert.equal(ok(await owner.get('/api/staff/clients?q=depois')).total, 0);
});

test('duas instâncias na mesma pasta, e várias cópias ao mesmo tempo: uma não apaga nem estraga a da outra', async () => {
  const shared = join(server.dir, 'compartilhada'), other = join(server.dir, 'filial.db'); extraEnv = { BACKUP_DIR: shared, BACKUP_KEEP: '2' };
  copyFileSync(join(server.dir, 'orfao.db'), other);
  const run = (db) => new Promise((res) => { execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../server/backup.js', import.meta.url)), 'backup', '--db', db], { env: { ...process.env, NT_IGNORE_DOTENV: '1', ...extraEnv } }, (err, out, fail) => res({ code: err?.code || 0, text: out + fail })); });
  assert.equal((await run(other)).code, 0);
  for (const x of await Promise.all([1, 2, 3, 4].map(() => run(server.dbFile)))) assert.equal(x.code, 0, x.text);
  const names = readdirSync(shared).filter((f) => f.endsWith('.db'));
  assert.deepEqual([names.filter((f) => f.startsWith('filial-')).length, names.filter((f) => f.startsWith('test-')).length], [1, 2]);
  for (const f of names) assert.equal((await cli('verify', join(shared, f))).code, 0, f);
  extraEnv = {};
});

test('backup interrompido à força: nenhum dado aberto na pasta das cópias, e a sobra é limpa na próxima vez', async () => {
  const dir = join(server.dir, 'interrompido'), env = { ...process.env, NT_IGNORE_DOTENV: '1', BACKUP_DIR: dir, BACKUP_ENCRYPTION_KEY: KEY };
  server.db((d) => { d.exec('CREATE TABLE IF NOT EXISTS peso (x BLOB)'); const add = d.prepare('INSERT INTO peso VALUES (randomblob(1000000))'); for (let i = 0; i < 40; i++) add.run(); });
  for (const ms of [80, 130, 180, 240, 320]) { const p = execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../server/backup.js', import.meta.url)), 'backup', '--db', server.dbFile], { env }, () => {}); await new Promise((f) => { setTimeout(f, ms); }); p.kill('SIGKILL'); await new Promise((f) => { p.on('exit', f); if (p.exitCode !== null || p.signalCode) f(); }); }
  for (const f of existsSync(dir) ? readdirSync(dir) : []) assert.ok(!readFileSync(join(dir, f)).subarray(0, 16).toString().startsWith('SQLite format'), `aberto na pasta das cópias: ${f}`);
  extraEnv = { BACKUP_DIR: dir, BACKUP_ENCRYPTION_KEY: KEY }; assert.equal((await cli('backup')).code, 0); extraEnv = {};
  assert.ok(!readdirSync(server.dir).some((f) => f.startsWith('.agenda-tmp')), 'temporários antigos apagados');
  server.db((d) => d.exec('DROP TABLE peso'));
});
