// Migrations versionadas. Cada uma roda uma única vez, dentro de transação, e fica registrada
// em schema_migrations. Nunca edite uma migration já publicada: crie a próxima.
import { randomUUID } from 'node:crypto';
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
  {
    version: 3,
    name: 'v4: instância única, categorias, produtos, imagens, equipe por e-mail, comissão congelada, fila do Google',
    sql: V4_SQL(),
    run: v4Backfill,
  },
  {
    version: 4,
    name: '1.2: telefone deixa de identificar cliente; reservas com prazo fixo',
    sql: `
  -- O mesmo número pode estar em mais de um cadastro (família, conta do aplicativo, cadastro da recepção)
  DROP INDEX IF EXISTS clients_phone;
  CREATE INDEX clients_phone ON clients (establishment_id, phone_e164) WHERE phone_e164 IS NOT NULL;
  CREATE INDEX clients_email ON clients (establishment_id, email) WHERE email IS NOT NULL;
  -- Prazo que não muda e situação do atendimento original (remarcação), para conferir na confirmação
  ALTER TABLE holds ADD COLUMN deadline INTEGER;
  ALTER TABLE holds ADD COLUMN old_start INTEGER;
  ALTER TABLE holds ADD COLUMN old_pro TEXT;
  -- Pares que alguém autorizado conferiu: mesmo telefone ou e-mail, pessoas diferentes
  CREATE TABLE client_distinct (
    a TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, b TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    created_by TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (a, b)
  ) WITHOUT ROWID;`,
  },
  {
    version: 5,
    name: '1.0: alertas da agenda e controle dos contatos comerciais',
    sql: `
  ALTER TABLE sync_jobs ADD COLUMN last_at INTEGER;
  -- Períodos ocupados vistos no Google na última consulta que funcionou. Se ele parar de responder, continuam bloqueando.
  CREATE TABLE external_busy (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, start INTEGER NOT NULL, end INTEGER NOT NULL, seen_at INTEGER NOT NULL);
  CREATE INDEX external_busy_user ON external_busy (user_id, start);
  -- Compromisso externo encontrado em cima de um atendimento confirmado. Guarda só o período, nunca o título.
  CREATE TABLE agenda_conflicts (
    booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE, booking_start INTEGER NOT NULL, pro_id TEXT NOT NULL,
    start INTEGER NOT NULL, end INTEGER NOT NULL, periods TEXT NOT NULL, detected_at INTEGER NOT NULL
  );
  -- Ciência da gestão. "signature" descreve a situação vista: se ela mudar, o alerta volta.
  CREATE TABLE alert_acks (
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('sync','conflict')),
    variant TEXT NOT NULL, signature TEXT NOT NULL, user_id TEXT, at INTEGER NOT NULL, PRIMARY KEY (booking_id, kind, variant)
  );
  -- Números que recusaram contato. Ficam mesmo que o cadastro mude de telefone, seja juntado ou refeito.
  CREATE TABLE contact_refusals (phone_e164 TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  INSERT INTO contact_refusals SELECT phone_e164, MAX(updated_at) FROM clients WHERE phone_e164 IS NOT NULL AND (do_not_contact = 1 OR consent = 'denied') GROUP BY phone_e164;
  CREATE TABLE crm_interactions_v5 (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL REFERENCES establishments(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, user_id TEXT,
    reason TEXT NOT NULL, template_id TEXT, message TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending','whatsapp_opened','not_sent','contacted','awaiting','interested','booked','no_interest','do_not_contact')),
    next_contact_at INTEGER, result_note TEXT NOT NULL DEFAULT '', booking_id TEXT, waitlist_offer_id TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, opened_at INTEGER, contacted_at INTEGER,
    phone_e164 TEXT -- o número na hora do contato: a carência acompanha quem recebeu a mensagem
  );
  INSERT INTO crm_interactions_v5 (id, establishment_id, client_id, user_id, reason, template_id, message, status, next_contact_at, result_note, booking_id, waitlist_offer_id, created_at, updated_at, opened_at, contacted_at, phone_e164)
    SELECT id, establishment_id, client_id, user_id, reason, template_id, message, status, next_contact_at, result_note, booking_id, waitlist_offer_id, created_at, updated_at,
      CASE WHEN status = 'pending' THEN NULL ELSE updated_at END, CASE WHEN status IN ('pending','whatsapp_opened') THEN contacted_at ELSE COALESCE(contacted_at, created_at) END,
      (SELECT c.phone_e164 FROM clients c WHERE c.id = client_id) FROM crm_interactions;
  DROP TABLE crm_interactions;
  ALTER TABLE crm_interactions_v5 RENAME TO crm_interactions;
  CREATE INDEX crm_int_client ON crm_interactions (client_id, created_at);
  CREATE INDEX crm_int_est ON crm_interactions (establishment_id, created_at);
  CREATE INDEX crm_int_phone ON crm_interactions (phone_e164) WHERE phone_e164 IS NOT NULL;`,
  },
  {
    version: 6,
    name: '1.0: identidade da instância e conferência depois de restaurar',
    sql: `
  -- Último contato comercial de cada número, trazido do banco substituído em uma restauração: a carência não volta no tempo
  CREATE TABLE contact_carry (phone_e164 TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  -- De qual atendimento é o evento visto no Google: um atendimento não entra em conflito com ele mesmo
  ALTER TABLE external_busy ADD COLUMN booking_id TEXT;
  -- Sessões encerradas por uma restauração (só o hash), para explicar a quem voltar por que precisa entrar de novo
  CREATE TABLE restored_sessions (token_hash TEXT PRIMARY KEY) WITHOUT ROWID;
  -- Conferência com o Google Agenda depois de restaurar: uma linha por agenda, até a consulta dar certo
  CREATE TABLE reconcile_state (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done')), attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0, last_at INTEGER, acked_at INTEGER
  );
  -- Divergências encontradas. Nada é corrigido sozinho: cada uma espera a decisão de alguém.
  CREATE TABLE restore_items (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('changed','missing','unmatched')), booking_id TEXT REFERENCES bookings(id) ON DELETE CASCADE,
    event_id TEXT, start INTEGER, end INTEGER, summary TEXT, found_at INTEGER NOT NULL, acked_at INTEGER, acked_by TEXT
  );`,
    run: (db) => { db.prepare("INSERT OR IGNORE INTO instance (key, value) VALUES ('id', ?)").run(randomUUID()); },
  },
  {
    version: 7,
    name: '1.2: entrada com senha',
    sql: `
  -- Senhas (só o hash). A mesma pessoa pode ter uma na equipe e outra como cliente, em contas separadas
  CREATE TABLE credentials (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, area TEXT NOT NULL CHECK (area IN ('site','staff')),
    login TEXT NOT NULL COLLATE NOCASE, hash TEXT NOT NULL, changed_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, area), UNIQUE (area, login)
  );
  -- Links de primeiro acesso da equipe: guarda só o hash, vale uma vez
  CREATE TABLE first_access (code_hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
`,
  },
  {
    version: 8,
    name: '1.2: backup em planilha',
    sql: `
  -- Cópias programadas dos dados, à espera do download. Em partes, porque o Cloudflare limita cada linha a 2 MB
  CREATE TABLE exports (id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, created_at INTEGER NOT NULL, bytes INTEGER NOT NULL, downloaded_at INTEGER);
  CREATE TABLE export_parts (export_id TEXT NOT NULL REFERENCES exports(id) ON DELETE CASCADE, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (export_id, n));
`,
  },
  {
    version: 9,
    name: '1.2: proteção da agenda, motivo do cancelamento e nova senha do cliente',
    sql: `
  ALTER TABLE bookings ADD COLUMN cancel_reason TEXT;
  ALTER TABLE clients ADD COLUMN booking_blocked INTEGER NOT NULL DEFAULT 0;
  -- Visitante: marca só com nome e um contato, sem senha. O acesso fica no aparelho
  ALTER TABLE users ADD COLUMN guest INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN contact_email TEXT;
  -- Agendamentos por conexão no último dia. Guarda um código, nunca o endereço de rede
  CREATE TABLE booking_origins (origin TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE INDEX booking_origins_at ON booking_origins (origin, at);
  CREATE TABLE site_resets (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
`,
  },
  {
    version: 10,
    name: '1.2: pedido junto com o horário',
    sql: `
  ALTER TABLE products ADD COLUMN with_booking INTEGER NOT NULL DEFAULT 1;
  -- Nome e preço ficam como foram combinados, mesmo que o produto mude depois
  CREATE TABLE booking_items (
    booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE, product_id TEXT NOT NULL,
    name TEXT NOT NULL, price REAL NOT NULL, qty INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 10), PRIMARY KEY (booking_id, product_id)
  );
`,
  },
  {
    version: 11,
    name: '1.2: visitas da mesma pessoa em um cadastro só',
    sql: `
  -- Cadastro a que este acesso pertence, na visão da equipe. Não dá a quem digitou o contato nenhum poder sobre o cadastro
  ALTER TABLE users ADD COLUMN linked_client TEXT;
  CREATE INDEX users_linked ON users (linked_client) WHERE linked_client IS NOT NULL;
`,
  },
];

