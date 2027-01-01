// Cadastros do administrador: serviços, produtos, categorias, colaboradores, imagens e personalização do site.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_DAY, at, bookOnSite, day, dayKey, demoServer, laterSlots, OWNER, phone, RAFAEL, slotStatus, staffLogin, visitor, signedIn } from './helpers.js';

let server, owner, anon;
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); anon = server.browser(); });
after(() => server.stop());

const catalog = async () => (await anon.get('/api/catalog')).data;
const staffPro = async (id) => (await owner.get('/api/staff/pros')).data.pros.find((p) => p.id === id);
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

test('categoria: criar, renomear, desativar; nome repetido é recusado', async () => {
  const cat = ok(await owner.post('/api/staff/categories', { kind: 'service', name: 'Estética'}));
  assert.deepEqual([cat.name, cat.active], ['Estética', true]);
  assert.ok(!(await catalog()).categories.some((c) => c.id === cat.id), 'categoria sem serviço não aparece no site');
  const dup = await owner.post('/api/staff/categories', { kind: 'service', name: 'estética' });
  assert.deepEqual([dup.status, Object.keys(dup.data.fields)], [400, ['name']]);
  assert.equal(ok(await owner.post('/api/staff/categories', { kind: 'product', name: 'Estética' })).name, 'Estética', 'produto é outra lista');
  ok(await owner.patch(`/api/staff/categories/${cat.id}`, { name: 'Estética facial' }));
  const svc = ok(await owner.post('/api/staff/services', { name: 'Limpeza de pele', categoryId: cat.id, price: 120, duration: 60, pros: ['bia'] })).id;
  assert.equal((await catalog()).categories.find((c) => c.id === cat.id).name, 'Estética facial');
  ok(await owner.patch(`/api/staff/categories/${cat.id}`, { active: false }));
  const c = await catalog();
  assert.ok(!c.categories.some((x) => x.id === cat.id) && !c.services.some((x) => x.id === svc), 'desativar a categoria esconde os serviços dela');
  assert.equal((await owner.patch('/api/staff/categories/naoexiste', { name: 'Nada' })).status, 404);
  for (const bad of [{}, { kind: 'x', name: 'Abc' }, { kind: 'service', name: 'A' }, { kind: 'service', name: null }]) assert.equal((await owner.post('/api/staff/categories', bad)).status, 400, JSON.stringify(bad));
});

test('serviço: criar, editar, publicar para os colaboradores certos e desativar sem perder o histórico', async () => {
  const id = ok(await owner.post('/api/staff/services', { name: 'Atendimento infantil', description: 'Até 10 anos', categoryId: 'atendimentos', price: 45.5, duration: 30, expectedDays: 45, pros: ['rafael'] })).id;
  assert.deepEqual((await catalog()).services.find((s) => s.id === id), { id, categoryId: 'atendimentos', name: 'Atendimento infantil', description: 'Até 10 anos', duration: 30, price: 45.5 });
  const b = await visitor(server), [start] = await laterSlots(b, 'rafael', id);
  const bk = await bookOnSite(b, 'rafael', id, start);
  ok(await owner.patch(`/api/staff/services/${id}`, { price: 50, name: 'Atendimento infantil II' }));
  const edited = (await owner.get('/api/staff/catalog')).data.services.find((s) => s.id === id);
  assert.deepEqual([edited.price, edited.name, edited.duration, edited.expected_days], [50, 'Atendimento infantil II', 30, 45], 'só muda o que foi enviado');
  ok(await owner.patch(`/api/staff/services/${id}`, { active: false }));
  assert.ok(!(await catalog()).services.some((s) => s.id === id));
  const mine = (await b.get('/api/bookings')).data.bookings.find((x) => x.id === bk.id);
  assert.deepEqual([mine.status, mine.serviceName, mine.price], ['confirmed', 'Atendimento infantil', 45.5], 'o agendamento guarda nome e preço da época');
  ok(await owner.patch(`/api/staff/services/${id}`, { active: true, pros: [] }));
  assert.ok(!(await catalog()).services.some((s) => s.id === id), 'sem colaborador não há como agendar');
});

