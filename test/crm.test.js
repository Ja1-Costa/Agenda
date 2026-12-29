// CRM ponta a ponta: oportunidades, consentimento, WhatsApp manual, link rastreável e lista de espera.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { siteLogin, siteSignup, staffLogin, startServer } from './helpers.js';

let server, owner, rec;
before(async () => {
  server = await startServer();
  owner = await staffLogin(server, 'Marina Prado');
  rec = await staffLogin(server, 'Júlia Reis');
});
after(() => server.stop());

const DAY = 86400_000;
const dayKey = (ms) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

test('oportunidades excluem quem tem horário marcado, quem pediu para não ser contatado e quem não autorizou', async () => {
  const opp = (await owner.get('/api/painel/crm/opportunities?limit=200&includeBlocked=1')).data.items;
  assert.ok(opp.length > 5);
  assert.ok(opp.every((o) => !o.nextBooking), 'nenhuma oportunidade com agendamento futuro');
  const actionable = (await owner.get('/api/painel/crm/opportunities?limit=200')).data.items;
  assert.ok(actionable.every((o) => !o.doNotContact && o.consent !== 'denied'));
  assert.ok(actionable.every((o) => o.consent === 'granted'), 'marketing exige autorização registrada (padrão)');
  const sorted = actionable.filter((o) => o.contact.ok).map((o) => o.score);
  assert.deepEqual(sorted, [...sorted].sort((a, b) => b - a), 'ordenado por prioridade');

  const blocked = opp.find((o) => o.consent === 'unknown');
  if (blocked) {
    const r = await owner.post('/api/painel/crm/contacts', { clientId: blocked.id, reason: 'recovery' });
    assert.equal(r.status, 409);
  }
  const ov = (await owner.get('/api/painel/crm/overview?period=30')).data.metrics;
  assert.ok(ov.potential > 0 && ov.potential !== ov.revenueRealized, 'receita potencial separada do faturamento');
});

test('WhatsApp manual: abrir não marca como enviado; o operador confirma; carência evita repetição', async () => {
  const target = (await rec.get('/api/painel/crm/opportunities?limit=50')).data.items.find((o) => o.contact.ok);
  const prep = await rec.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'recovery' });
  assert.equal(prep.status, 200);
  assert.ok(prep.data.message.includes(target.name.split(' ')[0]));
  const link = prep.data.message.match(/https?:\/\/\S+\?r=([\w-]+)/);
  assert.ok(link, 'mensagem traz o link rastreável');
  assert.ok(!link[0].toLowerCase().includes(target.name.split(' ')[0].toLowerCase()), 'link sem dados pessoais');

  const edited = `${prep.data.message}\n\nAté breve!`;
  const open = await rec.post(`/api/painel/crm/interactions/${prep.data.interactionId}/open`, { message: edited });
  assert.equal(open.data.status, 'whatsapp_opened');
  assert.equal(new URL(open.data.url).hostname, 'wa.me');
  assert.equal(new URL(open.data.url).searchParams.get('text'), edited, 'texto editado vai codificado no link');

  const hist = (await rec.get(`/api/painel/clients/${target.id}`)).data.interactions[0];
  assert.equal(hist.status, 'whatsapp_opened');
  assert.equal(hist.contactedAt, null, 'não registra envio só porque o WhatsApp abriu');
  await rec.patch(`/api/painel/crm/interactions/${prep.data.interactionId}`, { status: 'awaiting', nextContactAt: Date.now() + 3 * DAY, resultNote: 'Vai ver a agenda' });
  const after = (await rec.get(`/api/painel/clients/${target.id}`)).data.interactions[0];
  assert.equal(after.status, 'awaiting');
  assert.ok(after.contactedAt);

  // Carência: novo contato de marketing bloqueado; gerente pode forçar (registrado na auditoria)
  const again = await rec.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'recovery' });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'cooldown');
  assert.equal((await rec.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'recovery', override: true })).status, 409, 'recepção não força');
  assert.equal((await owner.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'recovery', override: true })).status, 200);
});