function V4_SQL() {
  return `
  -- Marca o banco como 'demo' ou 'real' (dados fictícios nunca se misturam aos reais)
  CREATE TABLE IF NOT EXISTS instance (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  -- Categorias livres (serviços e produtos)
  CREATE TABLE categories (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('service','product')),
    name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
    asks_details INTEGER NOT NULL DEFAULT 0 -- sem uso: mantida para bancos de versões anteriores
  );

  -- Imagens dentro do banco: um único arquivo para copiar no backup
  CREATE TABLE media (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, mime TEXT NOT NULL,
    bytes BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, created_by TEXT, created_at INTEGER NOT NULL
  );

  CREATE TABLE services_v4 (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    duration INTEGER NOT NULL CHECK (duration BETWEEN 15 AND 600 AND duration % 15 = 0),
    price REAL NOT NULL CHECK (typeof(price) IN ('real','integer') AND price >= 0),
    expected_days INTEGER CHECK (expected_days IS NULL OR expected_days BETWEEN 1 AND 730), -- NULL = sem retorno periódico
    active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO categories (id, establishment_id, kind, name, sort, asks_details)
    SELECT DISTINCT category || ':' || establishment_id, establishment_id, 'service', CASE category WHEN 'tattoo' THEN 'Tatuagem' ELSE 'Barbearia' END,
      CASE category WHEN 'tattoo' THEN 1 ELSE 0 END, category = 'tattoo' FROM services;
  INSERT INTO services_v4 (id, establishment_id, category_id, name, description, duration, price, expected_days, active, sort)
    SELECT id, establishment_id, category || ':' || establishment_id, name, description, MIN(600, MAX(15, (duration / 15) * 15)), MAX(0, price),
      CASE recurrence WHEN 'sporadic' THEN NULL ELSE COALESCE(expected_days, 30) END, active, sort FROM services;

  CREATE TABLE professional_services (
    pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
    PRIMARY KEY (pro_id, service_id)
  ) WITHOUT ROWID;
  INSERT INTO professional_services (pro_id, service_id)
    SELECT p.id, s.id FROM professionals p JOIN services s ON s.category = p.category AND s.establishment_id = p.establishment_id;

  CREATE TABLE professionals_v4 (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, name TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', photo TEXT REFERENCES media(id) ON DELETE SET NULL,
    hours TEXT NOT NULL, breaks TEXT NOT NULL DEFAULT '[]', slot_step INTEGER NOT NULL DEFAULT 30,
    active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO professionals_v4 (id, establishment_id, name, title, hours, breaks, slot_step, active, sort)
    SELECT id, establishment_id, name, title, hours, breaks, slot_step, active, sort FROM professionals;

  DROP TABLE services; ALTER TABLE services_v4 RENAME TO services;
  DROP TABLE professionals; ALTER TABLE professionals_v4 RENAME TO professionals;
  CREATE INDEX services_est ON services (establishment_id);
  CREATE INDEX professionals_est ON professionals (establishment_id);

  CREATE TABLE time_off (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, pro_id TEXT NOT NULL REFERENCES professionals(id) ON DELETE CASCADE,
    date_from TEXT NOT NULL, date_to TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_by TEXT, created_at INTEGER NOT NULL,
    CHECK (date_to >= date_from)
  );
  CREATE INDEX time_off_pro ON time_off (pro_id, date_from);

  CREATE TABLE products (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL, category_id TEXT REFERENCES categories(id),
    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', photo TEXT REFERENCES media(id) ON DELETE SET NULL,
    price REAL NOT NULL CHECK (typeof(price) IN ('real','integer') AND price >= 0),
    active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );

  -- Quem acessa a área da equipe. O vínculo é pelo e-mail Google verificado; no primeiro login prende a conta.
  CREATE TABLE staff (
    id TEXT PRIMARY KEY, establishment_id TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE, role TEXT NOT NULL CHECK (role IN ('owner','manager','receptionist','professional')),
    pro_id TEXT REFERENCES professionals(id) ON DELETE SET NULL, user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    perms_add TEXT NOT NULL DEFAULT '[]', perms_remove TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, created_by TEXT,
    UNIQUE (establishment_id, email)
  );
  CREATE UNIQUE INDEX staff_pro ON staff (pro_id) WHERE pro_id IS NOT NULL;

  -- Preço combinado na reserva e comissão congelada quando o atendimento é realizado
  ALTER TABLE holds ADD COLUMN price REAL;
  ALTER TABLE bookings ADD COLUMN hold_id TEXT;
  ALTER TABLE bookings ADD COLUMN service_name TEXT;
  ALTER TABLE bookings ADD COLUMN commission_pct REAL;
  ALTER TABLE bookings ADD COLUMN commission_value REAL;
  CREATE UNIQUE INDEX bookings_hold ON bookings (hold_id) WHERE hold_id IS NOT NULL;
  UPDATE bookings SET service_name = (SELECT name FROM services s WHERE s.id = bookings.service_id);

  -- Reagendamentos também são idempotentes: o hold já consumido fica registrado
  CREATE TABLE used_holds (hold_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, booking_id TEXT NOT NULL, used_at INTEGER NOT NULL);

  -- Google: login separado da agenda; tokens cifrados
  ALTER TABLE users ADD COLUMN calendar_status TEXT NOT NULL DEFAULT 'none' CHECK (calendar_status IN ('none','linked','error'));
  ALTER TABLE users ADD COLUMN calendar_error TEXT;
  CREATE TABLE oauth_states (
    state_hash TEXT PRIMARY KEY, nonce_hash TEXT NOT NULL, purpose TEXT NOT NULL, verifier TEXT NOT NULL,
    user_id TEXT, next TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  -- Fila de sincronização com o Google Agenda (com novas tentativas)
  CREATE TABLE sync_jobs (
    id TEXT PRIMARY KEY, booking_id TEXT NOT NULL, target TEXT NOT NULL CHECK (target IN ('pro','client')),
    action TEXT NOT NULL CHECK (action IN ('upsert','delete')), user_id TEXT NOT NULL, event_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT, created_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','failed'))
  );
  CREATE INDEX sync_jobs_next ON sync_jobs (status, next_at);

  DROP TABLE login_tickets;
  DROP TABLE platform_admins;
`;
}

