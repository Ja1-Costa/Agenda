// Backup só vale se der para restaurar: cada teste termina com o servidor de pé e os dados conferidos.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from './fake-google.js';
import { bookOnSite, enter, laterSlots, linkCalendar, realServer, signedIn } from './helpers.js';

let google, r, server, owner;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
const cli = (...args) => new Promise((res) => { execFile(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../server/backup.js', import.meta.url)), ...args, '--db', server.dbFile], (err, out, fail) => res({ code: err?.code || 0, text: out + fail })); });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
before(async () => { google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r); });
after(async () => { await server.stop(); await google.stop(); });

test('backup com o servidor gravando → perda dos dados → restauração completa', async () => {
  const logo = ok(await owner.post('/api/staff/media', PNG, { headers: { 'Content-Type': 'image/png' } })).id;
  ok(await owner.put('/api/staff/settings', { name: 'Antes do Desastre', brandColor: '#884400', logo, cancelNoticeHours: 7 }));
  const ana = await enter(server, google, 'ana@exemplo.com'), slots = await laterSlots(ana, r.rafa, r.curto, 3);
  await linkCalendar(google, ana, { email: 'ana@exemplo.com' });
  const bk = await bookOnSite(ana, r.rafa, r.curto, slots[0]);
  const file = join(server.dir, 'copia.db');
  const busy = Promise.all(Array.from({ length: 12 }, (_, i) => owner.post('/api/staff/clients', { name: `Durante ${i}` }))); // gravações ao mesmo tempo
  const made = await cli('backup', file);
  assert.equal(made.code, 0, made.text);
  assert.match(made.text, /Backup conferido/);
  await busy;
  assert.equal((await cli('backup', file)).code, 1, 'não sobrescreve um backup existente');

  // O desastre
  ok(await owner.put('/api/staff/settings', { name: 'Tudo Errado', logo: null }));
  server.db((d) => { d.exec('PRAGMA foreign_keys = OFF'); d.exec('DELETE FROM slot_units'); d.exec('DELETE FROM bookings'); d.exec('DELETE FROM media'); });
  const live = await cli('restore', file);
  assert.equal(live.code, 1);
  assert.match(live.text, /Pare o servidor/);
  assert.equal(ok(await owner.get('/api/catalog')).settings.name, 'Tudo Errado', 'recusou sem mexer em nada');

  await server.halt();
  const back = await cli('restore', file);
  assert.equal(back.code, 0, back.text);
  await server.start(server.port);
  const cat = ok(await ana.get('/api/catalog'));
  assert.deepEqual([cat.settings.name, cat.settings.brandColor, cat.settings.logo, cat.settings.cancelNoticeHours], ['Antes do Desastre', '#884400', logo, 7], 'configurações');
  assert.deepEqual((await ana.get(`/media/${logo}`)).buffer, PNG, 'imagem idêntica, byte a byte');
  assert.deepEqual(ok(await ana.get('/api/bookings')).bookings.map((b) => [b.id, b.start, b.price]), [[bk.id, slots[0], 60]], 'agendamento');
  assert.equal(cat.me.calendar.status, 'linked');
  assert.equal((await ana.post('/api/holds', { proId: r.rafa, serviceId: r.curto, start: slots[0] })).status, 409, 'a trava do horário voltou junto');
  assert.ok(await signedIn(owner));
  assert.ok(readdirSync(server.dir).some((f) => /antes-da-restauracao/.test(f)), 'o banco anterior foi guardado');
  const next = await bookOnSite(ana, r.rafa, r.curto, slots[2]); // continua funcionando, inclusive o que depende da chave de cifra
  assert.equal(next.status, 'confirmed');
});

test('backup danificado ou de outra coisa é recusado sem tocar no banco atual', async () => {
  await server.halt();
  const original = readFileSync(server.dbFile);
  const torn = join(server.dir, 'cortado.db'), other = join(server.dir, 'outro.db');
  writeFileSync(torn, readFileSync(join(server.dir, 'copia.db')).subarray(0, 40_000)); writeFileSync(other, 'isto não é um banco');
  for (const f of [torn, other, join(server.dir, 'nao-existe.db')]) assert.equal((await cli('restore', f)).code, 1, f);
  assert.deepEqual(readFileSync(server.dbFile), original);
  await server.start(server.port);
});

test('encerramento brusco: o que foi respondido como confirmado continua lá, e o servidor volta sozinho', async () => {
  const bia = await enter(server, google, 'bia@exemplo.com'), slots = await laterSlots(bia, r.leo, r.curto, 4), done = [];
  const work = (async () => { for (const s of slots.slice(0, 40)) { try { done.push((await bookOnSite(bia, r.leo, r.curto, s)).id); } catch { return; } } })();
  while (done.length < 3) await new Promise((x) => { setTimeout(x, 5); });
  server.run.proc.kill('SIGKILL');
  await server.run.exit; await work;
  assert.ok(existsSync(`${server.dbFile}.pid`), 'sobrou o registro do processo morto');
  const check = await cli('backup', join(server.dir, 'depois-da-queda.db')); // confere a integridade
  assert.equal(check.code, 0, check.text);
  await server.start(server.port);
  const ids = new Set(ok(await bia.get('/api/bookings')).bookings.map((b) => b.id));
  assert.ok(done.length >= 3 && done.every((id) => ids.has(id)));
  assert.deepEqual(server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM slot_units WHERE pro_id = ? AND kind = ?').get(r.leo, 'booking').n), ids.size * 2, 'nem horário sem dono, nem agendamento sem horário');
});

test('desfazer uma restauração: o banco guardado traz também o que só estava no diário', async () => {
  const id = ok(await owner.post('/api/staff/clients', { name: 'Só no Diário' })).id;
  server.run.proc.kill('SIGKILL'); await server.run.exit;
  assert.ok(existsSync(`${server.dbFile}-wal`), 'queda com dados no -wal');
  writeFileSync(`${server.dbFile}.pid`, String(process.pid)); // o número do processo morto foi reaproveitado por outro programa
  assert.equal((await cli('restore', join(server.dir, 'copia.db'))).code, 0);
  const kept = readdirSync(server.dir).filter((f) => /antes-da-restauracao.*\d$/.test(f)).sort().at(-1);
  assert.equal((await cli('restore', join(server.dir, kept))).code, 0);
  assert.ok(!readdirSync(server.dir).some((f) => /restaurando/.test(f)), 'não deixa sobras');
  await server.start(server.port);
  assert.equal(ok(await owner.get(`/api/staff/clients/${id}`)).name, 'Só no Diário');
});
