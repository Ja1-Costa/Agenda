// Restauração em condições reais: sessões, autorização, empresa certa, backup inconsistente, falha em cada ponto da troca,
// alerta e novo backup pelo painel, conferência com o Google Agenda e as recusas de contato.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, OWNER_EMAIL, phone, realServer, tryStart, until } from './helpers.js';

const CLI = fileURLToPath(new URL('../server/backup.js', import.meta.url)), LEO = 'leo@exemplo.com', KEEP = ['--replace', '--admin', OWNER_EMAIL];
let google, r, server, owner, n = 0;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const cliOn = (db, args, env = {}, opts = {}) => new Promise((res) => { execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args, '--db', db], { env: { PATH: process.env.PATH, NT_IGNORE_DOTENV: '1', NODE_ENV: 'test', BACKUP_DIR: join(dirname(db), 'backups'), ...env }, ...opts }, (err, out, fail) => res({ code: err ? err.code ?? err.signal : 0, text: out + fail })); });
const cli = (args, env, opts) => cliOn(server.dbFile, args, env, opts);
const save = async (name = `c${++n}.db`) => { const f = join(server.dir, name), x = await cli(['backup', f]); assert.equal(x.code, 0, x.text); return f; };
const login = async () => { owner = await enter(server, google, OWNER_EMAIL, 'staff'); return owner; };
const restore = async (file, args = KEEP) => { await server.halt(); const x = await cli(['restore', file, ...args]); await server.start(server.port); return x; };
const client = async (extra = {}) => ok(await owner.post('/api/staff/clients', { name: `Pessoa ${++n}`, phone: phone(), consent: 'granted', ...extra })).id;
/** Tudo o que importa no banco, para provar que nada mudou. */
const picture = (file = server.dbFile) => { const d = new DatabaseSync(file, { readOnly: true }); try { return JSON.stringify(['clients', 'bookings', 'slot_units', 'staff', 'services', 'settings', 'users', 'sessions', 'crm_interactions'].map((t) => d.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all())); } finally { d.close(); } };
const leftovers = () => readdirSync(server.dir).filter((f) => /agenda-tmp|restaurando|parcial/.test(f));
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); await owner.put('/api/staff/settings', { maxUpcoming: 0 }); });
after(async () => { await server.stop(); await google.stop(); });

/* ═════ Autenticação ═════ */
test('sessão encerrada, expirada ou ativa no backup: nenhuma volta a valer, nem com o token antigo em chamadas diretas', async () => {
  const [out, old, live] = [await enter(server, google, 'saiu@exemplo.com'), await enter(server, google, 'expirou@exemplo.com'), await enter(server, google, 'ativa@exemplo.com')];
  const staff = await enter(server, google, LEO, 'staff'), jars = [out, old, live, staff, owner].map((b) => [b, [...b.jar]]);
  server.db((d) => d.exec("UPDATE sessions SET expires_at = 1 WHERE user_id = (SELECT id FROM users WHERE email = 'expirou@exemplo.com')"));
  const file = await save();
  assert.equal(new DatabaseSync(file, { readOnly: true }).prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0, 'o backup nem leva sessões');
  ok(await out.post('/api/auth/logout')); ok(await staff.post('/api/staff/auth/logout'));
  // Pior caso: um arquivo de versão anterior, que ainda traz as sessões dentro
  const dirty = join(server.dir, 'com-sessoes.db'); await server.halt(); copyFileSync(server.dbFile, dirty);
  const d = new DatabaseSync(dirty); d.exec("INSERT INTO sessions SELECT 'x' || token_hash, user_id, kind, establishment_id, created_at, last_seen, expires_at, idle_ms, mfa_ok, ip, user_agent FROM sessions"); d.close();
  await server.start(server.port);
  const x = await restore(dirty); assert.equal(x.code, 0, x.text);
  assert.match(x.text, /A restauração foi concluída\. Por segurança, as sessões anteriores foram encerradas\. Entre novamente/);
  for (const [b, jar] of jars) {
    b.jar.clear(); for (const [k, v] of jar) b.jar.set(k, v);
    assert.equal((await b.get(b === staff || b === owner ? '/api/staff/clients' : '/api/bookings')).status, 401);
  }
  assert.equal(server.db((q) => q.prepare('SELECT COUNT(*) AS n FROM sessions').get().n), 0);
  // A tela explica uma vez, só para quem tinha sessão
  assert.match(ok(await owner.get('/api/staff/auth/options')).notice, /Entre novamente/);
  assert.equal(ok(await owner.get('/api/staff/auth/options')).notice, null);
  assert.match(ok(await live.get('/api/catalog')).notice, /Entre novamente/);
  assert.equal(ok(await server.browser().get('/api/catalog')).notice, undefined);
  await login(); assert.equal((await owner.get('/api/staff/clients')).status, 200, 'e a nova entrada funciona');
});

