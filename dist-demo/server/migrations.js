// Migrations versionadas. Cada uma roda uma única vez, dentro de transação, e fica registrada
// em schema_migrations. Nunca edite uma migration já publicada: crie a próxima.
import { normalizePhone } from './phone.js';

export const MIGRATIONS = [
  {
    version: 1,
    name: 'v2 baseline (agenda única, sessões únicas)',
    sql: `

  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE IF NOT EXISTS professionals (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL CHECK (category IN ('barber','tattoo')),
    title TEXT NOT NULL DEFAULT '', specialties TEXT NOT NULL DEFAULT '[]',
    rating REAL NOT NULL DEFAULT 5, reviews INTEGER NOT NULL DEFAULT 0, hue INTEGER NOT NULL DEFAULT 30,
    hours TEXT NOT NULL, breaks TEXT NOT NULL DEFAULT '[]', slot_step INTEGER NOT NULL DEFAULT 30,
    email TEXT, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY, category TEXT NOT NULL CHECK (category IN ('barber','tattoo')),
    name TEXT NOT NULL, duration INTEGER NOT NULL, price REAL NOT NULL, description TEXT NOT NULL DEFAULT '',
    badge TEXT, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, picture TEXT,
    role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('client','professional','admin')),
    pro_id TEXT REFERENCES professionals(id) ON DELETE SET NULL,
    phone TEXT, google_sub TEXT UNIQUE, refresh_token TEXT, access_token TEXT, token_expiry INTEGER,
    calendar_linked INTEGER NOT NULL DEFAULT 0, prefs TEXT NOT NULL DEFAULT '{}', demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id TEXT PRIMARY KEY, pro_id TEXT NOT NULL REFERENCES professionals(id), service_id TEXT NOT NULL REFERENCES services(id),
    client_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    client_name TEXT NOT NULL, client_phone TEXT, client_email TEXT, notes TEXT, placement TEXT, size TEXT,
    start INTEGER NOT NULL, end INTEGER NOT NULL, price REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
    gcal_pro_event TEXT, gcal_client_event TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS bookings_pro_start ON bookings (pro_id, start);
  CREATE INDEX IF NOT EXISTS bookings_client ON bookings (client_id, start);

  CREATE TABLE IF NOT EXISTS holds (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pro_id TEXT NOT NULL, service_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );

  -- O coração do anti-overbooking: cada profissional tem, no máximo, UMA linha por bloco de 15 min.
  -- Reservas temporárias (hold) e agendamentos confirmados ocupam os mesmos blocos, então a
  -- chave primária torna impossível gravar dois atendimentos sobrepostos, mesmo com requisições simultâneas.
  CREATE TABLE IF NOT EXISTS slot_units (
    pro_id TEXT NOT NULL, unit INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('hold','booking')),
    ref TEXT NOT NULL, owner TEXT, expires_at INTEGER,
    PRIMARY KEY (pro_id, unit)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS slot_units_ref ON slot_units (ref);

  CREATE TABLE IF NOT EXISTS commission_rules (
    pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    service_id TEXT NOT NULL, -- '*' = padrão do profissional
    percent REAL NOT NULL CHECK (percent >= 0 AND percent <= 100),
    PRIMARY KEY (pro_id, service_id)
  );
`,
  },
  {
    version: 2,
    name: 'v3: estabelecimentos, sessões separadas, papéis, auditoria, CRM',
    sql: V3_SQL(),
    run: v3Backfill,
  },
];