/** Vínculos por usuário → acesso por e-mail; comissões congeladas; tokens cifrados; aparência simplificada. */
function v4Backfill(db, ctx) {
  const now = Date.now();
  for (const m of db.prepare('SELECT m.*, u.email FROM memberships m JOIN users u ON u.id = m.user_id').all()) {
    db.prepare(`INSERT OR IGNORE INTO staff (id, establishment_id, email, role, pro_id, user_id, perms_add, perms_remove, active, created_at, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(ctx.uid('st_'), m.establishment_id, m.email.toLowerCase(), m.role, m.pro_id, m.user_id, m.perms_add, m.perms_remove, m.status === 'active' ? 1 : 0, m.created_at, m.created_by);
  }
  // Convites pendentes viram acesso direto pelo e-mail convidado
  for (const i of db.prepare('SELECT * FROM invites WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?').all(now)) {
    db.prepare('INSERT OR IGNORE INTO staff (id, establishment_id, email, role, pro_id, created_at, created_by) VALUES (?,?,?,?,?,?,?)')
      .run(ctx.uid('st_'), i.establishment_id, i.email.toLowerCase(), i.role, i.pro_id, now, i.created_by);
  }
  db.exec('DROP TABLE memberships; DROP TABLE invites;');

  // Aparência: sobra só o que o estabelecimento pode mudar
  for (const row of db.prepare("SELECT * FROM settings WHERE key = 'app'").all()) {
    const s = JSON.parse(row.value);
    const next = {
      name: s.studioName || 'Meu estabelecimento', headline: s.heroTitle, about: s.heroSubtitle, brandColor: s.accentBarber,
      defaultCommission: s.defaultCommission, cancelNoticeHours: s.cancelNoticeHours, crm: s.crm,
    };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    db.prepare("UPDATE settings SET value = ? WHERE establishment_id = ? AND key = 'app'").run(JSON.stringify(next), row.establishment_id);
    for (const [cat, on] of Object.entries(s.categories || {})) if (!on) db.prepare('UPDATE categories SET active = 0 WHERE id = ?').run(`${cat}:${row.establishment_id}`);
  }

  // Atendimentos já realizados: congela a comissão com a regra vigente agora (a melhor informação disponível)
  const dflt = new Map(db.prepare("SELECT establishment_id, value FROM settings WHERE key = 'app'").all().map((r) => [r.establishment_id, JSON.parse(r.value).defaultCommission ?? 40]));
  const rules = new Map(db.prepare('SELECT * FROM commission_rules').all().map((r) => [`${r.pro_id}:${r.service_id}`, r.percent]));
  for (const b of db.prepare("SELECT id, establishment_id, pro_id, service_id, price FROM bookings WHERE status = 'completed'").all()) {
    const pct = rules.get(`${b.pro_id}:${b.service_id}`) ?? rules.get(`${b.pro_id}:*`) ?? dflt.get(b.establishment_id) ?? 40;
    db.prepare('UPDATE bookings SET commission_pct = ?, commission_value = ? WHERE id = ?').run(pct, Math.round(b.price * pct) / 100, b.id);
  }

  // Tokens em texto puro → cifrados. O acesso à agenda continua valendo.
  for (const u of db.prepare('SELECT id, refresh_token, totp_secret FROM users WHERE refresh_token IS NOT NULL OR totp_secret IS NOT NULL').all()) {
    db.prepare('UPDATE users SET refresh_token = ?, access_token = NULL, token_expiry = NULL, totp_secret = ?, calendar_status = ? WHERE id = ?')
      .run(ctx.seal(u.refresh_token), ctx.seal(u.totp_secret), u.refresh_token ? 'linked' : 'none', u.id);
  }
  db.exec('UPDATE users SET access_token = NULL, token_expiry = NULL');
  db.exec('DELETE FROM sessions');
  // Reservas temporárias da versão anterior não têm preço combinado
  db.exec("DELETE FROM slot_units WHERE kind = 'hold'; DELETE FROM holds;");
}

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
