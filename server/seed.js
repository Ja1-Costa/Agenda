// Dados de DEMONSTRAÇÃO. Só roda com DEMO_MODE (bloqueado em produção pelo config.js).
// Gera históricos de clientes com intervalos regulares para o CRM ter o que mostrar.
import { randomBytes } from 'node:crypto';
import { BARBER_HOURS, DEFAULT_TEMPLATES, TATTOO_HOURS } from './defaults.js';
import { normalizePhone } from './phone.js';

const UNIT_MS = 15 * 60000;
const uid = (p) => p + randomBytes(9).toString('base64url');
const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const at = (day, min) => { const x = startOfDay(day); x.setMinutes(min); return x; };

const rng = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export function seedDemo(db) {
  const now = Date.now();
  const rand = rng(20261229);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const today = startOfDay(new Date());

  /* ── Usuários (contas Google fictícias) ── */
  const users = {};
  const addUser = (key, email, name, phone = null) => {
    users[key] = uid('u_');
    db.prepare('INSERT INTO users (id, email, name, role, phone, demo, created_at) VALUES (?,?,?,?,?,1,?)').run(users[key], email, name, 'client', phone, now);
  };
  addUser('platform', 'plataforma@demo.local', 'Equipe da Plataforma');
  addUser('owner', 'dono@demo.local', 'Marina Prado');
  addUser('manager', 'gerente@demo.local', 'Paulo Mendes');
  addUser('reception', 'recepcao@demo.local', 'Júlia Reis');
  for (const p of ['rafael', 'leo', 'bia', 'caio']) addUser(p, `${p}@demo.local`, { rafael: 'Rafael Duarte', leo: 'Léo Nogueira', bia: 'Bia Kuroda', caio: 'Caio Ventura' }[p]);
  addUser('ana', 'ana@demo.local', 'Ana Ribeiro', '(11) 98123-4567');
  addUser('bruno', 'bruno@demo.local', 'Bruno Almeida', '(11) 97654-3210');
  addUser('sulOwner', 'sul@demo.local', 'Otávio Lins');
  addUser('davi', 'davi@demo.local', 'Davi Moreira');
  db.prepare('INSERT INTO platform_admins (user_id, created_at) VALUES (?,?)').run(users.platform, now);

  /* ── Estabelecimentos ── */
  const est = 'est_demo';
  const est2 = 'est_sul';
  db.prepare('INSERT INTO establishments (id, slug, name, created_at) VALUES (?,?,?,?)').run(est, 'navalha-tinta', 'Navalha & Tinta', now);
  db.prepare('INSERT INTO establishments (id, slug, name, created_at) VALUES (?,?,?,?)').run(est2, 'barbearia-sul', 'Barbearia Sul', now);
  const setting = (e, value) => db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'app', ?)").run(e, JSON.stringify(value));
  setting(est, { studioName: 'Navalha & Tinta', monogram: 'N&T' });
  setting(est2, { studioName: 'Barbearia Sul', monogram: 'BS', accentBarber: '#5aa9e6', categories: { barber: true, tattoo: false }, heroTitle: 'Corte bom, sem fila.', heroHighlight: 'sem fila' });

  const tpl = db.prepare('INSERT INTO message_templates (id, establishment_id, reason, name, body, sort, updated_at) VALUES (?,?,?,?,?,?,?)');
  for (const e of [est, est2]) DEFAULT_TEMPLATES.forEach((t, i) => tpl.run(uid('t_'), e, t.reason, t.name, t.body, i, now));

  /* ── Catálogo ── */
  const PROS = [
    { id: 'rafael', est, name: 'Rafael Duarte', category: 'barber', title: 'Barbeiro master', specialties: ['Degradê', 'Navalhado', 'Barba terapia'], rating: 4.9, reviews: 312, hue: 38, hours: BARBER_HOURS, breaks: [['12:30', '13:30']], step: 30 },
    { id: 'leo', est, name: 'Léo Nogueira', category: 'barber', title: 'Barbeiro', specialties: ['Social', 'Pigmentação', 'Freestyle'], rating: 4.8, reviews: 187, hue: 22, hours: { ...BARBER_HOURS, 2: ['10:00', '21:00'], 3: ['10:00', '21:00'] }, breaks: [['14:00', '15:00']], step: 30 },
    { id: 'bia', est, name: 'Bia Kuroda', category: 'tattoo', title: 'Tatuadora', specialties: ['Fineline', 'Blackwork', 'Botânico'], rating: 5.0, reviews: 241, hue: 338, hours: TATTOO_HOURS, breaks: [], step: 60 },
    { id: 'caio', est, name: 'Caio Ventura', category: 'tattoo', title: 'Tatuador', specialties: ['Realismo', 'Old school', 'Cover-up'], rating: 4.9, reviews: 158, hue: 352, hours: { ...TATTOO_HOURS, 6: null, 1: ['12:00', '20:00'] }, breaks: [], step: 60 },
    { id: 'davi', est: est2, name: 'Davi Moreira', category: 'barber', title: 'Barbeiro', specialties: ['Clássico'], rating: 4.7, reviews: 64, hue: 205, hours: BARBER_HOURS, breaks: [], step: 30 },
  ];
  const insPro = db.prepare('INSERT INTO professionals (id, establishment_id, name, category, title, specialties, rating, reviews, hue, hours, breaks, slot_step, email, sort) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  PROS.forEach((p, i) => insPro.run(p.id, p.est, p.name, p.category, p.title, JSON.stringify(p.specialties), p.rating, p.reviews, p.hue, JSON.stringify(p.hours), JSON.stringify(p.breaks), p.step, `${p.id}@demo.local`, i));

  const SVCS = [
    { id: 'corte', est, category: 'barber', name: 'Corte de cabelo', duration: 45, price: 60, description: 'Lavagem, corte na máquina ou tesoura e finalização.', days: 21 },
    { id: 'barba', est, category: 'barber', name: 'Barba completa', duration: 30, price: 45, description: 'Toalha quente, navalha e hidratação.', days: 14 },
    { id: 'combo', est, category: 'barber', name: 'Corte + Barba', duration: 75, price: 95, description: 'O combo da casa, com desconto.', badge: 'Mais pedido', days: 21 },
    { id: 'pigmentacao', est, category: 'barber', name: 'Pigmentação', duration: 30, price: 40, description: 'Correção de falhas em barba ou cabelo.', days: 30 },
    { id: 'sobrancelha', est, category: 'barber', name: 'Sobrancelha', duration: 15, price: 20, description: 'Limpeza na navalha ou pinça.', days: 21 },
    { id: 'consulta', est, category: 'tattoo', name: 'Consulta & orçamento', duration: 30, price: 0, description: 'Conversa sobre a ideia, local e tamanho. Sem custo.', badge: 'Grátis', sporadic: true },
    { id: 'flash', est, category: 'tattoo', name: 'Flash tattoo', duration: 90, price: 280, description: 'Escolha um desenho pronto do catálogo do artista.', sporadic: true },
    { id: 'pequena', est, category: 'tattoo', name: 'Tattoo pequena', duration: 120, price: 450, description: 'Até 10 cm. Desenho autoral ou adaptado.', sporadic: true },
    { id: 'media', est, category: 'tattoo', name: 'Tattoo média', duration: 180, price: 900, description: 'De 10 a 20 cm. Inclui sessão de ajuste do desenho.', sporadic: true },
    { id: 'sessao', est, category: 'tattoo', name: 'Sessão fechamento', duration: 300, price: 1600, description: 'Sessão longa para projetos grandes (braço, costas).', sporadic: true },
    { id: 'sul_corte', est: est2, category: 'barber', name: 'Corte', duration: 30, price: 45, description: 'Corte clássico.', days: 21 },
    { id: 'sul_barba', est: est2, category: 'barber', name: 'Barba', duration: 30, price: 35, description: 'Barba com navalha.', days: 14 },
  ];
  const insSvc = db.prepare('INSERT INTO services (id, establishment_id, category, name, duration, price, description, badge, sort, recurrence, expected_days) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  SVCS.forEach((s, i) => insSvc.run(s.id, s.est, s.category, s.name, s.duration, s.price, s.description, s.badge || null, i, s.sporadic ? 'sporadic' : 'recurring', s.sporadic ? null : s.days));

  /* ── Equipe ── */
  const mem = db.prepare('INSERT INTO memberships (establishment_id, user_id, role, pro_id, created_at) VALUES (?,?,?,?,?)');
  mem.run(est, users.owner, 'owner', null, now);
  mem.run(est, users.manager, 'manager', null, now);
  mem.run(est, users.reception, 'receptionist', null, now);
  for (const p of ['rafael', 'leo', 'bia', 'caio']) mem.run(est, users[p], 'professional', p, now);
  mem.run(est2, users.sulOwner, 'owner', null, now);
  mem.run(est2, users.davi, 'professional', 'davi', now);
  for (const u of Object.values(users)) db.prepare("UPDATE users SET role = 'client' WHERE id = ?").run(u);

  const rule = db.prepare('INSERT INTO commission_rules (pro_id, service_id, percent) VALUES (?,?,?)');
  rule.run('rafael', '*', 50); rule.run('leo', '*', 40); rule.run('bia', '*', 60); rule.run('caio', '*', 55);
  rule.run('rafael', 'combo', 55); rule.run('bia', 'consulta', 0); rule.run('davi', '*', 45);

  /* ── Agenda: ocupação em memória para respeitar a trava ── */
  const taken = new Set();
  const proOf = Object.fromEntries(PROS.map((p) => [p.id, p]));
  const svcOf = Object.fromEntries(SVCS.map((s) => [s.id, s]));
  const free = (pro, start, end) => {
    for (let u = Math.floor(start / UNIT_MS); u * UNIT_MS < end; u++) if (taken.has(`${pro}:${u}`)) return false;
    return true;
  };
  function place(proId, svcId, day, dir = -1) {
    const pro = proOf[proId], svc = svcOf[svcId];
    for (let tries = 0; tries < 6; tries++) {
      const d = addDays(day, tries * dir);
      const h = pro.hours[d.getDay()];
      if (!h) continue;
      const [o, c] = h.map(toMin);
      const slots = [];
      for (let t = o; t + svc.duration <= c; t += pro.step) {
        if (pro.breaks.some(([a, b]) => t < toMin(b) && t + svc.duration > toMin(a))) continue;
        slots.push(t);
      }
      const first = int(0, slots.length - 1);
      for (let k = 0; k < slots.length; k++) {
        const start = +at(d, slots[(first + k) % slots.length]);
        const end = start + svc.duration * 60000;
        if (start < now && end > now) continue;
        if (free(proId, start, end)) return { start, end };
      }
    }
    return null;
  }

  const insClient = db.prepare(`INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, email, user_id, consent, consent_at, do_not_contact, preferences, notes, source, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insB = db.prepare(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, client_id, customer_id, client_name, client_phone, client_email, start, end, price,
    status, confirmation, channel, created_at, cancelled_at, completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insU = db.prepare("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES (?,?,'booking',?)");

  function book(e, client, proId, svcId, slot, { status, channel = 'site' }) {
    const id = uid('b_');
    const svc = svcOf[svcId];
    insB.run(id, e, proId, svcId, client.userId || null, client.id, client.name, client.phoneRaw, client.email || null, slot.start, slot.end, svc.price,
      status, status === 'confirmed' && rand() < 0.4 ? 'confirmed' : 'pending', channel, slot.start - int(1, 10) * 86400_000,
      status === 'cancelled' ? slot.start - 86400_000 : null, status === 'completed' ? slot.end : null);
    if (status !== 'cancelled') {
      for (let u = Math.floor(slot.start / UNIT_MS); u * UNIT_MS < slot.end; u++) { taken.add(`${proId}:${u}`); insU.run(proId, u, id); }
    }
    return id;
  }

  const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriel', 'Helena', 'Igor', 'Júlia', 'Lucas', 'Marina', 'Nicolas', 'Paula', 'Renan', 'Sofia',
    'Thiago', 'Vitória', 'André', 'Beatriz', 'Caio', 'Daniel', 'Elisa', 'Fábio', 'Guilherme', 'Heitor', 'Isabela', 'João', 'Kauã', 'Larissa', 'Matheus', 'Natália',
    'Otávio', 'Pedro', 'Rafaela', 'Samuel', 'Tiago', 'Vinícius', 'Yasmin', 'Rodrigo', 'Murilo', 'Arthur', 'Enzo', 'Lívia', 'Bernardo', 'Davi', 'Miguel', 'Luan'];
  const LAST = ['Almeida', 'Barbosa', 'Costa', 'Ferraz', 'Lima', 'Moura', 'Pires', 'Ramos', 'Santos', 'Teixeira', 'Carvalho', 'Duarte', 'Freitas', 'Gomes', 'Martins',
    'Nunes', 'Oliveira', 'Prado', 'Queiroz', 'Rocha', 'Silveira', 'Vieira', 'Xavier', 'Cardoso'];
  const usedNames = new Set(['Ana Ribeiro', 'Bruno Almeida']);
  const usedPhones = new Set([normalizePhone('(11) 98123-4567'), normalizePhone('(11) 97654-3210')]);
  function newClient(e, opts = {}) {
    let name = opts.name;
    if (!name) while (!name || usedNames.has(name)) name = `${pick(FIRST)} ${pick(LAST)}`;
    usedNames.add(name);
    let phoneRaw = opts.phone;
    if (!phoneRaw) while (!phoneRaw || usedPhones.has(normalizePhone(phoneRaw))) phoneRaw = `(${pick([11, 11, 11, 21, 31])}) 9${int(6000, 9999)}-${int(1000, 9999)}`;
    usedPhones.add(normalizePhone(phoneRaw));
    const r = rand();
    const consent = opts.consent || (r < 0.72 ? 'granted' : r < 0.94 ? 'unknown' : 'denied');
    const c = {
      id: uid('c_'), name, phoneRaw, phone: normalizePhone(phoneRaw), email: opts.email || (rand() < 0.5 ? `${name.split(' ')[0].toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')}.${int(10, 99)}@exemplo.com` : null),
      userId: opts.userId || null,
    };
    insClient.run(c.id, e, c.name, c.phone, c.phoneRaw, c.email, c.userId, consent, consent === 'unknown' ? null : now - int(10, 200) * 86400_000,
      rand() < 0.03 ? 1 : 0, opts.preferences || '', opts.notes || '', opts.source || pick(['site', 'site', 'telefone', 'presencial']), now - 220 * 86400_000, now);
    return c;
  }

  const visitStatus = () => { const r = rand(); return r < 0.04 ? 'no_show' : r < 0.08 ? 'cancelled' : 'completed'; };
  const PATTERNS = ['regular', 'regular', 'regular', 'regular', 'regular', 'regular', 'lapsed', 'lapsed', 'late', 'late', 'new', 'recovered'];
  const recoveredClients = [];
  const regularPool = [];
  const lateClients = [];

  function barberHistory(e, c, pattern, interval, pros, habitual) {
    const offsets = [];
    const back = (from, count) => { let d = from; for (let i = 0; i < count && d > -210; i++) { d -= interval + int(-2, 2); offsets.push(d); } };
    if (pattern === 'regular') { const last = -int(0, interval - 1); offsets.push(last); back(last, 12); }
    if (pattern === 'lapsed') { const last = -Math.round(interval * (2.6 + rand() * 2.4)); offsets.push(last); back(last, int(3, 6)); }
    if (pattern === 'late') { const last = -(interval + Math.ceil(interval * 0.25) + int(3, 14)); offsets.push(last); back(last, int(3, 6)); }
    if (pattern === 'new') offsets.push(-int(2, 24));
    if (pattern === 'recovered') {
      const recent = -int(2, 18); offsets.push(recent);
      const prev = recent - Math.round(interval * (3.2 + rand())); offsets.push(prev); back(prev, int(3, 5));
    }
    let last = null;
    for (const off of offsets.sort((a, b) => a - b)) {
      if (off > 0) continue;
      const svc = rand() < 0.8 ? habitual : pick(['corte', 'barba', 'combo', 'sobrancelha', 'pigmentacao']);
      const proId = rand() < 0.85 ? pros[0] : pros[1];
      const slot = place(proId, svc, addDays(today, off), -1);
      if (!slot) continue;
      book(e, c, proId, svc, slot, { status: slot.end < now ? visitStatus() : 'confirmed', channel: pick(['site', 'site', 'telefone', 'presencial']) });
      last = off;
    }
    // Parte dos regulares já marcou o próximo
    if (pattern === 'regular' && last !== null && rand() < 0.55) {
      const next = last + interval;
      if (next >= 0 && next <= 14) {
        const slot = place(pros[0], habitual, addDays(today, Math.max(1, next)), 1);
        if (slot) book(e, c, pros[0], habitual, slot, { status: 'confirmed' });
      }
    }
    if (pattern === 'regular' || pattern === 'recovered') regularPool.push({ c, habitual, pros });
    if (pattern === 'recovered') recoveredClients.push(c);
    if (pattern === 'late' || pattern === 'lapsed') lateClients.push(c);
  }

  // Ana: cliente fiel do Rafael (corte a cada ~20 dias), vinculada à conta Google demo
  const ana = newClient(est, { name: 'Ana Ribeiro', phone: '(11) 98123-4567', email: 'ana@demo.local', userId: users.ana, consent: 'granted', source: 'site', preferences: 'Prefere fim de tarde' });
  barberHistory(est, ana, 'late', 20, ['rafael', 'leo'], 'corte');
  for (let i = 0; i < 150; i++) {
    const pattern = pick(PATTERNS);
    const interval = pick([14, 15, 18, 20, 21, 21, 24, 28, 28, 30, 35, 42]);
    const pros = rand() < 0.55 ? ['rafael', 'leo'] : ['leo', 'rafael'];
    barberHistory(est, newClient(est), pattern, interval, pros, pick(['corte', 'corte', 'combo', 'combo', 'barba']));
  }
  // Próximos dias com a agenda razoavelmente cheia (clientes regulares que já marcaram)
  const hasFuture = new Set(db.prepare('SELECT DISTINCT customer_id FROM bookings WHERE start > ?').all(now).map((r) => r.customer_id));
  const pool = regularPool.filter((x) => !hasFuture.has(x.c.id));
  for (let d = 0; d <= 8 && pool.length; d++) {
    for (const proId of ['rafael', 'leo']) {
      const h = proOf[proId].hours[addDays(today, d).getDay()];
      if (!h) continue;
      const want = Math.round(((toMin(h[1]) - toMin(h[0])) / 60) * (d <= 3 ? 0.5 : 0.3));
      for (let k = 0; k < want && pool.length; k++) {
        const x = pool.splice(Math.floor(rand() * pool.length), 1)[0];
        const slot = place(proId, x.habitual, addDays(today, d), 1);
        if (slot && slot.start > now) book(est, x.c, proId, x.habitual, slot, { status: 'confirmed', channel: pick(['site', 'site', 'telefone']) });
      }
    }
  }

  // Tatuagem: esporádica (consulta → sessão), alguns projetos longos com sessões mensais
  const bruno = newClient(est, { name: 'Bruno Almeida', phone: '(11) 97654-3210', email: 'bruno@demo.local', userId: users.bruno, consent: 'granted', source: 'site' });
  const tattooClients = [bruno, ...Array.from({ length: 40 }, () => newClient(est))];
  for (const c of tattooClients) {
    const pro = rand() < 0.5 ? 'bia' : 'caio';
    const first = -int(20, 300);
    const s1 = place(pro, 'consulta', addDays(today, first), -1);
    if (s1) book(est, c, pro, 'consulta', s1, { status: 'completed' });
    const svc = pick(['flash', 'pequena', 'media', 'sessao']);
    const s2 = place(pro, svc, addDays(today, first + int(7, 20)), 1);
    if (s2) book(est, c, pro, svc, s2, { status: s2.end < now ? 'completed' : 'confirmed' });
    if (svc === 'sessao' && s2) {
      const s3 = place(pro, 'sessao', addDays(today, first + 45), 1);
      if (s3) book(est, c, pro, 'sessao', s3, { status: s3.end < now ? 'completed' : 'confirmed' });
    }
  }

  // Barbearia Sul: base pequena, para demonstrar o isolamento entre estabelecimentos
  for (let i = 0; i < 12; i++) {
    const c = newClient(est2);
    for (let k = 0; k < 4; k++) {
      const slot = place('davi', 'sul_corte', addDays(today, -k * 21 - int(0, 5)), -1);
      if (slot) book(est2, c, 'davi', 'sul_corte', slot, { status: 'completed' });
    }
  }

  /* ── CRM: contatos recentes e retornos atribuídos ── */
  const tplId = (e, reason) => db.prepare('SELECT id FROM message_templates WHERE establishment_id = ? AND reason = ?').get(e, reason).id;
  const insInt = db.prepare(`INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, template_id, message, status, next_contact_at, result_note, booking_id, created_at, updated_at, contacted_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const c of recoveredClients.slice(0, 8)) {
    const last = db.prepare("SELECT * FROM bookings WHERE customer_id = ? AND status IN ('completed','confirmed') ORDER BY start DESC LIMIT 1").get(c.id);
    if (!last) continue;
    const when = last.created_at - int(1, 3) * 86400_000;
    const iid = uid('i_');
    insInt.run(iid, est, c.id, users.reception, 'recovery', tplId(est, 'recovery'), 'Mensagem de retorno enviada pelo WhatsApp.', 'booked', null, 'Agendou pelo link.', last.id, when, last.created_at, when);
    db.prepare('UPDATE bookings SET attribution_interaction = ?, attribution_kind = ? WHERE id = ?').run(iid, rand() < 0.6 ? 'link' : 'assisted', last.id);
  }
  const statuses = ['contacted', 'awaiting', 'interested', 'no_interest', 'whatsapp_opened'];
  for (const c of lateClients.slice(0, 14)) {
    const when = now - int(1, 12) * 86400_000;
    const st = pick(statuses);
    insInt.run(uid('i_'), est, c.id, pick([users.reception, users.manager]), 'recovery', tplId(est, 'recovery'), 'Olá! Já faz um tempinho desde seu último atendimento…', st,
      st === 'awaiting' || st === 'interested' ? now + int(1, 5) * 86400_000 : null, st === 'no_interest' ? 'Mudou de cidade.' : '', null, when, when, st === 'whatsapp_opened' ? null : when);
  }

  // Lista de espera para os próximos dias
  const insW = db.prepare(`INSERT INTO waitlist (id, establishment_id, client_id, service_id, pro_id, date_from, date_to, weekdays, time_from, time_to, notes, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  for (const [c, svc, pro, t1, t2] of [[lateClients[0], 'corte', 'rafael', '17:00', '21:00'], [lateClients[1], 'combo', null, '09:00', '12:00'], [tattooClients[3], 'flash', 'bia', '11:00', '20:00']]) {
    if (c) insW.run(uid('w_'), est, c.id, svc, pro, key(today), key(addDays(today, 14)), '[2,3,4,5,6]', t1, t2, 'Prefere ser avisado pelo WhatsApp.', users.reception, now);
  }
}
