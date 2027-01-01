// Backup em planilha: conteúdo, valores e datas, textos perigosos, permissão, programação e falhas.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { at, bookOnSite, DAY, demoServer, laterSlots, OWNER, RECEPTION, staffLogin, until, visitor } from './helpers.js';

let server, owner;
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }, U = '/api/staff/exports';
const plan = () => server.db((d) => JSON.parse(d.prepare("SELECT value FROM settings WHERE key = 'export'").get().value));
const setPlan = (p) => server.db((d) => d.prepare("UPDATE settings SET value = ? WHERE key = 'export'").run(JSON.stringify({ ...plan(), ...p })));
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); });
after(async () => { await server.halt(); const n = server.log.length; server.log = server.log.replace(/^.* ERROR export\.failed .*no such table: export_parts.*$/m, ''); assert.ok(server.log.length < n, 'a falha simulada foi registrada'); await server.stop(); });

/** Lê o .xlsx: { aba: [[células]] }. */
function read(buf) {
  const files = {}; let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) { const size = buf.readUInt32LE(p + 18), n = buf.readUInt16LE(p + 26), at0 = p + 30 + n; files[buf.toString('utf8', p + 30, at0)] = inflateRawSync(buf.subarray(at0, at0 + size)).toString('utf8'); p = at0 + size; }
  const un = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'), out = {};
  [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].forEach(([, name], i) => {
    const xml = files[`xl/worksheets/sheet${i + 1}.xml`]; assert.ok(!xml.includes('<f>'), 'nenhuma fórmula');
    out[name] = [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map(([, r]) => { const line = []; for (const [, c, v, t] of r.matchAll(/<c r="([A-Z]+)\d+"[^>]*>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/gs)) line[[...c].reduce((a, x) => a * 26 + x.charCodeAt(0) - 64, 0) - 1] = v === undefined ? un(t) : Number(v); return line; });
  });
  return out;
}
const table = (rows) => rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i]])));

test('a planilha traz tudo o que está no banco, com valor, data e situação certos', async () => {
  const v = await visitor(server, 'Zé "da" <Silva> & Cia'), [start] = await laterSlots(v, 'bia', 'avaliacao', 6), b = await bookOnSite(v, 'bia', 'avaliacao', start, { name: '=HYPERLINK("http://x")', notes: 'Linha 1\nemoji 💈 \u0007e controle' });
  const r = await owner.post(`${U}/now`); assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /spreadsheetml/); assert.match(r.headers['content-disposition'], /^attachment; filename="backup-[a-z0-9-]+-\d{4}-\d\d-\d\d\.xlsx"$/); assert.equal(r.headers['cache-control'], 'no-store');
  const x = read(r.buffer), count = (t) => server.db((d) => d.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  for (const [sheet, t] of [['Clientes', 'clients'], ['Agendamentos', 'bookings'], ['Serviços', 'services'], ['Produtos e adicionais', 'products'], ['Categorias', 'categories'], ['Colaboradores', 'professionals'], ['Lista de espera', 'waitlist'], ['Contatos feitos', 'crm_interactions'], ['Mensagens', 'message_templates']]) assert.equal(x[sheet].length - 1, count(t), sheet);
  const mine = table(x.Agendamentos).find((a) => a['Código'] === b.id), d = new Date(start);
  assert.deepEqual([mine.Cliente, mine.Valor, mine['Situação'], mine['Marcado por']], ['=HYPERLINK("http://x")', b.price, 'Confirmado', 'Aplicativo do cliente']);
  assert.equal(mine['Observações'], 'Linha 1\nemoji 💈 e controle');
  assert.equal(Math.round(mine['Início'] * 1440), Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) - Date.UTC(1899, 11, 30)) / 60000), 'a hora é a do estabelecimento');
  assert.ok(table(x.Clientes).some((c) => c['Código'] === mine['Código do cliente']), 'dá para ligar o atendimento ao cliente');
  const sum = (l) => Math.round(l.reduce((a, n) => a + (n || 0), 0) * 100), db = server.db((q) => q.prepare("SELECT price, commission_value FROM bookings WHERE status = 'completed'").all()), done = table(x.Agendamentos).filter((a) => a['Situação'] === 'Realizado');
  assert.deepEqual([sum(done.map((a) => a.Valor)), sum(done.map((a) => a['Comissão']))], [sum(db.map((a) => a.price)), sum(db.map((a) => a.commission_value))]);
  assert.ok(!/refresh_token|s1\$|ya29/.test(JSON.stringify(x)), 'nada de senha ou autorização');
});