test('banco antigo colocado no lugar à mão, sem o comando: as sessões dele também não valem', async () => {
  const b = await enter(server, google, 'mao@exemplo.com'), jar = [...b.jar];
  await server.halt(); const old = join(server.dir, 'copiado.db'); copyFileSync(server.dbFile, old); await server.start(server.port);
  assert.equal((await b.get('/api/bookings')).status, 200, 'reiniciar sem trocar o banco não desconecta ninguém');
  ok(await b.post('/api/auth/logout'));
  await server.halt(); copyFileSync(old, server.dbFile); await server.start(server.port);
  for (const [k, v] of jar) b.jar.set(k, v);
  assert.equal((await b.get('/api/bookings')).status, 401);
  await login();
});

test('quem pode restaurar: só com proprietário ativo identificado, só o usuário do servidor, e nunca pela internet', async () => {
  ok(await owner.post('/api/staff/access', { email: 'gerente@exemplo.com', role: 'manager' }));
  const manager = await enter(server, google, 'gerente@exemplo.com', 'staff'), file = await save(), was = await (async () => { await server.halt(); return picture(); })();
  for (const [args, why] of [[['--replace'], /quem autorizou/], [['--replace', '--admin', 'gerente@exemplo.com'], /não é proprietário/], [['--replace', '--admin', 'ninguem@exemplo.com'], /não é proprietário/], [['--admin', OWNER_EMAIL], /--replace/]]) {
    const x = await cli(['restore', file, ...args]); assert.equal(x.code, 1); assert.match(x.text, why);
  }
  if (process.getuid?.() === 0) { chmodSync(server.dir, 0o755); chmodSync(file, 0o644); const x = await cli(['restore', file, ...KEEP], {}, { uid: 65534, gid: 65534 }); assert.equal(x.code, 1); assert.match(x.text, /Sem autorização|não é um banco|EACCES/); }
  assert.equal(picture(), was); assert.deepEqual(leftovers(), []);
  await server.start(server.port);
  for (const b of [owner, manager, server.browser()]) for (const path of ['/api/staff/restore', '/api/staff/backup/restore', '/api/restore']) assert.equal((await b.post(path, { file })).status, 404, path);
});

/* ═════ Integridade ═════ */
test('backup de outra empresa é recusado; a outra empresa nem percebe', async () => {
  const other = await realServer(google);
  try {
    const foreign = join(server.dir, 'outra.db'); assert.equal((await cliOn(other.server.dbFile, ['backup', foreign])).code, 0);
    const mine = await save();
    await server.halt(); const was = picture();
    for (const extra of [[], ['--empresa', 'Meu estabelecimento']]) { const x = await cli(['restore', foreign, ...KEEP, ...extra]); assert.equal(x.code, 1); assert.match(x.text, /pertence a outra empresa/); }
    assert.equal(picture(), was);
    assert.equal((await cli(['restore', mine, ...KEEP])).code, 0);
    await server.start(server.port); await login();
    assert.equal((await other.owner.get('/api/staff/clients')).status, 200, 'restaurar uma empresa não encerra a sessão da outra');
    // Servidor novo, sem dados: não há com o que comparar, então a pessoa confirma o nome
    const fresh = join(server.dir, 'novo-servidor', 'agenda.db');
    const ask = await cliOn(fresh, ['restore', mine, '--admin', OWNER_EMAIL]); assert.equal(ask.code, 1); assert.match(ask.text, /Confirme com --empresa/);
    assert.equal((await cliOn(fresh, ['restore', mine, '--admin', OWNER_EMAIL, '--empresa', 'Outro Nome'])).code, 1);
    assert.equal(existsSync(fresh), false);
    const name = ok(await owner.get('/api/catalog')).settings.name;
    assert.equal((await cliOn(fresh, ['restore', mine, '--admin', OWNER_EMAIL, '--empresa', name])).code, 0);
  } finally { await other.server.stop(); }
});