test('preço, duração e retorno: só valores de verdade', async () => {
  const base = { name: 'Teste', categoryId: 'atendimentos', price: 10, duration: 30 };
  const count = () => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM services').get().n), before = count();
  for (const price of [null, '', [], '12', -1, -0.01, 'abc', true, {}, 1e9, undefined]) {
    const r = await owner.post('/api/staff/services', { ...base, price });
    assert.equal(r.status, 400, `preço ${JSON.stringify(price)}`);
    assert.ok(r.data.fields.price);
    if (price !== undefined) assert.equal((await owner.patch('/api/staff/services/padrao', { price })).status, 400);
    if (price !== undefined) assert.equal((await owner.post('/api/staff/products', { name: 'Teste', price })).status, 400, `produto ${JSON.stringify(price)}`);
  }
  for (const duration of [0, 10, 20, 31, 615, '30', null, 30.5]) assert.equal((await owner.post('/api/staff/services', { ...base, duration })).status, 400, `duração ${duration}`);
  for (const expectedDays of [0, -1, 731, 1.5, '30']) assert.equal((await owner.post('/api/staff/services', { ...base, expectedDays })).status, 400, `retorno ${expectedDays}`);
  assert.equal((await owner.post('/api/staff/services', { ...base, categoryId: 'itens' })).status, 400, 'categoria de produto não serve para serviço');
  assert.equal((await owner.post('/api/staff/services', { ...base, pros: ['ninguem'] })).status, 400);
  assert.equal(count(), before, 'nada foi criado');
  assert.equal((await catalog()).services.find((s) => s.id === 'padrao').price, 60);
  assert.equal(ok(await owner.patch('/api/staff/services/avaliacao', { price: 0 })).id, 'avaliacao', 'grátis é permitido');
});

test('produto: criar com foto, editar, esconder pela categoria e desativar', async () => {
  const photo = ok(await owner.post('/api/staff/media', png(10, 10))).id;
  const id = ok(await owner.post('/api/staff/products', { name: 'Item novo', description: 'Brilho leve', categoryId: 'itens', price: 39.9, photo })).id;
  const shown = (await catalog()).products.find((p) => p.id === id);
  assert.deepEqual(shown, { id, name: 'Item novo', description: 'Brilho leve', categoryId: 'itens', photo, price: 39.9, active: true, withBooking: true });
  assert.equal((await owner.post('/api/staff/products', { name: 'Foto falsa', price: 1, photo: 'm_naoexiste' })).status, 400);
  ok(await owner.patch('/api/staff/categories/itens', { active: false }));
  assert.ok(!(await catalog()).products.some((p) => p.id === id));
  ok(await owner.patch('/api/staff/categories/itens', { active: true }));
  ok(await owner.patch(`/api/staff/products/${id}`, { active: false }));
  assert.ok(!(await catalog()).products.some((p) => p.id === id));
  assert.equal((await owner.get('/api/staff/products')).data.products.find((p) => p.id === id).active, false, 'continua no cadastro');
});

