// Pedido junto com o horário: quem pode pedir o quê, preço combinado, quem vê, e o que ele não pode mudar (faturamento e comissão).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { enter, laterSlots, linkCalendar, realServer, until } from './helpers.js';

let google, server, owner, r, cafe, pomada; const S = '/api/staff/', ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r);
  cafe = ok(await owner.post(`${S}products`, { name: 'Cafezinho', price: 5 })).id; pomada = ok(await owner.post(`${S}products`, { name: 'Pomada', price: 40, withBooking: false })).id;
});
after(async () => { await server.stop(); await google.stop(); });
const line = (id, qty = 1, price = 5) => ({ id, qty, price }), order = (b) => b.items.map((i) => [i.name, i.qty, i.price]);
const hold = async (b, pro = r.rafa) => ok(await b.post('/api/holds', { proId: pro, serviceId: r.curto, start: (await laterSlots(b, pro, r.curto, 3))[0] })).holdId;

test('marca com pedido; o que não pode ser pedido ou mudou de preço é recusado sem perder a reserva', async () => {
  const a = await enter(server, google, 'ana@exemplo.com'), h = await hold(a), go = (items) => a.post('/api/bookings', { holdId: h, items });
  for (const bad of ['x', [line(cafe, 0)], [line(cafe, 11)], [line(cafe, 1.5)], [line(cafe), line(cafe)], [{ id: cafe, qty: 1 }], [null], Array(21).fill(line(cafe))]) assert.equal((await go(bad)).status, 400, JSON.stringify(bad));
  for (const bad of [[line(pomada, 1, 40)], [line(cafe, 1, 1)], [line('pr_nada')]]) assert.deepEqual([(await go(bad)).data.code, server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM holds WHERE id = ?').get(h).n)], ['order_changed', 1]);
  const b = ok(await go([line(cafe, 2)])); assert.deepEqual(order(b), [['Cafezinho', 2, 5]]); assert.equal(b.price, 60, 'o valor do serviço não muda');
  assert.deepEqual(order(ok(await go([line(cafe, 2)]))), [['Cafezinho', 2, 5]], 'confirmar de novo não duplica');
  assert.deepEqual(order(ok(await a.get('/api/bookings')).bookings[0]), [['Cafezinho', 2, 5]]); assert.deepEqual(order(ok(await owner.get(`${S}dashboard`)).next.find((x) => x.id === b.id)), [['Cafezinho', 2, 5]]);
});

test('alterar: o cliente muda o dele, mantém o preço combinado; outra pessoa não; remarcar leva o pedido junto', async () => {
  const a = await enter(server, google, 'bia@exemplo.com'), x = await enter(server, google, 'caio@exemplo.com'), b = ok(await a.post('/api/bookings', { holdId: await hold(a), items: [line(cafe)] })), put = (w, items) => w.put(`/api/bookings/${b.id}/order`, { items });
  ok(await owner.patch(`${S}products/${cafe}`, { price: 7 })); assert.deepEqual(ok(await put(a, [line(cafe, 3, 5)])).items.map((i) => [i.qty, i.price]), [[3, 5]]);
  ok(await owner.patch(`${S}products/${cafe}`, { withBooking: false })); assert.equal(ok(await put(a, [line(cafe, 1, 5)])).items[0].qty, 1, 'já estava pedido');
  assert.equal((await put(x, [])).status, 404); ok(await owner.patch(`${S}products/${cafe}`, { price: 5, withBooking: true }));
  const h = ok(await a.post('/api/holds', { proId: r.leo, serviceId: r.curto, start: (await laterSlots(a, r.leo, r.curto, 4))[2], rescheduleOf: b.id })); assert.equal(order(ok(await a.post('/api/bookings', { holdId: h.holdId })))[0][1], 1);
  assert.deepEqual(ok(await put(a, [])).items, []); ok(await a.del(`/api/bookings/${b.id}`)); assert.equal((await put(a, [line(cafe)])).status, 404);
});

test('colaborador vê e altera só na agenda dele; o pedido vai para o Google dele; faturamento e comissão não mudam', async () => {
  const rafa = await enter(server, google, 'rafa@exemplo.com', 'staff'), leo = await enter(server, google, 'leo@exemplo.com', 'staff'); await linkCalendar(google, rafa, { email: 'rafa@exemplo.com', area: 'staff' });
  const a = await enter(server, google, 'duda@exemplo.com'), b = ok(await a.post('/api/bookings', { holdId: await hold(a), items: [line(cafe)] })), ev = () => google.events('rafa@exemplo.com').find((e) => e.extendedProperties?.private?.bookingId === b.id)?.description || '';
  await until(() => /Pedido: 1 Cafezinho/.test(ev()), { what: 'pedido no Google' }); ok(await rafa.put(`${S}bookings/${b.id}/order`, { items: [line(cafe, 2)] })); await until(() => /Pedido: 2 Cafezinho/.test(ev()), { what: 'pedido alterado no Google' });
  assert.equal((await leo.put(`${S}bookings/${b.id}/order`, { items: [] })).status, 403);
  server.db((d) => d.prepare('UPDATE bookings SET start = ?, end = ? WHERE id = ?').run(Date.now() - 3600_000, Date.now() - 1800_000, b.id)); const was = ok(await owner.get(`${S}finance`)).realized; ok(await rafa.patch(`${S}bookings/${b.id}`, { status: 'completed' })); const f = ok(await owner.get(`${S}finance`));
  assert.deepEqual([f.realized - was, server.db((d) => d.prepare('SELECT commission_value AS c FROM bookings WHERE id = ?').get(b.id).c)], [60, 30]);
});