function V3_SQL() {
  return `
  CREATE TABLE establishments (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE CHECK (slug GLOB '[a-z0-9]*' AND length(slug) BETWEEN 3 AND 40),
    name TEXT NOT NULL,
    custom_domain TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
    created_at INTEGER NOT NULL
  );

  -- Catálogo por estabelecimento + recorrência esperada por serviço
  ALTER TABLE professionals ADD COLUMN establishment_id TEXT NOT NULL DEFAULT 'est_default';
  ALTER TABLE services ADD COLUMN establishment_id TEXT NOT NULL DEFAULT 'est_default';
  ALTER TABLE services ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'recurring' CHECK (recurrence IN ('recurring','sporadic'));
  ALTER TABLE services ADD COLUMN expected_days INTEGER CHECK (expected_days IS NULL OR expected_days BETWEEN 1 AND 730);
  CREATE INDEX professionals_est ON professionals (establishment_id);
  CREATE INDEX services_est ON services (establishment_id);

  -- Configurações por estabelecimento
  CREATE TABLE settings_v3 (establishment_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (establishment_id, key));

  -- Usuários: identidade (Google). Autorização fica em memberships/platform_admins.
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN totp_last_step INTEGER;
  ALTER TABLE users ADD COLUMN last_login_at INTEGER;

  -- Sessões v3: token guardado como hash; tipo separa site, equipe e plataforma.
  DROP TABLE sessions;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('site','staff','platform')),
    establishment_id TEXT REFERENCES establishments(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, expires_at INTEGER NOT NULL, idle_ms INTEGER NOT NULL,
    mfa_ok INTEGER NOT NULL DEFAULT 0, ip TEXT, user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions (user_id, kind);

  CREATE TABLE memberships (
    establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner','manager','receptionist','professional')),
    pro_id TEXT REFERENCES professionals(id) ON DELETE SET NULL,
    perms_add TEXT NOT NULL DEFAULT '[]', perms_remove TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
    created_at INTEGER NOT NULL, created_by TEXT,
    PRIMARY KEY (establishment_id, user_id)
  );
  CREATE TABLE platform_admins (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL);

  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('owner','manager','receptionist','professional')),
    pro_id TEXT, perms_add TEXT NOT NULL DEFAULT '[]',
    token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
    created_by TEXT, created_at INTEGER NOT NULL, accepted_at INTEGER, accepted_by TEXT, revoked_at INTEGER
  );

  CREATE TABLE login_tickets (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, establishment_id TEXT NOT NULL,
    next TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    establishment_id TEXT, actor_user_id TEXT, actor_kind TEXT NOT NULL,
    action TEXT NOT NULL, target TEXT, details TEXT NOT NULL DEFAULT '{}', ip TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX audit_est ON audit_log (establishment_id, created_at);

  -- Clientes (CRM)
  CREATE TABLE clients (
    id TEXT PRIMARY KEY,
    establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    name TEXT NOT NULL, phone_e164 TEXT, phone_raw TEXT, email TEXT COLLATE NOCASE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    consent TEXT NOT NULL DEFAULT 'unknown' CHECK (consent IN ('granted','unknown','denied')),
    consent_at INTEGER, do_not_contact INTEGER NOT NULL DEFAULT 0,
    preferences TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'site' CHECK (source IN ('site','telefone','presencial','painel','importacao')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX clients_phone ON clients (establishment_id, phone_e164) WHERE phone_e164 IS NOT NULL;
  CREATE UNIQUE INDEX clients_user ON clients (establishment_id, user_id) WHERE user_id IS NOT NULL;
  CREATE INDEX clients_name ON clients (establishment_id, name);

  -- Agendamentos v3 (status realizados/faltas, origem, cliente do CRM, atribuição comercial)
  CREATE TABLE bookings_v3 (
    id TEXT PRIMARY KEY,
    establishment_id TEXT NOT NULL REFERENCES establishments(id),
    pro_id TEXT NOT NULL REFERENCES professionals(id), service_id TEXT NOT NULL REFERENCES services(id),
    client_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    customer_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
    client_name TEXT NOT NULL, client_phone TEXT, client_email TEXT, notes TEXT, placement TEXT, size TEXT,
    start INTEGER NOT NULL, end INTEGER NOT NULL, price REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','completed','no_show','cancelled')),
    confirmation TEXT NOT NULL DEFAULT 'pending' CHECK (confirmation IN ('pending','confirmed')),
    channel TEXT NOT NULL DEFAULT 'site' CHECK (channel IN ('site','telefone','presencial','painel')),
    created_by TEXT, created_at INTEGER NOT NULL,
    cancelled_at INTEGER, cancelled_by TEXT, completed_at INTEGER,
    rescheduled_from INTEGER, reschedule_count INTEGER NOT NULL DEFAULT 0,
    attribution_interaction TEXT, attribution_kind TEXT,
    gcal_pro_event TEXT, gcal_client_event TEXT
  );
  INSERT INTO bookings_v3 (id, establishment_id, pro_id, service_id, client_id, client_name, client_phone, client_email, notes, placement, size,
      start, end, price, status, created_at, gcal_pro_event, gcal_client_event)
    SELECT id, 'est_default', pro_id, service_id, client_id, client_name, client_phone, client_email, notes, placement, size,
      start, end, price, status, created_at, gcal_pro_event, gcal_client_event FROM bookings;
  DROP TABLE bookings;
  ALTER TABLE bookings_v3 RENAME TO bookings;
  CREATE INDEX bookings_pro_start ON bookings (pro_id, start);
  CREATE INDEX bookings_est_start ON bookings (establishment_id, start);
  CREATE INDEX bookings_customer ON bookings (customer_id, start);
  CREATE INDEX bookings_client ON bookings (client_id, start);

  ALTER TABLE holds ADD COLUMN establishment_id TEXT;
  ALTER TABLE holds ADD COLUMN ref_token TEXT;
  ALTER TABLE holds ADD COLUMN reschedule_of TEXT;

  -- A trava continua sendo a chave primária (pro_id, unit); agora também para bloqueios.
  CREATE TABLE slot_units_v3 (
    pro_id TEXT NOT NULL, unit INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('hold','booking','block')),
    ref TEXT NOT NULL, owner TEXT, expires_at INTEGER,
    PRIMARY KEY (pro_id, unit)
  ) WITHOUT ROWID;
  INSERT INTO slot_units_v3 SELECT pro_id, unit, kind, ref, owner, expires_at FROM slot_units;
  DROP TABLE slot_units;
  ALTER TABLE slot_units_v3 RENAME TO slot_units;
  CREATE INDEX slot_units_ref ON slot_units (ref);

  CREATE TABLE blocks (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    start INTEGER NOT NULL, end INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', created_by TEXT, created_at INTEGER NOT NULL
  );
  CREATE INDEX blocks_pro ON blocks (pro_id, start);

  -- CRM: modelos, interações, links rastreáveis, lista de espera
  CREATE TABLE message_templates (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('recovery','reschedule','slot_freed','confirmation','other')),
    name TEXT NOT NULL, body TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
  );
  CREATE TABLE crm_interactions (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, user_id TEXT,
    reason TEXT NOT NULL, template_id TEXT, message TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','whatsapp_opened','contacted','awaiting','interested','booked','no_interest','do_not_contact')),
    next_contact_at INTEGER, result_note TEXT NOT NULL DEFAULT '', booking_id TEXT, waitlist_offer_id TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, contacted_at INTEGER
  );
  CREATE INDEX crm_int_client ON crm_interactions (client_id, created_at);
  CREATE INDEX crm_int_est ON crm_interactions (establishment_id, created_at);
  CREATE TABLE tracking_links (
    token_hash TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, interaction_id TEXT NOT NULL, client_id TEXT NOT NULL,
    pro_id TEXT, service_id TEXT, slot_start INTEGER,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, booking_id TEXT
  );
  CREATE TABLE waitlist (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    service_id TEXT NOT NULL, pro_id TEXT,
    date_from TEXT NOT NULL, date_to TEXT NOT NULL, weekdays TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
    time_from TEXT NOT NULL DEFAULT '00:00', time_to TEXT NOT NULL DEFAULT '23:59',
    notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','booked','cancelled')),
    source TEXT NOT NULL DEFAULT 'painel', created_by TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE waitlist_offers (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, waitlist_id TEXT NOT NULL REFERENCES waitlist(id) ON DELETE CASCADE,
    pro_id TEXT NOT NULL, service_id TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
    source_booking TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','contacted','booked','dismissed','expired')),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX waitlist_offers_est ON waitlist_offers (establishment_id, status, start);
`;
}