test('"não contatar" bloqueia qualquer contato', async () => {
  const target = (await owner.get('/api/painel/crm/opportunities?limit=50')).data.items.find((o) => o.contact.ok);
  const prep = await owner.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'recovery' });
  await owner.patch(`/api/painel/crm/interactions/${prep.data.interactionId}`, { status: 'do_not_contact' });
  const c = (await owner.get(`/api/painel/clients/${target.id}`)).data;
  assert.equal(c.doNotContact, true);
  assert.equal((await owner.post('/api/painel/crm/contacts', { clientId: target.id, reason: 'confirmation' })).status, 409);
  assert.equal((await owner.post(`/api/painel/crm/interactions/${prep.data.interactionId}/open`, { message: 'Olá de novo' })).status, 409);
});

test('link rastreável associa a reserva ao contato, sem expor dados pessoais', async () => {
  // Ana (cliente demo vinculada) recebe um contato e agenda pelo link
  const ana = (await owner.get('/api/painel/clients?q=Ana%20Ribeiro')).data.clients[0];
  await owner.patch(`/api/painel/clients/${ana.id}`, { consent: 'granted', doNotContact: false });
  const prep = await owner.post('/api/painel/crm/contacts', { clientId: ana.id, reason: 'reschedule', override: true });
  assert.equal(prep.status, 200, JSON.stringify(prep.data));
  const ref = prep.data.message.match(/\?r=([\w-]+)/)[1];
  const pub = await server.browser().get(`/api/ref?r=${ref}`);
  assert.equal(pub.data.valid, true);
  assert.deepEqual(Object.keys(pub.data).sort(), ['proId', 'serviceId', 'start', 'valid'], 'resposta pública sem dados do cliente');

  const site = await siteLogin(server, 'Ana Ribeiro');
  const av = (await site.get('/api/availability?pro=rafael&service=corte')).data;
  const slot = av.days.flatMap((d) => d.slots).find((s) => s.status === 'free');
  const hold = await site.post('/api/holds', { proId: 'rafael', serviceId: 'corte', start: slot.start, ref });
  const bk = await site.post('/api/bookings', { holdId: hold.data.holdId, phone: '(11) 98123-4567' });
  assert.equal(bk.status, 200);
  const inter = (await owner.get(`/api/painel/clients/${ana.id}`)).data.interactions.find((i) => i.id === prep.data.interactionId);
  assert.equal(inter.status, 'booked');
  assert.equal(inter.bookingId, bk.data.id);
  const ov = (await owner.get('/api/painel/crm/overview?period=30')).data.metrics;
  assert.ok(ov.crmBookings >= 1);
});

