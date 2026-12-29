// Dados de DEMONSTRAÇÃO: só com DEMO_MODE=true, em um banco próprio (data/demo.db).
// Nomes, históricos e telefones são fictícios; os números usam a faixa (11) 90000-0000.
import { randomBytes } from 'node:crypto';
import { DEFAULT_TEMPLATES } from './defaults.js';

const UNIT = 15 * 60000, DAY = 86400_000;
const uid = (p) => p + randomBytes(9).toString('base64url');
const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const midnight = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const plus = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function seedDemo(db) {
  let seed = 20270101;
  const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const int = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const now = Date.now(), today = midnight(now), est = 'est';
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  run('INSERT INTO establishments (id, slug, name, created_at) VALUES (?,?,?,?)', est, 'principal', 'Navalha & Tinta', now);
  const week = { 0: ['09:00', '15:00'], 1: ['09:00', '20:00'], 2: ['09:00', '20:00'], 3: ['09:00', '20:00'], 4: ['09:00', '20:00'], 5: ['09:00', '21:00'], 6: ['09:00', '18:00'] };
  run("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'app', ?)", est, JSON.stringify({
    name: 'Navalha & Tinta', brandColor: '#1f5f4a', headline: 'Corte, barba e tattoo com hora marcada.', about: 'Barbearia e estúdio de tatuagem no centro. Escolha o serviço, o profissional e o melhor horário para você.',
    phone: '(11) 3000-0000', whatsapp: '+5511900000000', email: 'contato@navalhaetinta.example', address: 'Rua das Palmeiras, 120', city: 'São Paulo, SP', instagram: 'https://www.instagram.com/navalhaetinta.example', hours: week,
  }));
  DEFAULT_TEMPLATES.forEach((t, i) => run('INSERT INTO message_templates (id, establishment_id, reason, name, body, sort, updated_at) VALUES (?,?,?,?,?,?,?)', uid('t_'), est, t.reason, t.name, t.body, i, now));

  const cats = [['cabelo', 'service', 'Cabelo', 0], ['barba', 'service', 'Barba', 0], ['tatuagem', 'service', 'Tatuagem', 1], ['cuidados', 'product', 'Cuidados com a barba', 0], ['cabelos', 'product', 'Cabelo', 0]];
  cats.forEach(([id, kind, name, asks], i) => run('INSERT INTO categories (id, establishment_id, kind, name, sort, asks_details) VALUES (?,?,?,?,?,?)', id, est, kind, name, i, asks));
  const SERVICES = [
    ['corte', 'cabelo', 'Corte de cabelo', 45, 60, 30, 'Lavagem, corte na máquina ou tesoura e finalização.'],
    ['combo', 'cabelo', 'Corte e barba', 75, 95, 30, 'Corte completo e barba com toalha quente.'],
    ['sobrancelha', 'cabelo', 'Sobrancelha', 15, 20, 21, 'Limpeza na navalha ou na pinça.'],
    ['barba', 'barba', 'Barba completa', 30, 45, 15, 'Toalha quente, navalha e hidratação.'],
    ['consulta', 'tatuagem', 'Orçamento de tatuagem', 30, 0, null, 'Conversa sobre a ideia, o local e o tamanho. Sem custo.'],
    ['flash', 'tatuagem', 'Flash tattoo', 90, 280, null, 'Desenho pronto do catálogo do artista.'],
    ['media', 'tatuagem', 'Tatuagem autoral', 180, 900, null, 'De 10 a 20 cm, com ajuste do desenho.'],
  ];
  const svc = Object.fromEntries(SERVICES.map((s) => [s[0], { id: s[0], name: s[2], duration: s[3], price: s[4] }]));
  SERVICES.forEach((s, i) => run('INSERT INTO services (id, establishment_id, category_id, name, duration, price, expected_days, description, sort) VALUES (?,?,?,?,?,?,?,?,?)', s[0], est, s[1], s[2], s[3], s[4], s[5], s[6], i));
  const PROS = [
    { id: 'rafael', name: 'Rafael Duarte', title: 'Barbeiro', bio: 'Doze anos de navalha. Especialista em degradê e cortes clássicos.', hours: week, breaks: [['12:30', '13:30']], step: 30, services: ['corte', 'combo', 'sobrancelha', 'barba'], pct: 50 },
    { id: 'leo', name: 'Léo Nogueira', title: 'Barbeiro', bio: 'Cortes modernos, freestyle e pigmentação.', hours: { ...week, 0: null }, breaks: [['14:00', '15:00']], step: 30, services: ['corte', 'combo', 'sobrancelha', 'barba'], pct: 40 },
    { id: 'bia', name: 'Bia Kuroda', title: 'Tatuadora', bio: 'Fineline, botânico e blackwork delicado.', hours: { ...week, 0: null, 1: null }, breaks: [['13:00', '14:00']], step: 30, services: ['consulta', 'flash', 'media'], pct: 60 },
  ];
  const pro = Object.fromEntries(PROS.map((p) => [p.id, p]));
  PROS.forEach((p, i) => {
    run('INSERT INTO professionals (id, establishment_id, name, title, bio, hours, breaks, slot_step, sort) VALUES (?,?,?,?,?,?,?,?,?)', p.id, est, p.name, p.title, p.bio, JSON.stringify(p.hours), JSON.stringify(p.breaks), p.step, i);
    for (const s of p.services) run('INSERT INTO professional_services (pro_id, service_id) VALUES (?,?)', p.id, s);
    run("INSERT INTO commission_rules (pro_id, service_id, percent) VALUES (?, '*', ?)", p.id, p.pct);
  });
  [['oleo', 'cuidados', 'Óleo para barba 30 ml', 49.9, 'Hidrata e perfuma sem deixar oleoso.'], ['balm', 'cuidados', 'Balm modelador', 54.9, 'Controle leve e toque macio.'], ['pomada', 'cabelos', 'Pomada efeito matte', 45, 'Fixação média, acabamento seco.'], ['shampoo', 'cabelos', 'Shampoo 2 em 1', 39.9, 'Cabelo e barba no dia a dia.']]
    .forEach((x, i) => run('INSERT INTO products (id, establishment_id, category_id, name, price, description, sort, created_at) VALUES (?,?,?,?,?,?,?,?)', x[0], est, x[1], x[2], x[3], x[4], i, now));

  /* ── Contas de demonstração ── */
  const account = (email, name, role = null, proId = null) => {
    const id = uid('u_');
    run("INSERT INTO users (id, email, name, role, demo, created_at) VALUES (?,?,?, 'client', 1, ?)", id, email, name, now);
    if (role) run('INSERT INTO staff (id, establishment_id, email, role, pro_id, user_id, created_at) VALUES (?,?,?,?,?,?,?)', uid('st_'), est, email, role, proId, id, now);
    return id;
  };
  account('marina@demo.example', 'Marina Prado', 'owner');
  const reception = account('julia@demo.example', 'Júlia Reis', 'receptionist');
  for (const p of PROS) account(`${p.id}@demo.example`, p.name, 'professional', p.id);
  const ana = account('ana@demo.example', 'Ana Ribeiro'), bruno = account('bruno@demo.example', 'Bruno Almeida');

  /* ── Clientes e histórico ── */
  const taken = new Set();
  const spans = (start, dur) => Array.from({ length: dur / 15 }, (_, i) => Math.floor(start / UNIT) + i);
  function place(p, s, day) {
    const h = pro[p].hours[day.getDay()];
    if (!h) return null;
    const options = [];
    for (let t = toMin(h[0]); t + s.duration <= toMin(h[1]); t += pro[p].step) if (!pro[p].breaks.some(([a, b]) => t < toMin(b) && t + s.duration > toMin(a))) options.push(t);
    const from = int(0, options.length - 1);
    for (let i = 0; i < options.length; i++) {
      const at = new Date(day); at.setMinutes(options[(from + i) % options.length]);
      if (!spans(+at, s.duration).some((u) => taken.has(`${p}:${u}`))) return +at;
    }
    return null;
  }
  function book(c, p, sid, day, { status, source } = {}) {
    const s = svc[sid], start = place(p, s, day);
    if (start === null) return null;
    const end = start + s.duration * 60000, id = uid('b_');
    const st = status || (end > now ? 'confirmed' : rand() < 0.05 ? 'no_show' : 'completed');
    const done = st === 'completed';
    run(`INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, client_id, customer_id, client_name, client_phone, start, end, price, status, channel, created_at, completed_at, commission_pct, commission_value)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, est, p, sid, s.name, c.userId, c.id, c.name, c.phoneText, start, end, s.price, st, source || pick(['site', 'site', 'telefone', 'presencial']), Math.min(now - 3600_000, start - int(1, 9) * DAY),
    done ? end : null, done ? pro[p].pct : null, done ? (s.price * pro[p].pct) / 100 : null);
    if (st !== 'cancelled') for (const u of spans(start, s.duration)) { taken.add(`${p}:${u}`); run("INSERT INTO slot_units (pro_id, unit, kind, ref) VALUES (?,?, 'booking', ?)", p, u, id); }
    return { id, start, end };
  }
  let n = 0;
  const FIRST = ['André', 'Bernardo', 'Caio', 'Daniel', 'Diego', 'Eduardo', 'Fábio', 'Felipe', 'Gabriel', 'Guilherme', 'Heitor', 'Igor', 'Kauã', 'Lucas', 'Marcelo', 'Matheus', 'Murilo', 'Nicolas', 'Otávio', 'Paulo', 'Pedro', 'Renan', 'Ricardo', 'Rodrigo', 'Samuel', 'Thiago', 'Tomás', 'Vinícius', 'Carla', 'Helena', 'Larissa', 'Natália', 'Sofia', 'Yasmin'];
  const LAST = ['Barbosa', 'Carvalho', 'Costa', 'Duarte', 'Ferraz', 'Freitas', 'Gomes', 'Lima', 'Moura', 'Nunes', 'Oliveira', 'Pires', 'Queiroz', 'Ramos', 'Rocha', 'Santos', 'Silveira', 'Teixeira', 'Vieira', 'Xavier'];
  const names = new Set();
  function client(o = {}) {
    let name = o.name;
    while (!name || (!o.name && names.has(name))) name = `${pick(FIRST)} ${pick(LAST)}`;
    names.add(name);
    n++;
    const local = String(n).padStart(4, '0');
    const c = { id: uid('c_'), name, phoneText: `(11) 90000-${local}`, userId: o.userId || null };
    const consent = o.consent || (rand() < 0.8 ? 'granted' : rand() < 0.7 ? 'unknown' : 'denied');
    run('INSERT INTO clients (id, establishment_id, name, phone_e164, phone_raw, user_id, consent, consent_at, notes, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      c.id, est, name, `+551190000${local}`, c.phoneText, c.userId, consent, consent === 'unknown' ? null : now - 60 * DAY, o.notes || '', o.source || 'site', now - 200 * DAY, now);
    return c;
  }
  const visits = (c, p, sid, interval, last, count) => { for (let i = count - 1; i >= 0; i--) { const off = last + i * interval; for (let k = 0; k < 4; k++) if (book(c, p, sid, plus(today, -off - k))) break; } };

  // Exemplo clássico: corte a cada 30 dias, último há 38 dias → retorno atrasado em 8 dias
  const joao = client({ name: 'João Martins', consent: 'granted', notes: 'Prefere fim de tarde.' });
  for (const off of [128, 98, 68, 38]) book(joao, 'rafael', 'corte', plus(today, -off), { status: 'completed' });
  const cAna = client({ name: 'Ana Ribeiro', userId: ana, consent: 'granted' });
  visits(cAna, 'leo', 'sobrancelha', 21, 12, 5);
  book(cAna, 'leo', 'sobrancelha', plus(today, 2), { source: 'site' });
  const cBruno = client({ name: 'Bruno Almeida', userId: bruno, consent: 'granted' });
  book(cBruno, 'bia', 'consulta', plus(today, -30), { status: 'completed' });

  const late = [], regular = [];
  for (let i = 0; i < 84; i++) {
    const p = rand() < 0.55 ? 'rafael' : 'leo', sid = pick(['corte', 'corte', 'combo', 'barba']), interval = sid === 'barba' ? int(12, 18) : int(24, 34);
    const c = client(), kind = i % 10;
    if (kind < 6) { visits(c, p, sid, interval, int(1, Math.max(2, interval - 9)), int(3, 6)); regular.push(c); } // em dia
    else if (kind === 6) visits(c, p, sid, interval, interval - int(1, 4), 4);                       // retorno próximo
    else if (kind === 7) { visits(c, p, sid, interval, interval + int(6, 24), 4); late.push(c); }    // atrasado
    else if (kind === 8) visits(c, p, sid, interval, int(110, 150), 3);                              // inativo
    else visits(c, p, sid, interval, int(2, 14), 1);                                                 // novo
  }
  for (let i = 0; i < 14; i++) { const c = client(); book(c, 'bia', pick(['flash', 'media', 'consulta']), plus(today, -int(2, 80))); }

  // Hoje e próximos dias com movimento, sem lotar
  for (let d = 0; d <= 9; d++) for (const [p, menu, size] of [['rafael', ['corte', 'combo', 'barba'], 6], ['leo', ['corte', 'combo', 'sobrancelha'], 5], ['bia', ['flash', 'consulta', 'media'], 2]]) {
    const goal = Math.max(1, Math.round(size * (d < 3 ? 1 : d < 6 ? 0.6 : 0.3)));
    for (let k = 0; k < goal; k++) book(p !== 'bia' && rand() < 0.75 && regular.length ? regular.shift() : client(), p, pick(menu), plus(today, d));
  }
  // Dois atendimentos de ontem ainda sem baixa, para mostrar o aviso
  for (const b of db.prepare("SELECT id FROM bookings WHERE status = 'completed' AND start >= ? AND start < ? LIMIT 2").all(+plus(today, -1), +today)) run("UPDATE bookings SET status = 'confirmed', completed_at = NULL, commission_pct = NULL, commission_value = NULL WHERE id = ?", b.id);

  for (const c of late.slice(0, 2)) run("INSERT INTO crm_interactions (id, establishment_id, client_id, user_id, reason, status, message, result_note, created_at, updated_at, contacted_at) VALUES (?,?,?,?, 'recovery', 'contacted', '', 'Vai ver a agenda e responde.', ?,?,?)", uid('i_'), est, c.id, reception, now - 3 * DAY, now - 3 * DAY, now - 3 * DAY);
  for (const [c, sid, p, a, b] of [[late[2], 'corte', 'rafael', '09:00', '21:00'], [late[3], 'combo', null, '09:00', '13:00']]) if (c) run('INSERT INTO waitlist (id, establishment_id, client_id, service_id, pro_id, date_from, date_to, time_from, time_to, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', uid('w_'), est, c.id, sid, p, key(today), key(plus(today, 14)), a, b, reception, now);
}