test('colaborador: horário, intervalo, ausência, comissão, serviços e e-mail', async () => {
  const id = ok(await owner.post('/api/staff/pros', {
    name: 'Nina Paz', title: 'Especialista', bio: 'Atende com calma', email: 'Nina@Exemplo.com', services: ['padrao', 'manutencao'], slotStep: 15,
    hours: { ...ALL_DAY, 0: null }, breaks: [['12:00', '13:00']], commission: 45, commissions: { manutencao: 55 }, timeOff: [{ from: dayKey(day(4)), to: dayKey(day(6)), reason: 'Férias' }],
  })).id;
  const p = await staffPro(id);
  assert.deepEqual([p.email, p.commission, p.commissions, p.breaks, p.slot_step, p.timeOff[0].reason], ['nina@exemplo.com', 45, { manutencao: 55 }, [['12:00', '13:00']], 15, 'Férias']);
  assert.deepEqual([p.role, p.canLogin, p.lastLoginAt], ['professional', true, null]);
  const { days } = (await anon.get(`/api/availability?pro=${id}&service=padrao`)).data;
  for (const d of days) {
    const off = [4, 5, 6].some((n) => dayKey(day(n)) === d.date), sunday = new Date(`${d.date}T12:00`).getDay() === 0;
    assert.equal(d.closed, off || sunday, d.date);
    assert.ok(d.slots.every((s) => s.time < '11:16' || s.time >= '13:00'), 'atendimento de 45 min não invade o intervalo');
  }
  // Campo não enviado não muda; ausência removida reabre os dias
  ok(await owner.patch(`/api/staff/pros/${id}`, { timeOff: [], commissions: { manutencao: null } }));
  const q = await staffPro(id);
  assert.deepEqual([q.title, q.commission, q.commissions, q.timeOff], ['Especialista', 45, {}, []]);

  const bad = [
    { hours: { 1: ['18:00', '09:00'] } }, { hours: { 1: ['09:00', '09:00'] } }, { hours: { 1: ['09:10', '18:00'] } }, { hours: { 1: ['9h', '18h'] } }, { hours: [] }, { hours: null }, { breaks: [['13:00', '12:00']] }, { breaks: 'x' }, { slotStep: 10 },
    { commission: 101 }, { commission: -1 }, { commission: '40' }, { commissions: { manutencao: 200 } }, { commissions: { naoexiste: 10 } }, { services: ['naoexiste'] }, { services: 'padrao' }, { email: 'sem-arroba' },
    { timeOff: [{ from: '2027-02-31', to: '2027-03-01' }] }, { timeOff: [{ from: '2027-03-02', to: '2027-03-01' }] }, { timeOff: [null] }, { name: '' }, { photo: 'm_nada' }, { active: 'sim' },
  ];
  for (const body of bad) assert.equal((await owner.patch(`/api/staff/pros/${id}`, body)).status, 400, JSON.stringify(body));
  assert.deepEqual(await staffPro(id), q, 'erro não grava nada pela metade');
  const taken = await owner.patch(`/api/staff/pros/${id}`, { name: 'Outro Nome', email: 'rafael@demo.example' });
  assert.deepEqual([taken.status, (await staffPro(id)).name], [409, 'Nina Paz'], 'e-mail de outro colaborador: recusa tudo');
});

test('mudar o expediente avisa quantos atendimentos futuros ficaram de fora, sem desmarcar ninguém', async () => {
  const id = ok(await owner.post('/api/staff/pros', { name: 'Temporário', hours: ALL_DAY, breaks: [], services: ['padrao'] })).id;
  const b = await visitor(server), slots = await laterSlots(b, id, 'padrao', 3);
  const bk = await bookOnSite(b, id, 'padrao', slots[0]);
  assert.equal(ok(await owner.patch(`/api/staff/pros/${id}`, { title: 'Novo título' })).conflicts, 0);
  const date = dayKey(slots[0]);
  assert.equal(ok(await owner.patch(`/api/staff/pros/${id}`, { timeOff: [{ from: date, to: date }] })).conflicts, 1);
  assert.equal(ok(await owner.patch(`/api/staff/pros/${id}`, { timeOff: [], active: false })).conflicts, 1);
  assert.equal((await b.get('/api/bookings')).data.bookings.find((x) => x.id === bk.id).status, 'confirmed');
});

test('desativar colaborador: some do site e perde o acesso, mas o histórico e a agenda marcada ficam', async () => {
  const rafa = await staffLogin(server, RAFAEL);
  const past = (await rafa.get('/api/staff/my/history')).data.total;
  assert.ok(past > 0);
  ok(await owner.patch('/api/staff/pros/rafael', { active: false }));
  assert.ok(!(await catalog()).pros.some((p) => p.id === 'rafael'));
  assert.equal((await anon.get('/api/availability?pro=rafael&service=padrao')).status, 409);
  assert.equal(await signedIn(rafa), false, 'a sessão aberta cai na hora');
  assert.ok(!(await anon.get('/api/staff/auth/options')).data.demoUsers.some((u) => u.name === RAFAEL));
  assert.ok((await owner.get('/api/staff/agenda?days=7')).data.pros.some((p) => p.id === 'rafael'), 'atendimentos já marcados continuam na agenda');
  assert.ok(server.db((d) => d.prepare("SELECT COUNT(*) AS n FROM bookings WHERE pro_id = 'rafael' AND status = 'completed'").get().n) > 0);
  ok(await owner.patch('/api/staff/pros/rafael', { active: true }));
  assert.equal((await (await staffLogin(server, RAFAEL)).get('/api/staff/my/history')).data.total, past, 'voltou com o mesmo histórico');
});