test('estruturalmente válido, mas incoerente: cada defeito é encontrado, na conferência, na geração e na restauração', async () => {
  const b = await enter(server, google, 'coerente@exemplo.com'), slots = await laterSlots(b, r.rafa, r.curto, 5);
  await bookOnSite(b, r.rafa, r.curto, slots[0]); await bookOnSite(b, r.rafa, r.curto, slots[3]);
  const good = await save();
  const one = "(SELECT id FROM bookings WHERE status = 'confirmed' ORDER BY start LIMIT 1)", two = "(SELECT id FROM bookings WHERE status = 'confirmed' ORDER BY start DESC LIMIT 1)";
  const defects = {
    'horário sem reserva': 'DELETE FROM slot_units', 'bloqueio sem horário': "INSERT INTO blocks (id, establishment_id, pro_id, start, end, created_at) SELECT 'blk', establishment_id, id, 1800000000000, 1800003600000, 1 FROM professionals LIMIT 1", 'bloco a mais': `INSERT INTO slot_units (pro_id, unit, kind, ref) SELECT pro_id, unit + 900, 'booking', ref FROM slot_units LIMIT 1`, 'ninguém para administrar': "UPDATE staff SET active = 0", 'expediente de outro tipo': "UPDATE professionals SET hours = '5'", 'comissão em texto': "UPDATE bookings SET commission_value = 'x'",
    'horário reservado sem atendimento': "UPDATE bookings SET status = 'cancelled'", 'dois atendimentos no mesmo horário': `UPDATE bookings SET start = (SELECT start FROM bookings WHERE id = ${one}), end = (SELECT end FROM bookings WHERE id = ${one}) WHERE id = ${two}`,
    'fim antes do início': `UPDATE bookings SET end = start - 1 WHERE id = ${one}`, 'preço negativo': 'UPDATE bookings SET price = -5', 'preço em texto': "UPDATE bookings SET price = 'abc'", 'data em texto': `UPDATE bookings SET start = 'ontem' WHERE id = ${one}`, 'cliente sem nome': "UPDATE clients SET name = ' '",
    'atendimento sem profissional': `UPDATE bookings SET pro_id = 'nao-existe' WHERE id = ${one}`, 'atendimento sem cliente': `UPDATE bookings SET customer_id = 'nao-existe' WHERE id = ${one}`, 'dado de outra empresa': "UPDATE clients SET establishment_id = 'outra'",
    'expediente ilegível': "UPDATE professionals SET hours = 'xx'", 'configuração ilegível': "UPDATE settings SET value = '{' WHERE key = 'app'", 'sem configuração': "DELETE FROM settings WHERE key = 'app'", 'sem dono': "UPDATE establishments SET status = 'suspended'", 'sem identificação': "DELETE FROM instance WHERE key = 'id'",
    'token aberto': "UPDATE users SET refresh_token = 'aberto'", 'versão do futuro': "INSERT INTO schema_migrations VALUES (99, 'x', 1)", 'histórico incompleto': 'DELETE FROM schema_migrations WHERE version = 3', 'tabela faltando': 'DROP TABLE waitlist_offers', 'campo faltando': 'ALTER TABLE products DROP COLUMN description', 'sem proteção contra repetição': 'DROP INDEX staff_pro',
    'e-mail repetido na equipe': "PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = replace(sql, 'UNIQUE (establishment_id, email)', 'CHECK (1)') WHERE name = 'staff'",
  };
  for (const [what, sql] of Object.entries(defects)) {
    const f = join(server.dir, 'defeito.db'); rmSync(f, { force: true }); copyFileSync(good, f); chmodSync(f, 0o600);
    const d = new DatabaseSync(f); d.exec(`PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON; ${sql}`); d.close();
    const v = await cli(['verify', f]); assert.equal(v.code, 1, `aprovado indevidamente: ${what}`);
    if (Object.keys(defects).indexOf(what) % 6 === 0) { const made = join(server.dir, 'nao-deve-existir.db'); assert.equal((await cliOn(f, ['backup', made])).code, 1, `gerou: ${what}`); assert.equal(existsSync(made), false); const x = await cli(['restore', f, '--to', join(server.dir, 'nem-este.db')]); assert.equal(x.code, 1); assert.equal(existsSync(join(server.dir, 'nem-este.db')), false); }
  }
  assert.equal((await cli(['verify', good])).code, 0, 'e o bom continua aprovado');
});

/* ═════ Falha na geração ═════ */
test('backup que falha: o último válido fica, a gestão é avisada uma vez, gera outro pelo painel e só então o aviso sai', async () => {
  const notice = async (b = owner) => ok(await b.get('/api/staff/dashboard')).backup;
  assert.equal((await cli(['backup'])).code, 0);
  const dir = join(server.dir, 'backups'), good = readdirSync(dir).filter((f) => f.endsWith('.db')), bytes = readFileSync(join(dir, good[0]));
  assert.equal(await notice(), null);
  // A rotina automática encontra dados incoerentes
  const units = server.db((d) => { const u = d.prepare("SELECT * FROM slot_units WHERE kind = 'booking'").all(); d.exec("DELETE FROM slot_units WHERE kind = 'booking'"); return u; });
  for (let i = 0; i < 3; i++) assert.equal((await cli(['backup'])).code, 1);
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.db')), good, 'nenhum arquivo novo, nenhum apagado');
  assert.deepEqual(readFileSync(join(dir, good[0])), bytes);
  const w = await notice();
  assert.equal(w.message, 'Não foi possível concluir o backup dos seus dados. O último backup válido foi preservado. Para manter suas informações protegidas, recomendamos gerar um novo backup manual.');
  assert.ok(w.lastValidAt && !/slot|sql|\/tmp|\.db|inconsist/i.test(JSON.stringify(w)), 'nada técnico nem caminho de arquivo');
  const again = await owner.post('/api/staff/backup'); // manual, com o problema ainda presente
  assert.deepEqual([again.status, again.data.code], [409, 'backup_failed']); assert.ok(await notice(), 'o aviso continua');
  server.db((d) => { const add = d.prepare('INSERT INTO slot_units (pro_id, unit, kind, ref, owner, expires_at) VALUES (?,?,?,?,?,?)'); for (const u of units) add.run(u.pro_id, u.unit, u.kind, u.ref, u.owner, u.expires_at); });
  const [a, b] = await Promise.all([owner.post('/api/staff/backup'), owner.post('/api/staff/backup')]); // toque duplo: um backup só
  assert.deepEqual([a.status, b.status], [200, 200]); assert.equal(readdirSync(dir).filter((f) => f.endsWith('.db')).length, 2);
  assert.equal(await notice(), null);
  assert.ok(ok(await owner.get('/api/staff/backup')).lastValidAt > w.lastValidAt);
  const rec = await enter(server, google, LEO, 'staff'); assert.equal((await rec.post('/api/staff/backup')).status, 403);
  await server.halt(); assert.match(server.log, /backup\.manual_failed/); server.log = ''; await server.start(server.port);
});