test('lista de espera: cancelamento gera oportunidade; reserva continua passando pela trava', async () => {
  const agenda = (await owner.get(`/api/painel/agenda?date=${dayKey(Date.now() + DAY)}&days=5&pro=rafael`)).data;
  const b = agenda.bookings.find((x) => x.status === 'confirmed' && x.start > Date.now() + DAY);
  assert.ok(b, 'precisa de um atendimento futuro na agenda demo');
  const someone = (await owner.get('/api/painel/clients?limit=100&cls=overdue')).data.clients.find((c) => !c.doNotContact && c.consent === 'granted' && !c.nextBooking);
  await owner.post('/api/painel/waitlist', { clientId: someone.id, serviceId: b.serviceId, proId: 'rafael', dateFrom: dayKey(b.start), dateTo: dayKey(b.start), timeFrom: '00:00', timeTo: '23:59' });
  assert.equal((await owner.post(`/api/painel/bookings/${b.id}/cancel`, { reason: 'cliente pediu' })).status, 200);
  const wl = (await owner.get('/api/painel/waitlist')).data;
  const offer = wl.offers.find((o) => o.clientId === someone.id && o.start === b.start);
  assert.ok(offer, 'oportunidade criada para o horário liberado');
  assert.equal(offer.stillFree, true);

  const prep = await owner.post('/api/painel/crm/contacts', { clientId: someone.id, reason: 'slot_freed', offerId: offer.id });
  assert.equal(prep.status, 200);
  const ref = prep.data.message.match(/\?r=([\w-]+)/)[1];
  assert.equal((await server.browser().get(`/api/ref?r=${ref}`)).data.start, b.start, 'link pré-seleciona o horário liberado');

  // Outra pessoa reserva primeiro pelo site: a equipe não consegue sobrepor
  const stranger = await siteSignup(server, 'Cliente Rápido');
  assert.equal((await stranger.post('/api/holds', { proId: 'rafael', serviceId: b.serviceId, start: b.start })).status, 200);
  const r = await owner.post('/api/painel/bookings', { proId: 'rafael', serviceId: b.serviceId, start: b.start, clientId: someone.id, waitlistOfferId: offer.id, channel: 'telefone' });
  assert.equal(r.status, 409, 'nada é confirmado sem disponibilidade');
});

test('reagendamento atômico e bloqueios respeitam a trava; profissional não mexe na agenda do colega', async () => {
  const day = dayKey(Date.now() + 2 * DAY);
  const free = (await owner.get(`/api/painel/slots?pro=leo&service=barba&date=${day}`)).data.slots.filter((x) => x.free);
  const mk = (start, name, phone) => owner.post('/api/painel/bookings', { proId: 'leo', serviceId: 'barba', start, name, phone, channel: 'presencial' }).then((r) => r.data);
  const b1 = await mk(free[0].start, 'Reag Um', '(11) 97777-0001');
  const b2 = await mk(free.at(-1).start, 'Reag Dois', '(11) 97777-0002');
  assert.ok(b1.id && b2.id, 'cria dois atendimentos para o teste');
  const r = await owner.post(`/api/painel/bookings/${b1.id}/reschedule`, { start: b2.start });
  assert.equal(r.status, 409);
  const still = (await owner.get(`/api/painel/agenda?date=${day}&pro=leo`)).data.bookings.find((x) => x.id === b1.id);
  assert.equal(still.start, b1.start, 'nada mudou após o conflito');
  assert.equal((await owner.post('/api/painel/blocks', { proId: 'leo', start: b2.start, end: b2.end, reason: 'teste' })).status, 409, 'bloqueio não atropela atendimento');

  const rafa = await staffLogin(server, 'Rafael Duarte');
  assert.equal((await rafa.post(`/api/painel/bookings/${b1.id}/cancel`, {})).status, 403);
  assert.equal((await rafa.post('/api/painel/blocks', { proId: 'leo', start: b1.start, end: b1.end })).status, 403);
});

test('cadastro manual evita duplicidade pelo telefone normalizado', async () => {
  const a = await rec.post('/api/painel/clients', { name: 'Fulano Teste', phone: '(11) 8888-7777', source: 'telefone' });
  assert.equal(a.status, 200);
  const dup = await rec.post('/api/painel/clients', { name: 'Fulano T.', phone: '+55 11 98888-7777' });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'duplicate');
  assert.equal(dup.data.clientId, a.data.id);
  // Agendamento por telefone com o mesmo número reaproveita o cadastro
  const ag = (await rec.get(`/api/painel/slots?pro=leo&service=barba&date=${dayKey(Date.now() + 3 * DAY)}`)).data;
  const s = ag.slots.find((x) => x.free);
  if (s) {
    const bk = await rec.post('/api/painel/bookings', { proId: 'leo', serviceId: 'barba', start: s.start, name: 'Fulano', phone: '11988887777', channel: 'telefone' });
    assert.equal(bk.status, 200, JSON.stringify(bk.data));
    assert.equal(bk.data.customerId, a.data.id);
  }
});
