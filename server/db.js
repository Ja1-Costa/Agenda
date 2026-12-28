// Banco SQLite embutido no Node (node:sqlite) — sem dependências externas.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { addDays, atMinutes, startOfDay, toMin, unitsOf } from './time.js';

mkdirSync(dirname(config.dbFile), { recursive: true });
export const db = new DatabaseSync(config.dbFile);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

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
`);

export const uid = (prefix = '') => prefix + randomBytes(9).toString('base64url');

/** Transação com lock de escrita imediato: serializa escritores concorrentes. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* ───────────── Leitura com conversão de JSON ───────────── */
const parsePro = (r) => r && ({
  ...r, specialties: JSON.parse(r.specialties), hours: JSON.parse(r.hours), breaks: JSON.parse(r.breaks), active: !!r.active,
});
const parseSvc = (r) => r && ({ ...r, active: !!r.active });

export const getPros = (all = false) => db.prepare(`SELECT * FROM professionals ${all ? '' : 'WHERE active = 1'} ORDER BY sort, name`).all().map(parsePro);
export const getPro = (id) => parsePro(db.prepare('SELECT * FROM professionals WHERE id = ?').get(id));
export const getServices = (all = false) => db.prepare(`SELECT * FROM services ${all ? '' : 'WHERE active = 1'} ORDER BY sort, name`).all().map(parseSvc);
export const getService = (id) => parseSvc(db.prepare('SELECT * FROM services WHERE id = ?').get(id));

export const DEFAULT_SETTINGS = {
  studioName: 'Navalha & Tinta',
  monogram: 'N&T',
  heroTitle: 'Seu horário na régua, do corte à tattoo.',
  heroHighlight: 'na régua',
  heroSubtitle: 'Escolha o profissional, o serviço e o melhor horário. A confirmação cai direto no seu Google Agenda.',
  theme: 'dark',              // dark | light
  accentBarber: '#e0a84f',
  accentTattoo: '#ec4a7b',
  radius: 'soft',             // sharp | soft | round
  font: 'classic',            // classic | modern | bold
  categories: { barber: true, tattoo: true },
  defaultCommission: 40,      // % do profissional quando não há regra específica
  tattooDepositNote: true,
};

export function getSettings() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'app'").get();
  return { ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.value) : {}) };
}
export function saveSettings(s) {
  db.prepare("INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(s));
}

/* ───────────── Dados iniciais ───────────── */
const barberHours = { 0: null, 1: null, 2: ['09:00', '20:00'], 3: ['09:00', '20:00'], 4: ['09:00', '20:00'], 5: ['09:00', '21:00'], 6: ['08:00', '18:00'] };
const tattooHours = { 0: null, 1: null, 2: ['11:00', '20:00'], 3: ['11:00', '20:00'], 4: ['11:00', '20:00'], 5: ['11:00', '20:00'], 6: ['10:00', '17:00'] };

const SEED_PROS = [
  { id: 'rafael', name: 'Rafael Duarte', category: 'barber', title: 'Barbeiro master', specialties: ['Degradê', 'Navalhado', 'Barba terapia'], rating: 4.9, reviews: 312, hue: 38, hours: barberHours, breaks: [['12:30', '13:30']], slot_step: 30, email: 'rafael@demo.local' },
  { id: 'leo', name: 'Léo Nogueira', category: 'barber', title: 'Barbeiro', specialties: ['Social', 'Pigmentação', 'Freestyle'], rating: 4.8, reviews: 187, hue: 22, hours: { ...barberHours, 2: ['10:00', '21:00'], 3: ['10:00', '21:00'] }, breaks: [['14:00', '15:00']], slot_step: 30, email: 'leo@demo.local' },
  { id: 'bia', name: 'Bia Kuroda', category: 'tattoo', title: 'Tatuadora', specialties: ['Fineline', 'Blackwork', 'Botânico'], rating: 5.0, reviews: 241, hue: 338, hours: tattooHours, breaks: [], slot_step: 60, email: 'bia@demo.local' },
  { id: 'caio', name: 'Caio Ventura', category: 'tattoo', title: 'Tatuador', specialties: ['Realismo', 'Old school', 'Cover-up'], rating: 4.9, reviews: 158, hue: 352, hours: { ...tattooHours, 6: null, 1: ['12:00', '20:00'] }, breaks: [], slot_step: 60, email: 'caio@demo.local' },
];

const SEED_SERVICES = [
  { id: 'corte', category: 'barber', name: 'Corte de cabelo', duration: 45, price: 60, description: 'Lavagem, corte na máquina ou tesoura e finalização.' },
  { id: 'barba', category: 'barber', name: 'Barba completa', duration: 30, price: 45, description: 'Toalha quente, navalha e hidratação.' },
  { id: 'combo', category: 'barber', name: 'Corte + Barba', duration: 75, price: 95, description: 'O combo da casa, com desconto.', badge: 'Mais pedido' },
  { id: 'pigmentacao', category: 'barber', name: 'Pigmentação', duration: 30, price: 40, description: 'Correção de falhas em barba ou cabelo.' },
  { id: 'sobrancelha', category: 'barber', name: 'Sobrancelha', duration: 15, price: 20, description: 'Limpeza na navalha ou pinça.' },
  { id: 'consulta', category: 'tattoo', name: 'Consulta & orçamento', duration: 30, price: 0, description: 'Conversa sobre a ideia, local e tamanho. Sem custo.', badge: 'Grátis' },
  { id: 'flash', category: 'tattoo', name: 'Flash tattoo', duration: 90, price: 280, description: 'Escolha um desenho pronto do catálogo do artista.' },
  { id: 'pequena', category: 'tattoo', name: 'Tattoo pequena', duration: 120, price: 450, description: 'Até 10 cm. Desenho autoral ou adaptado.' },
  { id: 'media', category: 'tattoo', name: 'Tattoo média', duration: 180, price: 900, description: 'De 10 a 20 cm. Inclui sessão de ajuste do desenho.' },
  { id: 'sessao', category: 'tattoo', name: 'Sessão fechamento', duration: 300, price: 1600, description: 'Sessão longa para projetos grandes (braço, costas).' },
];

const SEED_USERS = [
  { email: 'gerente@demo.local', name: 'Marina Prado', role: 'admin' },
  { email: 'rafael@demo.local', name: 'Rafael Duarte', role: 'professional', pro_id: 'rafael' },
  { email: 'leo@demo.local', name: 'Léo Nogueira', role: 'professional', pro_id: 'leo' },
  { email: 'bia@demo.local', name: 'Bia Kuroda', role: 'professional', pro_id: 'bia' },
  { email: 'caio@demo.local', name: 'Caio Ventura', role: 'professional', pro_id: 'caio' },
  { email: 'ana@demo.local', name: 'Ana Ribeiro', role: 'client', phone: '(11) 98123-4567' },
  { email: 'bruno@demo.local', name: 'Bruno Almeida', role: 'client', phone: '(11) 97654-3210' },
];

// PRNG determinístico (mulberry32): dados de demonstração estáveis.
const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function seed() {
  const now = Date.now();
  const insPro = db.prepare('INSERT INTO professionals (id, name, category, title, specialties, rating, reviews, hue, hours, breaks, slot_step, email, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  SEED_PROS.forEach((p, i) => insPro.run(p.id, p.name, p.category, p.title, JSON.stringify(p.specialties), p.rating, p.reviews, p.hue, JSON.stringify(p.hours), JSON.stringify(p.breaks), p.slot_step, p.email, i));

  const insSvc = db.prepare('INSERT INTO services (id, category, name, duration, price, description, badge, sort) VALUES (?,?,?,?,?,?,?,?)');
  SEED_SERVICES.forEach((s, i) => insSvc.run(s.id, s.category, s.name, s.duration, s.price, s.description, s.badge || null, i));

  const insUser = db.prepare('INSERT INTO users (id, email, name, role, pro_id, phone, demo, created_at) VALUES (?,?,?,?,?,?,1,?)');
  for (const u of SEED_USERS) insUser.run(uid('u_'), u.email, u.name, u.role, u.pro_id || null, u.phone || null, now);

  const insRule = db.prepare('INSERT INTO commission_rules (pro_id, service_id, percent) VALUES (?,?,?)');
  insRule.run('rafael', '*', 50); insRule.run('leo', '*', 40); insRule.run('bia', '*', 60); insRule.run('caio', '*', 55);
  insRule.run('rafael', 'combo', 55); insRule.run('bia', 'consulta', 0);

  // Histórico e agenda futura fictícios (inclui a semana anterior, para a projeção ter base)
  const rand = rng(20261228);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriel', 'Helena', 'Igor', 'Júlia', 'Lucas', 'Marina', 'Nicolas', 'Paula', 'Renan', 'Sofia', 'Thiago', 'Vitória'];
  const LAST = ['Almeida', 'Barbosa', 'Costa', 'Ferraz', 'Lima', 'Moura', 'Pires', 'Ramos', 'Santos', 'Teixeira'];
  const insB = db.prepare('INSERT INTO bookings (id, pro_id, service_id, client_name, client_phone, start, end, price, created_at) VALUES (?,?,?,?,?,?,?,?,?)');
  const insU = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES (?,?,'booking',?)");
  const today = startOfDay(new Date());

  for (const pro of SEED_PROS) {
    const services = SEED_SERVICES.filter((s) => s.category === pro.category);
    for (let d = -21; d <= 10; d++) {
      const day = addDays(today, d);
      const hours = pro.hours[day.getDay()];
      if (!hours) continue;
      const [open, close] = hours.map(toMin);
      const fill = (pro.category === 'barber' ? 0.5 : 0.38) * (d < 0 ? 1.15 : d > 4 ? 0.6 : 1);
      for (let t = open; t < close;) {
        const svc = pick(services);
        const start = atMinutes(day, t), end = new Date(start.getTime() + svc.duration * 60000);
        const inBreak = pro.breaks.some(([a, b]) => t < toMin(b) && t + svc.duration > toMin(a));
        if (t + svc.duration <= close && !inBreak && rand() < fill) {
          const id = uid('b_');
          insB.run(id, pro.id, svc.id, `${pick(FIRST)} ${pick(LAST)}`, `(11) 9${Math.floor(1000 + rand() * 8999)}-${Math.floor(1000 + rand() * 8999)}`, +start, +end, svc.price, now);
          for (const u of unitsOf(+start, +end)) insU.run(pro.id, u, id);
          t += Math.ceil(svc.duration / pro.slot_step) * pro.slot_step;
        } else {
          t += pro.slot_step * (1 + Math.floor(rand() * 2));
        }
      }
    }
  }
  saveSettings(DEFAULT_SETTINGS);
}

if (!db.prepare('SELECT 1 FROM professionals LIMIT 1').get()) tx(seed);