/* ═════ Troca atômica ═════ */
test('falha ou queda em qualquer ponto da troca: o banco fica inteiro, ou o de antes ou o restaurado, nunca um meio-termo', async () => {
  const file = await save(); await client({ name: 'Depois do backup' }); await server.halt();
  const was = picture();
  for (const step of ['antes-de-guardar', 'guardado', 'antes-da-troca', 'depois-da-troca', 'conferido']) {
    const x = await cli(['restore', file, ...KEEP], { RESTORE_FAIL_AT: step });
    assert.equal(x.code, 1, step); assert.match(x.text, /falhou e foi desfeita. Os dados atuais continuam/);
    assert.equal(picture(), was, `falha em ${step}`); assert.deepEqual(leftovers(), [], step);
  }
  for (const step of ['antes-de-guardar', 'guardado', 'antes-da-troca']) {
    assert.equal((await cli(['restore', file, ...KEEP], { RESTORE_KILL_AT: step })).code, 'SIGKILL', step);
    await server.start(server.port); await login(); // o servidor se recupera sozinho ao iniciar
    assert.equal(ok(await owner.get('/api/staff/clients?q=depois%20do%20backup')).total, 1, `queda em ${step}`);
    await server.halt(); assert.ok(!existsSync(`${server.dbFile}.restaurando.json`));
  }
  assert.equal((await cli(['restore', file, ...KEEP], { RESTORE_KILL_AT: 'depois-da-troca' })).code, 'SIGKILL');
  await server.start(server.port); await login();
  assert.equal(ok(await owner.get('/api/staff/clients?q=depois%20do%20backup')).total, 0, 'a troca já tinha acontecido: fica o restaurado, completo');
  assert.equal(server.db((d) => d.prepare('PRAGMA integrity_check').get().integrity_check), 'ok');
  await server.halt(); await server.start(server.port); server.log = '';
});

test('duas restaurações ao mesmo tempo: só uma acontece; e o servidor não sobe no meio', async () => {
  const file = await save(); await server.halt();
  const slow = cli(['restore', file, ...KEEP], { RESTORE_WAIT_AT: 'guardado' });
  await until(() => existsSync(`${server.dbFile}.restaurando.json`), { what: 'início' });
  const second = await cli(['restore', file, ...KEEP]); assert.equal(second.code, 1); assert.match(second.text, /restauração em andamento/);
  const up = await tryStart({ DB_FILE: server.dbFile }); assert.equal(up.started, false); assert.match(up.output, /restauração em andamento/);
  assert.equal((await slow).code, 0);
  const many = await Promise.all([1, 2, 3, 4].map(() => cli(['restore', file, ...KEEP]))); assert.ok(many.some((x) => x.code === 0) && many.every((x) => x.code === 0 || /em andamento/.test(x.text)));
  await server.start(server.port); await login();
  const live = await cli(['restore', file, ...KEEP]); assert.equal(live.code, 1); assert.match(live.text, /servidor está usando/);
  assert.equal((await owner.get('/api/staff/clients')).status, 200);
});

/* ═════ CRM e acessos ═════ */
test('o que as pessoas decidiram depois do backup continua valendo: recusa, carência, acesso retirado e duas etapas', async () => {
  const tel = phone(), known = await client({ phone: tel }), rested = await client(), file = await save();
  ok(await owner.patch(`/api/staff/clients/${known}`, { consent: 'denied', doNotContact: true }));
  const late = phone(), newer = await client({ phone: late }); ok(await owner.patch(`/api/staff/clients/${newer}`, { consent: 'denied', doNotContact: true })); // nem existia no backup
  ok(await owner.post('/api/staff/crm/contacts/register', { clientId: rested }));
  const access = ok(await owner.get('/api/staff/access')), row = (access.items || access.access || access.people || Object.values(access).find(Array.isArray)).find((x) => x.email === 'gerente@exemplo.com');
  ok(await owner.patch(`/api/staff/access/${row.id}`, { active: false }));
  server.db((d) => d.exec("UPDATE users SET totp_enabled = 1, totp_secret = refresh_token WHERE email = 'gerente@exemplo.com'")); // ativou as duas etapas depois do backup
  const x = await restore(file); assert.equal(x.code, 0, x.text); assert.equal(server.db((d) => d.prepare("SELECT totp_enabled AS t FROM users WHERE email = 'gerente@exemplo.com'").get().t), 1);
  assert.match(x.text, /Mantidos do banco anterior/); await login();
  const contact = (id, extra = {}) => owner.post('/api/staff/crm/contacts', { clientId: id, ...extra });
  for (const extra of [{}, { reason: 'reschedule' }, { reason: 'confirmation' }, { reason: 'slot_freed' }, { force: true }]) assert.deepEqual([(await contact(known, extra)).status, (await contact(known, extra)).data.code], [409, 'blocked'], JSON.stringify(extra));
  assert.match((await contact(known)).data.error, /não deseja receber contatos. Respeitar essa escolha/);
  assert.equal((await contact(await client({ phone: late }))).data.code, 'blocked', 'recusou depois do backup, com o cadastro perdido: o número continua protegido');
  assert.equal((await contact(rested)).data.code, 'resting');
  const back = server.browser(); await assert.rejects(enter(server, google, 'gerente@exemplo.com', 'staff'), /falhou/); assert.equal((await back.get('/api/staff/clients')).status, 401);
  // Aviso de conferência e período com valores incertos, até alguém confirmar
  const d = ok(await owner.get('/api/staff/dashboard')); assert.match(d.restored.text, /conferir os agendamentos e os registros financeiros/);
  assert.ok(ok(await owner.get('/api/staff/finance')).gap.to >= d.restored.at);
  ok(await owner.post('/api/staff/restore/ack')); assert.equal(ok(await owner.get('/api/staff/dashboard')).restored, null);
  assert.ok(ok(await owner.get('/api/staff/finance')).gap, 'o Financeiro continua sinalizando o período');
});