test('só o proprietário baixa, e fica registrado', async () => {
  const rec = await staffLogin(server, RECEPTION); assert.equal((await rec.post(`${U}/now`)).status, 403); assert.equal(ok(await rec.get('/api/staff/dashboard')).copy, null);
  assert.ok(ok(await owner.get('/api/staff/audit')).items.some((i) => i.action === 'export.downloaded'));
});

test('programado: a primeira cópia sai em seguida, o Início avisa, e baixar encerra o aviso', async () => {
  assert.equal((await owner.put(`${U}/plan`, { every: 'sempre' })).status, 400); assert.equal((await owner.put(`${U}/plan`, { every: 'monthly', monthday: 31 })).status, 400);
  ok(await owner.put(`${U}/plan`, { every: 'weekly', weekday: 5, hour: 22 }));
  const s = await until(async () => { const r = ok(await owner.get(U)); return r.files.length && r; }, { ms: 25_000, what: 'primeira cópia' }), n = new Date(s.plan.nextAt);
  assert.deepEqual([n.getDay(), n.getHours(), n.getMinutes(), s.plan.nextAt > Date.now(), s.plan.nextAt < Date.now() + 7 * DAY + 3600_000], [5, 22, 0, true, true]);
  assert.equal(ok(await owner.get('/api/staff/dashboard')).copy.id, s.files[0].id);
  const f = await owner.get(`${U}/${s.files[0].id}/file`); assert.equal(f.buffer.length, s.files[0].bytes); assert.ok(read(f.buffer).Clientes.length > 1);
  assert.equal(ok(await owner.get('/api/staff/dashboard')).copy, null);
});

test('atraso gera uma só; guarda as 5 mais recentes; desligar para tudo', async () => {
  server.db((d) => { for (let i = 1; i <= 6; i++) { d.prepare('INSERT INTO exports (id, establishment_id, created_at, bytes) VALUES (?, (SELECT id FROM establishments LIMIT 1), ?, 1)').run(`velha${i}`, at(-i, '06:00')); d.prepare('INSERT INTO export_parts VALUES (?, 0, ?)').run(`velha${i}`, Buffer.from('x')); } });
  const before = ok(await owner.get(U)).files[0].id;
  setPlan({ every: 'daily', nextAt: Date.now() - 9 * DAY });
  const s = await until(async () => { const r = ok(await owner.get(U)); return r.files[0].id !== before && r; }, { ms: 25_000, what: 'cópia atrasada' });
  assert.equal(s.files.length, 5); assert.ok(s.plan.nextAt > Date.now()); assert.equal(s.files.filter((f) => f.createdAt > Date.now() - 60_000).length <= 2, true);
  assert.equal(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM export_parts WHERE export_id NOT IN (SELECT id FROM exports)').get().n), 0);
  assert.equal(ok(await owner.put(`${U}/plan`, { every: 'off' })).plan.nextAt, null);
});

test('se a geração falhar, avisa no Início e tenta de novo; as cópias anteriores ficam', async () => {
  ok(await owner.put(`${U}/plan`, { every: 'daily', hour: 6 })); const n = ok(await owner.get(U)).files.length;
  server.db((d) => d.exec('ALTER TABLE export_parts RENAME TO escondida')); setPlan({ nextAt: Date.now() - 1 });
  const p = await until(() => plan().failedAt && plan(), { ms: 25_000, what: 'falha anotada' }); assert.ok(p.nextAt > Date.now() + 50 * 60_000);
  server.db((d) => d.exec('ALTER TABLE escondida RENAME TO export_parts'));
  assert.deepEqual([ok(await owner.get('/api/staff/dashboard')).copy, ok(await owner.get(U)).files.length], [{ failed: true }, n]);
  setPlan({ nextAt: Date.now() - 1 }); await until(() => !plan().failedAt, { ms: 25_000, what: 'nova tentativa' });
});
