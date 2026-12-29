// Um banco criado pela v2 (sem estabelecimentos) migra para a v3 sem perder dados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../server/migrations.js';
import { startServer } from './helpers.js';

test('migration v2 → v3 preserva agenda, cria estabelecimento, vínculos e clientes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-v2-'));
  const file = join(dir, 'v2.db');
  const v2 = new DatabaseSync(file);
  v2.exec(MIGRATIONS[0].sql); // esquema exatamente como a v2 criava (sem schema_migrations)
  const now = Date.now();
  const hours = JSON.stringify({ 0: null, 1: null, 2: ['09:00', '20:00'], 3: ['09:00', '20:00'], 4: ['09:00', '20:00'], 5: ['09:00', '20:00'], 6: ['09:00', '18:00'] });
  v2.prepare("INSERT INTO settings (key, value) VALUES ('app', ?)").run(JSON.stringify({ studioName: 'Barbearia Antiga', accentBarber: '#123456' }));
  v2.prepare("INSERT INTO professionals (id, name, category, hours, email) VALUES ('ze', 'Zé', 'barber', ?, 'ze@x.com')").run(hours);
  v2.prepare("INSERT INTO services (id, category, name, duration, price) VALUES ('corte', 'barber', 'Corte', 30, 50), ('tat', 'tattoo', 'Tattoo', 60, 300)").run();
  v2.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES ('u1', 'dono@x.com', 'Dono', 'admin', ?), ('u2', 'ze@x.com', 'Zé', 'professional', ?), ('u3', 'cli@x.com', 'Cli', 'client', ?)").run(now, now, now);
  v2.prepare("UPDATE users SET pro_id = 'ze' WHERE id = 'u2'").run();
  const ins = v2.prepare('INSERT INTO bookings (id, pro_id, service_id, client_id, client_name, client_phone, start, end, price, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('b1', 'ze', 'corte', 'u3', 'Cli', '(11) 91111-2222', now - 40 * 86400_000, now - 40 * 86400_000 + 1800_000, 50, now);
  ins.run('b2', 'ze', 'corte', null, 'Cli', '11 91111-2222', now - 20 * 86400_000, now - 20 * 86400_000 + 1800_000, 50, now); // mesmo telefone, outra grafia
  ins.run('b3', 'ze', 'corte', null, 'Outro', '(21) 3333-4444', now + 5 * 86400_000, now + 5 * 86400_000 + 1800_000, 50, now);
  v2.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES ('ze', ?, 'booking', 'b3')").run(Math.floor((now + 5 * 86400_000) / 900_000));
  v2.close();

  const server = await startServer({ DB_FILE: file, DEMO_MODE: 'false', ADMIN_EMAILS: 'dono@x.com', DEFAULT_ESTABLISHMENT: 'antiga' });
  try {
    const cat = await server.browser().get('/api/catalog');
    assert.equal(cat.status, 200);
    assert.equal(cat.data.establishment.name, 'Barbearia Antiga');
    assert.equal(cat.data.settings.accentBarber, '#123456');
    const db = new DatabaseSync(file);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM bookings').get().n, 3);
    assert.equal(db.prepare("SELECT status FROM bookings WHERE id = 'b1'").get().status, 'completed');
    assert.equal(db.prepare("SELECT status FROM bookings WHERE id = 'b3'").get().status, 'confirmed');
    assert.equal(db.prepare("SELECT role FROM memberships WHERE user_id = 'u1'").get().role, 'owner');
    assert.equal(db.prepare("SELECT role FROM memberships WHERE user_id = 'u2'").get().role, 'professional');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE user_id = 'u3'").get().n, 0, 'cliente não vira equipe');
    const c1 = db.prepare("SELECT customer_id FROM bookings WHERE id = 'b1'").get().customer_id;
    assert.equal(db.prepare("SELECT customer_id FROM bookings WHERE id = 'b2'").get().customer_id, c1, 'telefones equivalentes viram o mesmo cliente');
    assert.equal(db.prepare("SELECT recurrence FROM services WHERE id = 'tat'").get().recurrence, 'sporadic');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 2);
    db.close();
    // Trava continua valendo para o horário já ocupado
    const avail = await server.browser().get('/api/availability?pro=ze&service=corte');
    assert.equal(avail.status, 200);
  } finally {
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