/** Converte dados da v2 (um único estabelecimento) para o modelo v3. */
function v3Backfill(db, ctx) {
  const now = Date.now();
  const hasLegacy = db.prepare('SELECT 1 FROM professionals LIMIT 1').get();
  if (!hasLegacy) {
    db.exec('DROP TABLE settings; ALTER TABLE settings_v3 RENAME TO settings;');
    return;
  }
  const old = db.prepare("SELECT value FROM settings WHERE key = 'app'").get();
  const settings = old ? JSON.parse(old.value) : {};
  db.prepare('INSERT INTO establishments (id, slug, name, created_at) VALUES (?,?,?,?)')
    .run('est_default', ctx.defaultSlug, settings.studioName || 'Meu estabelecimento', now);
  db.prepare("INSERT INTO settings_v3 (establishment_id, key, value) VALUES ('est_default', 'app', ?)").run(JSON.stringify(settings));
  db.exec('DROP TABLE settings; ALTER TABLE settings_v3 RENAME TO settings;');

  // Papéis v2 → vínculos v3
  for (const u of db.prepare("SELECT * FROM users WHERE role IN ('admin','professional')").all()) {
    const role = u.role === 'professional' ? 'professional' : ctx.legacyAdminEmails.includes(u.email.toLowerCase()) || ctx.firstAdmin(u) ? 'owner' : 'manager';
    db.prepare('INSERT OR IGNORE INTO memberships (establishment_id, user_id, role, pro_id, created_at) VALUES (?,?,?,?,?)')
      .run('est_default', u.id, role, u.pro_id, now);
  }

  // Tatuagem é esporádica por padrão; barbearia volta em ~3 semanas
  db.exec("UPDATE services SET recurrence = 'sporadic', expected_days = NULL WHERE category = 'tattoo'");
  db.exec("UPDATE services SET expected_days = 21 WHERE category = 'barber' AND expected_days IS NULL");
  // Atendimentos passados confirmados passam a contar como realizados
  db.prepare("UPDATE bookings SET status = 'completed', completed_at = end WHERE status = 'confirmed' AND end < ?").run(now);
  db.exec("UPDATE holds SET establishment_id = 'est_default'");

  // Clientes a partir dos agendamentos (deduplicando por conta e telefone normalizado)
  const byKey = new Map();
  const insert = db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, user_id, source, created_at, updated_at)
    VALUES (?, 'est_default', ?,?,?,?,?, 'importacao', ?, ?)`);
  const link = db.prepare('UPDATE bookings SET customer_id = ? WHERE id = ?');
  for (const b of db.prepare('SELECT * FROM bookings ORDER BY start').all()) {
    const phone = normalizePhone(b.client_phone);
    const key = b.client_id ? `u:${b.client_id}` : phone ? `p:${phone}` : `n:${b.client_name.toLowerCase()}`;
    let id = byKey.get(key) || (phone && byKey.get(`p:${phone}`));
    if (!id) {
      id = ctx.uid('c_');
      insert.run(id, b.client_name, phone, b.client_phone, b.client_email, b.client_id, b.created_at, now);
      byKey.set(key, id);
      if (phone) byKey.set(`p:${phone}`, id);
    }
    link.run(id, b.id);
  }
}
