// Bancos das versões anteriores (v2 e v3) sobem na versão atual sem perder dados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../server/migrations.js';
import { CALENDAR, startFakeGoogle } from './fake-google.js';
import { at, DAY, day, dayKey, enter, laterSlots, MIN, startServer } from './helpers.js';

const HOURS = JSON.stringify(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, ['09:00', '20:00']])));
const units = (s, e) => { const out = []; for (let u = Math.floor(s / (15 * MIN)); u * 15 * MIN < e; u++) out.push(u); return out; };
let n = 0;
const ctx = { uid: (p) => `${p}${++n}`, seal: (x) => x, defaultSlug: 'principal', legacyAdminEmails: ['dono@x.com'], firstAdmin: () => false };

/** Esquema e dados como a v2 deixava (sem registro de migrations). */
function v2(db) {
  db.exec(MIGRATIONS[0].sql);
  const now = Date.now();
  db.prepare("INSERT INTO settings (key, value) VALUES ('app', ?)").run(JSON.stringify({ studioName: 'Barbearia Antiga', accentBarber: '#123456', defaultCommission: 35 }));
  db.prepare("INSERT INTO professionals (id, name, category, hours, email) VALUES ('ze', 'Zé', 'barber', ?, 'ze@x.com'), ('tati', 'Tati', 'tattoo', ?, NULL)").run(HOURS, HOURS);
  db.exec("INSERT INTO services (id, category, name, duration, price) VALUES ('corte', 'barber', 'Corte', 30, 50), ('tat', 'tattoo', 'Tattoo', 60, 300)");
  db.exec("INSERT INTO commission_rules (pro_id, service_id, percent) VALUES ('ze', 'corte', 60)");
  const user = db.prepare('INSERT INTO users (id, email, name, role, pro_id, google_sub, refresh_token, access_token, token_expiry, calendar_linked, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  user.run('u1', 'dono@x.com', 'Dono', 'admin', null, 'sub-dono@x.com', null, null, null, 0, now);
  user.run('u2', 'ze@x.com', 'Zé', 'professional', 'ze', 'sub-ze@x.com', '1//refresh-em-texto-puro', 'ya29.acesso-em-texto-puro', now + 3600_000, 1, now);
  user.run('u3', 'cli@x.com', 'Cli', 'client', null, 'sub-cli@x.com', null, null, null, 0, now);
  for (let i = 0; i < 40; i++) user.run(`x${i}`, `x${i}@x.com`, 'Outro', 'client', null, `sub-x${i}`, `1//refresh-em-texto-puro-${'r'.repeat(90)}${i}`, `ya29.acesso-em-texto-puro-${'a'.repeat(200)}${i}`, now, 1, now);
  const ins = db.prepare('INSERT INTO bookings (id, pro_id, service_id, client_id, client_name, client_phone, start, end, price, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const past = (d) => at(-d, '10:00'), next = at(5, '10:00');
  ins.run('b1', 'ze', 'corte', 'u3', 'Cli', '(11) 91111-2222', past(40), past(40) + 30 * MIN, 50, now);
  ins.run('b2', 'ze', 'corte', null, 'Cli', '11 91111-2222', past(20), past(20) + 30 * MIN, 50, now); // mesmo telefone, outra grafia
  ins.run('b3', 'ze', 'corte', null, 'Outro', '(21) 3333-4444', next, next + 30 * MIN, 50, now);
  for (const u of units(next, next + 30 * MIN)) db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES ('ze', ?, 'booking', 'b3')").run(u);
  return { next };
}

/** Aplica a migration 2 por cima e acrescenta o que só existia na v3. */
function v3(db) {
  const { next } = v2(db), now = Date.now();
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(MIGRATIONS[1].sql);
  MIGRATIONS[1].run(db, ctx);
  db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  for (const m of MIGRATIONS.slice(0, 2)) db.prepare('INSERT INTO schema_migrations VALUES (?,?,?)').run(m.version, m.name, now);
  const E = 'est_default', user = db.prepare("INSERT INTO users (id, email, name, role, totp_secret, totp_enabled, created_at) VALUES (?,?,?, 'client', ?, ?, ?)");
  user.run('u4', 'Recepcao@x.com', 'Recepção', 'JBSWY3DPEHPK3PXP', 1, now); user.run('u5', 'saiu@x.com', 'Saiu', null, 0, now);
  const mem = db.prepare('INSERT INTO memberships (establishment_id, user_id, role, status, perms_add, created_at) VALUES (?,?,?,?,?,?)');
  mem.run(E, 'u4', 'receptionist', 'active', '["finance.view"]', now); mem.run(E, 'u5', 'manager', 'revoked', '[]', now);
  const inv = db.prepare('INSERT INTO invites (id, establishment_id, email, role, pro_id, token_hash, expires_at, created_at, revoked_at) VALUES (?,?,?,?,?,?,?,?,?)');
  inv.run('i1', E, 'tati@x.com', 'professional', 'tati', 'h1', now + DAY, now, null); inv.run('i2', E, 'vencido@x.com', 'manager', null, 'h2', now - DAY, now, null); inv.run('i3', E, 'revogado@x.com', 'manager', null, 'h3', now + DAY, now, now);
  const s = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'app'").get().value);
  db.prepare("UPDATE settings SET value = ? WHERE key = 'app'").run(JSON.stringify({ ...s, heroTitle: 'Título antigo', categories: { barber: true, tattoo: false }, crm: { toleranceDays: 9 } }));
  db.prepare("UPDATE clients SET consent = 'granted', notes = 'Gosta de café' WHERE user_id = 'u3'").run();
  db.prepare("INSERT INTO sessions (token_hash, user_id, kind, created_at, last_seen, expires_at, idle_ms) VALUES ('x', 'u1', 'staff', ?, ?, ?, 1000000)").run(now, now, now + DAY);
  db.prepare("INSERT INTO holds (id, user_id, pro_id, service_id, start, end, expires_at, establishment_id) VALUES ('h1', 'u3', 'ze', 'corte', ?, ?, ?, ?)").run(next + 60 * MIN, next + 90 * MIN, now + 5 * MIN, E);
  db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref, owner, expires_at) VALUES ('ze', ?, 'hold', 'h1', 'u3', ?)").run(units(next + 60 * MIN, next + 61 * MIN)[0], now + 5 * MIN);
  db.prepare("INSERT INTO blocks (id, establishment_id, pro_id, start, end, reason, created_at) VALUES ('blk', ?, 'ze', ?, ?, 'Curso', ?)").run(E, next + 120 * MIN, next + 135 * MIN, now);
  db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES ('ze', ?, 'block', 'blk')").run(units(next + 120 * MIN, next + 135 * MIN)[0]);
  return { next };
}

async function migrated(build, check) {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-mig-')), file = join(dir, 'antigo.db'), google = await startFakeGoogle();
  const db = new DatabaseSync(file);
  const info = build(db);
  google.refresh.set('1//refresh-em-texto-puro', { user: { sub: 'sub-ze@x.com', email: 'ze@x.com' }, scope: CALENDAR }); // autorização antiga ainda válida
  db.close();
  let server;
  try {
    server = await startServer({ ...google.env, DB_FILE: file, OWNER_EMAILS: 'dono@x.com' });
    await check({ server, google, dir, file, ...info });
  } finally { await server?.stop(); await google.stop(); rmSync(dir, { recursive: true, force: true }); }
}
const one = (server, sql, ...a) => server.db((d) => { const r = d.prepare(sql).get(...a); return r && { ...r }; });

async function common({ server, google, next }) {
  const anon = server.browser(), cat = (await anon.get('/api/catalog')).data;
  assert.deepEqual([cat.settings.name, cat.settings.brandColor], ['Barbearia Antiga', '#123456']);
  assert.deepEqual(cat.pros.find((p) => p.id === 'ze').services, ['corte'], 'cada profissional continua com os serviços da sua categoria');
  assert.equal(one(server, 'SELECT COUNT(*) AS n FROM bookings').n, 3);
  assert.deepEqual(one(server, "SELECT status, service_name, commission_pct, commission_value FROM bookings WHERE id = 'b1'"), { status: 'completed', service_name: 'Corte', commission_pct: 60, commission_value: 30 });
  assert.deepEqual(one(server, "SELECT status, commission_value FROM bookings WHERE id = 'b3'"), { status: 'confirmed', commission_value: null });
  assert.equal(one(server, "SELECT customer_id AS c FROM bookings WHERE id = 'b1'").c, one(server, "SELECT customer_id AS c FROM bookings WHERE id = 'b2'").c, 'telefones equivalentes viram o mesmo cliente');
  assert.deepEqual(one(server, "SELECT expected_days AS d FROM services WHERE id = 'tat'"), { d: null });
  assert.equal(one(server, 'SELECT COUNT(*) AS n FROM schema_migrations').n, MIGRATIONS.length);
  server.db((d) => { assert.deepEqual(d.prepare('PRAGMA foreign_key_check').all(), []); assert.equal(d.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); });

  // Equipe: papéis viram acesso por e-mail; cliente não vira equipe
  const role = (email) => one(server, 'SELECT role, pro_id, active FROM staff WHERE email = ?', email);
  assert.deepEqual(role('dono@x.com'), { role: 'owner', pro_id: null, active: 1 });
  assert.deepEqual(role('ze@x.com'), { role: 'professional', pro_id: 'ze', active: 1 });
  assert.equal(role('cli@x.com'), undefined);
  const owner = await enter(server, google, 'dono@x.com', 'staff'), ze = await enter(server, google, 'ze@x.com', 'staff'), cli = await enter(server, google, 'cli@x.com');
  assert.equal((await ze.get('/api/staff/my/history')).data.total, 2);
  assert.deepEqual((await cli.get('/api/bookings')).data.bookings.map((b) => b.id), ['b1']);
  assert.equal((await owner.get(`/api/staff/finance?date=${dayKey(day(-40))}`)).data.pros.find((p) => p.id === 'ze').rate, 35);

  // A trava continua valendo para o que já estava marcado
  assert.equal((await cli.post('/api/holds', { proId: 'ze', serviceId: 'corte', start: next })).status, 409);
  const [free] = await laterSlots(cli, 'ze', 'corte');
  assert.equal((await cli.post('/api/holds', { proId: 'ze', serviceId: 'corte', start: free })).status, 200);
  return { owner, ze, cat };
}

/** Os tokens antigos, em texto puro, viram cifrados e não sobram pedaços no arquivo do banco. */
async function sealed({ server, file }) {
  const u = one(server, "SELECT refresh_token, access_token, calendar_status FROM users WHERE id = 'u2'");
  assert.ok(u.refresh_token.startsWith('enc2:'));
  assert.ok(u.access_token === null || u.access_token.startsWith('enc2:'));
  assert.equal(u.calendar_status, 'linked', 'a agenda conectada na versão anterior continua funcionando');
  await server.halt();
  for (const f of readdirSync(dirname(file)).filter((x) => !x.endsWith('.bak'))) assert.ok(!/refresh-em-texto-puro|acesso-em-texto-puro/.test(readFileSync(join(dirname(file), f), 'latin1')), `token antigo ainda legível em ${f}`);
  await server.start(server.port);
  assert.equal((await server.browser().get('/healthz')).status, 200, 'abrir de novo não repete a migração');
  assert.equal(one(server, 'SELECT COUNT(*) AS n FROM bookings').n, 3);
}

test('banco da v2 → versão atual', () => migrated(v2, async (x) => {
  await common(x);
  assert.equal(readdirSync(x.dir).filter((f) => f.endsWith('.bak')).length, 1, 'cópia de segurança antes de mexer');
  await sealed(x);
}));

test('banco da v3 → versão atual: vínculos, convites, sessões, reservas, CRM e bloqueios', () => migrated(v3, async (x) => {
  const { server, file, next } = x;
  const { ze, cat } = await common(x);
  const staff = (email) => one(server, 'SELECT role, pro_id, active, user_id FROM staff WHERE email = ?', email);
  assert.deepEqual(staff('recepcao@x.com'), { role: 'receptionist', pro_id: null, active: 1, user_id: 'u4' });
  assert.equal(staff('saiu@x.com').active, 0, 'quem tinha perdido o acesso continua sem');
  assert.deepEqual(staff('tati@x.com'), { role: 'professional', pro_id: 'tati', active: 1, user_id: null }, 'convite em aberto vira acesso pelo e-mail');
  for (const e of ['vencido@x.com', 'revogado@x.com']) assert.equal(staff(e), undefined, e);
  assert.equal(cat.settings.headline, 'Título antigo');
  assert.ok(!cat.categories.some((c) => c.name === 'Tatuagem') && !cat.services.some((s) => s.id === 'tat'), 'categoria desligada continua desligada');
  assert.ok(one(server, "SELECT totp_secret AS s FROM users WHERE id = 'u4'").s.startsWith('enc2:'));
  assert.equal(one(server, "SELECT 1 AS x FROM sessions WHERE token_hash = 'x'"), undefined, 'todos entram de novo');
  assert.deepEqual(one(server, "SELECT consent, notes FROM clients WHERE user_id = 'u3'"), { consent: 'granted', notes: 'Gosta de café' });
  assert.equal(one(server, "SELECT COUNT(*) AS n FROM slot_units WHERE ref = 'h1'").n, 0, 'reserva temporária antiga não fica presa');
  const agenda = (await ze.get(`/api/staff/agenda?date=${dayKey(next)}`)).data;
  assert.deepEqual(agenda.blocks.map((b) => [b.id, b.reason]), [['blk', 'Curso']]);
  assert.deepEqual(agenda.bookings.map((b) => b.id), ['b3']);
  assert.equal(readdirSync(x.dir).filter((f) => f.startsWith('antigo.db.antes-da-v3')).length, 1);
  await sealed({ server, file });
}));