/* ── Imagens ── */
function png(w, h, size = 60) {
  const b = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
const jpeg = (w, h) => { const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 0, 0, 0, 1, 1, 0x11, 0, 0xff, 0xd9]); b.writeUInt16BE(h, 13); b.writeUInt16BE(w, 15); return b; };
function webp(kind, w, h) {
  const b = Buffer.alloc(40);
  b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(32, 4); b.write('WEBP', 8, 'latin1'); b.write(kind, 12, 'latin1');
  if (kind === 'VP8X') { b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); }
  if (kind === 'VP8 ') { b.writeUInt16LE(w, 26); b.writeUInt16LE(h, 28); }
  if (kind === 'VP8L') { b[20] = 0x2f; b.writeUInt32LE(((w - 1) | ((h - 1) << 14)) >>> 0, 21); }
  return b;
}

test('imagens: PNG, JPEG e WebP são aceitos pelo conteúdo e servidos com o tipo certo', async () => {
  for (const [bytes, mime] of [[png(120, 80), 'image/png'], [jpeg(120, 80), 'image/jpeg'], [webp('VP8X', 120, 80), 'image/webp'], [webp('VP8 ', 120, 80), 'image/webp'], [webp('VP8L', 120, 80), 'image/webp']]) {
    const r = ok(await owner.post('/api/staff/media', bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
    assert.deepEqual([r.width, r.height, r.url], [120, 80, `/media/${r.id}`]);
    const got = await anon.get(r.url);
    assert.equal(got.headers['content-type'], mime);
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.ok(got.buffer.equals(bytes), 'volta idêntica');
  }
});

test('imagens: SVG, HTML, arquivo cortado, vazio, gigante ou grande demais são recusados', async () => {
  const cases = [
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 415], [Buffer.from('<!DOCTYPE html><script>1</script>'), 415], [Buffer.from('lixo qualquer'), 415], [Buffer.from('GIF89a'.padEnd(60, '\0')), 415],
    [png(1, 1).subarray(0, 20), 415], [jpeg(1, 1).subarray(0, 8), 415], [Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), 415], [Buffer.alloc(0), 400], [png(0, 10), 400], [png(9000, 10), 400], [png(10, 10, 2 * 1024 * 1024 + 1), 413],
  ];
  const count = () => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM media').get().n), before = count();
  for (const [bytes, status] of cases) {
    const type = bytes[0] === 0x3c ? { 'Content-Type': 'image/png' } : {}; // mentir o tipo não ajuda
    assert.equal((await owner.post('/api/staff/media', bytes, { headers: type })).status, status, bytes.subarray(0, 12).toString('latin1'));
  }
  assert.equal(count(), before);
  ok(await owner.post('/api/staff/media', png(4000, 4000, 2 * 1024 * 1024)));
});