/* ═════ Google Agenda ═════ */
test('depois de restaurar: evento que já existe é religado, o alterado e o sem par viram aviso, e nada é criado, mudado ou apagado', async () => {
  const leo = await enter(server, google, LEO, 'staff'); await linkCalendar(google, leo, { email: LEO, area: 'staff' });
  const b = await enter(server, google, 'agenda@exemplo.com'), mk = async (d) => bookOnSite(b, r.leo, r.curto, (await laterSlots(b, r.leo, r.curto, d))[0]);
  const [same, moved, gone] = [await mk(6), await mk(7), await mk(8)], cal = () => google.calendars.get(`sub-${LEO}`), ev = (id) => [...cal().values()].find((e) => e.extendedProperties?.private.bookingId === id && e.status !== 'cancelled');
  await until(() => ev(same.id) && ev(moved.id) && ev(gone.id), { what: 'eventos no Google' });
  server.db((d) => d.prepare('UPDATE bookings SET gcal_pro_event = NULL WHERE id = ?').run(same.id)); // backup feito antes de o identificador ser gravado
  const file = await save();
  const later = await mk(9); await until(() => ev(later.id), { what: 'evento posterior' });
  const e = ev(moved.id), shift = (t) => ({ dateTime: new Date(Date.parse(t.dateTime) + 2 * 3600_000).toISOString() }); e.start = shift(e.start); e.end = shift(e.end); // mudou lá fora
  ok(await b.del(`/api/bookings/${gone.id}`)); await until(() => !ev(gone.id), { what: 'cancelado no Google' });
  const own = google.addEvent(LEO, { summary: 'Particular', start: { dateTime: new Date(same.start + 5 * 3600_000).toISOString() }, end: { dateTime: new Date(same.start + 6 * 3600_000).toISOString() } });
  const photo = JSON.stringify([...cal()]), writes = () => google.requests.filter((q) => q.path.startsWith('/calendar') && q.method !== 'GET').length, w0 = writes();

  // Integração fora do ar no momento da restauração
  google.fail = { calendar: 503 };
  assert.equal((await restore(file)).code, 0); await login();
  const items = async () => ok(await owner.get('/api/staff/alerts')).items;
  const un = await until(async () => (await items()).find((x) => x.variant === 'unchecked'), { what: 'aviso de que não foi possível conferir' });
  assert.equal(un.proId, r.leo);
  google.reset();
  ok(await owner.post('/api/staff/alerts/restore', { itemId: un.itemId, action: 'retry' }));
  const all = await until(async () => { const l = await items(); return l.length === 3 && l; }, { what: 'três divergências' });
  const by = Object.fromEntries(all.map((x) => [x.variant, x]));
  assert.deepEqual([by.changed.bookingId, by.missing.bookingId, by.unmatched.bookingId], [moved.id, gone.id, null]);
  assert.equal(by.changed.start, moved.start + 2 * 3600_000);
  assert.ok(!JSON.stringify(all).includes('Particular'));
  assert.equal(server.db((d) => d.prepare('SELECT gcal_pro_event AS e FROM bookings WHERE id = ?').get(same.id).e), ev(same.id).id, 'religado pelo identificador');

  // Quantas vezes for conferido, o resultado é o mesmo, e nada é escrito no Google
  for (let i = 0; i < 3; i++) { server.db((d) => d.exec("UPDATE reconcile_state SET status = 'pending', next_at = 0")); await server.restart(); await until(() => server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM reconcile_state WHERE status = 'pending'").get().n) === 0, { what: 'nova conferência' }); }
  assert.deepEqual((await items()).map((x) => x.itemId).sort(), all.map((x) => x.itemId).sort());
  assert.equal(writes(), w0, 'nenhuma escrita no Google'); assert.equal(JSON.stringify([...cal()]), photo); assert.ok(cal().has(own));
  assert.equal(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM bookings WHERE client_id = (SELECT id FROM users WHERE email = 'agenda@exemplo.com')").get().n), 3, 'nenhum agendamento criado nem duplicado');
  // Os horários do Google continuam protegidos enquanto ninguém decide
  const c = await enter(server, google, 'outra@exemplo.com'), take = (start) => c.post('/api/holds', { proId: r.leo, serviceId: r.curto, start });
  for (const s of [later.start, by.changed.start]) assert.equal((await take(s)).data.code, 'slot_taken');

  // A pessoa decide: um é enviado como está no sistema; os outros, conferidos
  ok(await owner.post('/api/staff/alerts/restore', { itemId: by.changed.itemId, action: 'push' }));
  await until(() => Date.parse(ev(moved.id).start.dateTime) === moved.start, { what: 'horário do sistema no Google' });
  assert.equal([...cal().values()].filter((x) => x.extendedProperties?.private.bookingId === moved.id && x.status !== 'cancelled').length, 1);
  for (const x of [by.missing, by.unmatched]) ok(await owner.post('/api/staff/alerts/restore', { itemId: x.itemId, action: 'ack' }));
  assert.deepEqual(await items(), []); assert.ok(!ev(gone.id), 'o cancelado não foi recriado'); assert.ok(ev(later.id), 'nem o posterior foi apagado');
});

test('depois de reconectar a agenda, a conferência acontece antes de qualquer envio', async () => {
  const b = await enter(server, google, 'reconecta@exemplo.com'), bk = await bookOnSite(b, r.leo, r.curto, (await laterSlots(b, r.leo, r.curto, 11))[0]), cal = () => google.calendars.get(`sub-${LEO}`), ev = () => [...cal().values()].find((e) => e.extendedProperties?.private.bookingId === bk.id && e.status !== 'cancelled');
  await until(() => ev(), { what: 'evento' });
  const file = await save(); google.revoke(LEO); google.expireAccess();
  const e = ev(), was = e.start.dateTime; e.start = { dateTime: new Date(Date.parse(was) + 3600_000).toISOString() }; e.end = { dateTime: new Date(Date.parse(e.end.dateTime) + 3600_000).toISOString() };
  assert.equal((await restore(file)).code, 0); await login();
  await until(async () => ok(await owner.get('/api/staff/alerts')).items.some((x) => x.variant === 'unchecked'), { what: 'aguardando reconexão' });
  const leo = await enter(server, google, LEO, 'staff'); await linkCalendar(google, leo, { email: LEO, area: 'staff' });
  await until(async () => ok(await owner.get('/api/staff/alerts')).items.some((x) => x.variant === 'changed' && x.bookingId === bk.id), { what: 'divergência encontrada' });
  assert.notEqual(ev().start.dateTime, was, 'a mudança feita no Google não foi desfeita');
});

/* ═════ Achados da revisão adversarial ═════ */
test('um segundo servidor no mesmo banco não sobe, não atrapalha o primeiro e não abre caminho para restaurar com ele no ar', async () => {
  const file = await save(), second = await tryStart({ DB_FILE: server.dbFile });
  assert.equal(second.started, false); assert.match(second.output, /já está em uso por outro servidor/);
  const same = await tryStart({ DB_FILE: join(server.dir, 'porta.db'), PORT: String(server.port) }); assert.equal(same.started, false, 'porta ocupada');
  const x = await cli(['restore', file, ...KEEP]); assert.equal(x.code, 1); assert.match(x.text, /servidor está usando/);
  rmSync(`${server.dbFile}.pid`, { force: true }); // mesmo sem o registro do processo, a trava vale
  assert.equal((await cli(['restore', file, ...KEEP])).code, 1);
  assert.equal((await owner.get('/api/staff/clients')).status, 200);
  server.log = '';
});

test('banco atual de versão anterior: recusa, carência e acesso retirado também são mantidos', async () => {
  ok(await owner.post('/api/staff/access', { email: 'antigo@exemplo.com', role: 'manager' }));
  const a = await client(), b = await client(), file = await save();
  ok(await owner.patch(`/api/staff/clients/${a}`, { consent: 'denied', doNotContact: true })); ok(await owner.post('/api/staff/crm/contacts/register', { clientId: b }));
  server.db((d) => d.exec("UPDATE staff SET active = 0 WHERE email = 'antigo@exemplo.com'"));
  await server.halt();
  // Volta o banco atual à estrutura da versão 5
  const d = new DatabaseSync(server.dbFile); d.exec("PRAGMA foreign_keys = OFF; DROP TABLE contact_carry; DROP TABLE reconcile_state; DROP TABLE restore_items; DROP TABLE restored_sessions; ALTER TABLE external_busy DROP COLUMN booking_id; DELETE FROM instance WHERE key = 'id'; DELETE FROM schema_migrations WHERE version >= 6; DROP TABLE credentials; DROP TABLE first_access; DROP TABLE export_parts; DROP TABLE exports; DROP TABLE site_resets; DROP TABLE booking_origins; DROP TABLE booking_items; ALTER TABLE products DROP COLUMN with_booking; ALTER TABLE bookings DROP COLUMN cancel_reason; ALTER TABLE clients DROP COLUMN booking_blocked; DROP INDEX users_linked; ALTER TABLE users DROP COLUMN linked_client; ALTER TABLE users DROP COLUMN guest; ALTER TABLE users DROP COLUMN contact_email"); d.close();
  const x = await cli(['restore', file, ...KEEP]); assert.equal(x.code, 0, x.text); assert.match(x.text, /Mantidos do banco anterior/); assert.match(x.text, /Continuam sem acesso.*antigo@exemplo.com/);
  await server.start(server.port); await login();
  const go = async (id) => (await owner.post('/api/staff/crm/contacts', { clientId: id })).data.code;
  assert.deepEqual([await go(a), await go(b)], ['blocked', 'resting']);
  await assert.rejects(enter(server, google, 'antigo@exemplo.com', 'staff'), /falhou/);
});

test('backup feito por uma versão anterior, sem identificação da instância, é reconhecido pela empresa', async () => {
  const file = await save(), d = new DatabaseSync(file); d.exec("PRAGMA foreign_keys = OFF; DROP TABLE contact_carry; DROP TABLE reconcile_state; DROP TABLE restore_items; DROP TABLE restored_sessions; ALTER TABLE external_busy DROP COLUMN booking_id; DELETE FROM instance WHERE key = 'id'; DELETE FROM schema_migrations WHERE version >= 6; DROP TABLE credentials; DROP TABLE first_access; DROP TABLE export_parts; DROP TABLE exports; DROP TABLE site_resets; DROP TABLE booking_origins; DROP TABLE booking_items; ALTER TABLE products DROP COLUMN with_booking; ALTER TABLE bookings DROP COLUMN cancel_reason; ALTER TABLE clients DROP COLUMN booking_blocked; DROP INDEX users_linked; ALTER TABLE users DROP COLUMN linked_client; ALTER TABLE users DROP COLUMN guest; ALTER TABLE users DROP COLUMN contact_email"); d.close();
  const id = server.db((q) => q.prepare("SELECT value FROM instance WHERE key = 'id'").get().value);
  const x = await restore(file); assert.equal(x.code, 0, x.text);
  assert.equal(server.db((q) => q.prepare("SELECT value FROM instance WHERE key = 'id'").get().value), id, 'a identificação da instância não muda');
  await login();
});

test('quem ativou as duas etapas depois do backup continua precisando delas; desfazer uma restauração não corta quem entrou depois', async () => {
  ok(await owner.post('/api/staff/access', { email: 'novo@exemplo.com', role: 'manager' }));
  const file = await save();
  await enter(server, google, 'novo@exemplo.com', 'staff'); // primeira entrada só depois do backup
  ok(await owner.post('/api/staff/mfa/setup')); server.db((d) => d.exec(`UPDATE users SET totp_enabled = 1, totp_secret = (SELECT totp_secret FROM users WHERE email = '${OWNER_EMAIL}') WHERE email = 'novo@exemplo.com'`));
  ok(await owner.post('/api/staff/access', { email: 'contratada@exemplo.com', role: 'receptionist' }));
  const first = await restore(file); assert.equal(first.code, 0, first.text); await login();
  const again = server.browser(); const { googleLogin } = await import('./helpers.js'); await googleLogin(google, again, { email: 'novo@exemplo.com', area: 'staff' });
  assert.equal(ok(await again.get('/api/staff/me')).pending, 'mfa');
  const kept = join(server.dir, readdirSync(server.dir).filter((f) => /antes-da-restauracao-[\dTZ-]+$/.test(f)).sort().at(-1));
  const undo = await restore(kept); assert.equal(undo.code, 0, undo.text); assert.ok(!/contratada@/.test(undo.text)); await login();
  await enter(server, google, 'contratada@exemplo.com', 'staff');
});

test('o aviso de sessão encerrada é só para quem a restauração desconectou, não para quem venceu por tempo', async () => {
  const a = await enter(server, google, 'cortada@exemplo.com'), jar = [...a.jar], file = await save();
  assert.equal((await restore(file)).code, 0); await login();
  a.jar.clear(); for (const [k, v] of jar) a.jar.set(k, v); assert.match(ok(await a.get('/api/catalog')).notice, /Entre novamente/);
  const c = await enter(server, google, 'vencida@exemplo.com'); server.db((d) => d.exec("UPDATE sessions SET expires_at = 1 WHERE kind = 'site'"));
  assert.equal(ok(await c.get('/api/catalog')).notice, undefined);
});

test('equipe ilegível no banco atual não impede a restauração, e banco trocado à mão gera o mesmo aviso de conferência', async () => {
  const file = await save(); await server.halt();
  const d = new DatabaseSync(server.dbFile), page = d.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'staff'").get().rootpage, size = d.prepare('PRAGMA page_size').get().page_size; d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); d.close();
  const { openSync, writeSync, closeSync } = await import('node:fs'), fd = openSync(server.dbFile, 'r+'); writeSync(fd, Buffer.alloc(size, 7), 0, size, (page - 1) * size); closeSync(fd);
  const x = await cli(['restore', file, ...KEEP]); assert.equal(x.code, 0, x.text); await server.start(server.port); await login();
  await server.halt(); const older = join(server.dir, 'mais-antigo.db'); copyFileSync(server.dbFile, older); await server.start(server.port); await login(); await enter(server, google, 'mexeu@exemplo.com');
  await server.halt(); copyFileSync(older, server.dbFile); await server.start(server.port); await login();
  assert.match(ok(await owner.get('/api/staff/dashboard')).restored.text, /conferir/);
});

test('Google depois de restaurar: movido de pessoa ou de dia, remarcar para o horário do Google, reconectar e agendar no meio', async () => {
  const LEOB = await enter(server, google, LEO, 'staff'); await linkCalendar(google, LEOB, { email: LEO, area: 'staff' }); const rafa = await enter(server, google, 'rafa@exemplo.com', 'staff'); await linkCalendar(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' });
  const b = await enter(server, google, 'viaja@exemplo.com'), mk = async (d, k = 0) => bookOnSite(b, r.leo, r.curto, (await laterSlots(b, r.leo, r.curto, d))[k]);
  const all = () => ['leo', 'rafa'].flatMap((w) => [...(google.calendars.get(`sub-${w}@exemplo.com`)?.values() || [])]), ev = (id) => all().find((e) => e.extendedProperties?.private.bookingId === id && e.status !== 'cancelled');
  const items = async () => ok(await owner.get('/api/staff/alerts')).items, take = (pro, start) => b.post('/api/holds', { proId: pro, serviceId: r.curto, start });
  const [person, day, gone] = [await mk(16), await mk(17), await mk(18)]; await until(() => [person, day, gone].every((x) => ev(x.id)), { what: 'eventos' });
  const file = await save(), late = (await laterSlots(b, r.leo, r.curto, 19))[4];
  ok(await owner.post(`/api/staff/bookings/${person.id}/reschedule`, { proId: r.rafa, start: person.start })); ok(await owner.post(`/api/staff/bookings/${day.id}/reschedule`, { start: late })); ok(await b.del(`/api/bookings/${gone.id}`));
  await until(() => !ev(gone.id) && Date.parse(ev(day.id).start.dateTime) === late && google.calendars.get('sub-rafa@exemplo.com') && [...google.calendars.get('sub-rafa@exemplo.com').values()].some((e) => e.extendedProperties?.private.bookingId === person.id && e.status !== 'cancelled') && server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM sync_jobs').get().n) === 0, { what: 'mudanças no Google' });
  assert.equal((await restore(file)).code, 0); await login(); b.jar.clear(); const { googleLogin } = await import('./helpers.js'); await googleLogin(google, b, { email: 'viaja@exemplo.com' });
  const found = await until(async () => { const l = (await items()).filter((x) => x.kind === 'restore'), k = l.map((x) => x.variant); return k.includes('changed') && k.includes('missing') && k.includes('unmatched') && l; }, { what: 'divergências' });
  assert.ok(found.some((x) => x.variant === 'unmatched' && x.proId === r.rafa), 'o atendimento que mudou de pessoa aparece na agenda de quem o tem');
  assert.equal((await take(r.rafa, person.start)).data.code, 'slot_taken', 'e o horário continua protegido');
  assert.equal((await take(r.leo, late)).data.code, 'slot_taken');
  const writes = () => google.requests.filter((q) => q.path.startsWith('/calendar') && q.method !== 'GET').length, w0 = writes();
  assert.equal((await owner.post('/api/staff/alerts/restore', { itemId: found[0].itemId, action: 'retry' })).status, 400);
  const leo2 = await enter(server, google, LEO, 'staff'); await linkCalendar(google, leo2, { email: LEO, area: 'staff' }); await linkCalendar(google, b, { email: 'viaja@exemplo.com' });
  await new Promise((f) => { setTimeout(f, 600); });
  assert.equal(writes(), w0, 'reconectar não envia nada antes da decisão, nem na agenda do cliente'); assert.ok(!ev(gone.id));
  // A decisão sugerida funciona: remarcar aqui para o horário que o Google mostra
  ok(await owner.post(`/api/staff/bookings/${day.id}/reschedule`, { start: late }));
  await until(async () => !(await items()).some((x) => x.bookingId === day.id), { what: 'resolvido, sem conflito consigo mesmo' });
  // Agendado depois da restauração, com o Google fora do ar: segue o caminho normal, sem alarme falso
  google.fail = { calendar: 503 }; server.db((d) => d.exec("UPDATE reconcile_state SET status = 'pending', next_at = 0"));
  const fresh = await mk(22); google.reset(); await server.restart(); server.db((d) => d.exec('UPDATE sync_jobs SET next_at = 1')); await login(); ok(await owner.post(`/api/staff/bookings/${fresh.id}/sync`));
  await until(() => ev(fresh.id), { what: 'evento novo' }); assert.ok(!(await items()).some((x) => x.bookingId === fresh.id && x.kind === 'restore'));
});