/* ── Personalização ── */
test('personalização aparece no site na hora, inclusive no aplicativo instalado', async () => {
  const logo = ok(await owner.post('/api/staff/media', png(64, 64))).id;
  const cover = ok(await owner.post('/api/staff/media', jpeg(800, 300))).id;
  ok(await owner.put('/api/staff/settings', {
    name: 'Empresa do Teste', logo, cover, brandColor: '#AB12CD', headline: 'Hora marcada', about: 'Sobre nós', phone: '(11) 3333-0000', whatsapp: '(11) 98888-7766', email: 'oi@teste.com',
    address: 'Rua A, 1', city: 'Campinas, SP', mapUrl: 'https://maps.example.com/x', instagram: '@empresa.teste', facebook: 'https://facebook.com/teste', tiktok: 'teste', website: 'https://teste.com', hours: { 1: ['08:00', '12:00'] },
  }));
  const { settings: s } = await catalog();
  assert.deepEqual([s.name, s.logo, s.cover, s.brandColor, s.headline, s.whatsapp], ['Empresa do Teste', logo, cover, '#ab12cd', 'Hora marcada', '+5511988887766']);
  assert.deepEqual([s.instagram, s.facebook, s.tiktok], ['https://www.instagram.com/empresa.teste', 'https://facebook.com/teste', 'https://www.tiktok.com/@teste']);
  assert.deepEqual([s.hours[1], s.hours[2]], [['08:00', '12:00'], null]);
  assert.equal((await anon.get('/manifest-site.webmanifest')).data.name, 'Empresa do Teste');
  assert.equal((await anon.get('/api/staff/auth/options')).data.name, 'Empresa do Teste');
  ok(await owner.put('/api/staff/settings', { logo: null, website: '' }));
  assert.deepEqual([(await catalog()).settings.logo, (await catalog()).settings.name], [null, 'Empresa do Teste']);
});

test('configurações inválidas são recusadas com o campo apontado', async () => {
  for (const [k, val] of [['name', ''], ['name', null], ['brandColor', 'red'], ['brandColor', '#12'], ['instagram', 'https://evil.example/x'], ['instagram', 'javascript:alert(1)'], ['website', 'javascript:alert(1)'], ['website', 'http://inseguro.com'], ['mapUrl', 'data:text/html,x'],
    ['whatsapp', '123'], ['whatsapp', null], ['email', 'x'], ['logo', 'm_nada'], ['logo', '../../etc/passwd'], ['cancelNoticeHours', -1], ['cancelNoticeHours', '2'], ['cancelNoticeHours', 2.5], ['defaultCommission', 120], ['defaultCommission', null], ['hours', { 1: ['20:00', '08:00'] }]]) {
    const r = await owner.put('/api/staff/settings', { [k]: val });
    assert.equal(r.status, 400, `${k} = ${JSON.stringify(val)}`);
    assert.ok(r.data.fields[k], k);
  }
});

test('o catálogo público não carrega nada interno', async () => {
  await owner.put('/api/staff/settings', { defaultCommission: 37 });
  const text = JSON.stringify(await catalog());
  for (const word of ['ommission', 'crm', 'minVisits', 'toleranceDays', 'establishment_id', 'expected', 'slot_step', 'email":"rafael', 'nina@', 'timeOff', 'breaks', '"perms', '"role"']) assert.ok(!text.includes(word), `vazou: ${word}`);
  const av = JSON.stringify((await anon.get('/api/availability?pro=leo&service=padrao')).data);
  assert.ok(!/client|owner|kind|user/i.test(av), 'a disponibilidade só diz livre ou ocupado');
  // Quem não gerencia o catálogo recebe a versão enxuta na área da equipe
  const rec = await staffLogin(server, 'Júlia Reis');
  const lean = (await rec.get('/api/staff/catalog')).data;
  assert.ok(!('defaultCommission' in lean.settings) && !('crm' in lean.settings) && !('email' in lean.pros[0]));
});

test('horário de atendimento registrado com o nome do serviço mesmo depois de renomear', async () => {
  const start = at(-2, '10:00');
  const id = ok(await owner.post('/api/staff/pros', { name: 'Histórico', hours: ALL_DAY, breaks: [], services: ['manutencao'] })).id;
  const bk = ok(await owner.post('/api/staff/bookings', { proId: id, serviceId: 'manutencao', start, name: 'Cliente Antigo', phone: phone() }));
  ok(await owner.patch('/api/staff/services/manutencao', { name: 'Manutenção premium' }));
  const agenda = (await owner.get(`/api/staff/agenda?date=${dayKey(start)}&pro=${id}`)).data;
  assert.equal(agenda.bookings.find((b) => b.id === bk.id).serviceName, 'Manutenção');
  assert.equal(await slotStatus(anon, id, 'manutencao', start), undefined, 'o passado não é oferecido');
});
