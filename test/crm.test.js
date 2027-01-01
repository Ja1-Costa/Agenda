// CRM: quem está atrasado para voltar, contato manual pelo WhatsApp, link rastreável e lista de espera.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { bookOnSite, DAY, day, dayKey, demoServer, laterSlots, MIN, OWNER, phone, RECEPTION, siteLogin, staffLogin, visitor } from './helpers.js';

let server, owner, rec, seq = 0;
before(async () => { server = await demoServer(); owner = await staffLogin(server, OWNER); rec = await staffLogin(server, RECEPTION); });
after(() => server.stop());

const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const card = async (id) => ok(await owner.get(`/api/staff/clients/${id}`));
const newClient = async (extra = {}) => ok(await owner.post('/api/staff/clients', { name: `Pessoa Teste ${++seq}`, phone: phone(), consent: 'granted', ...extra })).id;
/** Atendimento gravado direto no banco (a API só aceita os últimos 7 dias). `ago` negativo = futuro. */
const visit = (client, ago, { status = 'completed', service = 'padrao', hour = 10 } = {}) => server.db((d) => {
  const start = +day(-ago) + hour * 3600_000;
  d.prepare("INSERT INTO bookings (id, establishment_id, pro_id, service_id, service_name, customer_id, client_name, start, end, price, status, created_at) VALUES (?, 'est', 'rafael', ?, ?, ?, 'X', ?,?, 60, ?, ?)").run(`b_crm_${++seq}`, service, service, client, start, start + 45 * MIN, status, start - DAY);
});
const inReturns = async (cls, id) => ok(await owner.get(`/api/staff/crm/returns?cls=${cls}&limit=200`)).items.find((c) => c.id === id);

test('exemplo do João: vinha a cada 30 dias, última visita há 38 → 8 dias de atraso', async () => {
  const joao = ok(await owner.get('/api/staff/clients?q=Jo%C3%A3o%20Martins')).clients[0];
  assert.deepEqual([joao.cls, joao.interval, joao.intervalSource, joao.daysSince, joao.daysLate, joao.visits], ['overdue', 30, 'historico', 38, 8, 4]);
  assert.equal(dayKey(joao.nextExpected), dayKey(day(-8)));
  assert.deepEqual([joao.habitualService, joao.habitualPro, joao.contact.ok], ['padrao', 'rafael', true]);
  assert.ok(await inReturns('overdue', joao.id));
  assert.ok(ok(await owner.get('/api/staff/clients?q=joao%20mart')).total === 1, 'busca sem acento encontra');
});

test('sem histórico suficiente vale a frequência do serviço, e isso fica claro', async () => {
  const one = await newClient(); visit(one, 40);
  assert.deepEqual([(await card(one)).interval, (await card(one)).intervalSource, (await card(one)).daysLate], [30, 'servico', 10]);
  const two = await newClient(); visit(two, 50); visit(two, 40); // só um intervalo (10 dias): ainda não é hábito
  assert.deepEqual([(await card(two)).interval, (await card(two)).intervalSource], [30, 'servico']);
  visit(two, 60);
  assert.deepEqual([(await card(two)).interval, (await card(two)).intervalSource], [10, 'historico'], 'com três visitas passa a valer o ritmo da pessoa');
  const none = await newClient();
  assert.deepEqual([(await card(none)).cls, (await card(none)).interval], ['none', null]);
  for (const cls of ['overdue', 'due_soon', 'inactive']) assert.equal(await inReturns(cls, none), undefined);
  const single = await newClient(); visit(single, 80, { service: 'sessao' });
  assert.deepEqual([(await card(single)).cls, (await card(single)).nextExpected], ['new', null], 'serviço sem intervalo não tem retorno periódico');
});

test('cancelado, falta, em aberto e futuro não contam como visita', async () => {
  const c = await newClient();
  for (const ago of [90, 60, 38]) visit(c, ago);
  const before = await card(c);
  visit(c, 20, { status: 'cancelled' }); visit(c, 10, { status: 'no_show' }); visit(c, 5, { status: 'confirmed' });
  const now = await card(c);
  for (const k of ['visits', 'interval', 'lastVisit', 'daysSince', 'daysLate', 'cls']) assert.equal(now[k], before[k], k);
  assert.deepEqual([now.visits, now.cancellations, now.noShows, now.cls], [3, 1, 1, 'overdue']);
  assert.ok(await inReturns('overdue', c));
  visit(c, -3, { status: 'confirmed' });
  assert.notEqual((await card(c)).cls, 'overdue');
  assert.equal(await inReturns('overdue', c), undefined, 'quem já marcou não precisa ser chamado');
  assert.equal((await card(c)).visits, 3);
});

test('lista de retorno: só quem precisa, na ordem certa, com filtros', async () => {
  const all = ok(await owner.get('/api/staff/crm/returns?limit=200'));
  assert.equal(all.cls, 'overdue');
  assert.equal(all.items.length, all.counts.overdue);
  assert.ok(all.items.length > 3 && all.items.every((c) => c.cls === 'overdue' && c.next?.serviceId !== c.returnService && c.daysLate > 0));
  const rank = all.items.map((c) => (c.contact.ok ? (c.contact.warning ? 1 : 0) : 2));
  assert.deepEqual(rank, [...rank].sort(), 'primeiro quem pode ser chamado agora');
  const leo = ok(await owner.get('/api/staff/crm/returns?limit=200&pro=leo')).items;
  assert.ok(leo.every((c) => c.habitualPro === 'leo') && leo.length < all.items.length);
  assert.equal(ok(await owner.get('/api/staff/dashboard')).overdueClients, all.counts.overdue);
});

test('sem autorização não há convite; sem telefone ou com recusa, nenhum contato', async () => {
  const open = (clientId, reason = 'recovery') => rec.post('/api/staff/crm/contacts', { clientId, reason });
  const count = () => server.db((d) => d.prepare('SELECT COUNT(*) AS n FROM crm_interactions').get().n), before = count();
  const unknown = await newClient({ consent: 'unknown' }), denied = await newClient({ consent: 'denied' }), dnc = await newClient({ doNotContact: true }), mute = await newClient({ phone: null });
  for (const id of [unknown, denied, dnc, mute]) visit(id, -4, { status: 'confirmed', hour: 11 });
  for (const [id, code] of [[unknown, 'no_consent'], [denied, 'blocked'], [dnc, 'blocked'], [mute, 'no_phone']]) {
    const r = await open(id);
    assert.deepEqual([r.status, r.data.code], [409, code]);
    assert.equal((await card(id)).contact.code, code);
  }
  assert.equal(count(), before, 'nada foi registrado');
  assert.equal((await open(unknown, 'confirmation')).status, 200, 'lembrete do próprio horário não é convite');
  for (const id of [denied, dnc, mute]) assert.equal((await open(id, 'confirmation')).status, 409);
  assert.equal((await open('naoexiste')).status, 404);
  // O estabelecimento pode mudar a regra, e só a gestão pode
  assert.equal((await rec.put('/api/staff/crm/rules', { requireConsent: false })).status, 403);
  ok(await owner.put('/api/staff/crm/rules', { requireConsent: false }));
  assert.equal((await open(unknown)).status, 200);
  assert.equal((await open(denied)).status, 409, 'a recusa vale sempre');
  ok(await owner.put('/api/staff/crm/rules', { requireConsent: true }));
});

test('abrir o WhatsApp não marca como enviado; quem fez o contato é que registra', async () => {
  const c = await newClient({ name: 'Cláudia Teste', phone: '(11) 97654-3210' }); visit(c, 45);
  const prep = ok(await rec.post('/api/staff/crm/contacts', { clientId: c }));
  assert.ok(prep.message.startsWith('Olá, Cláudia!'));
  assert.ok(!/\[\w+\]|\(\)|undefined|null/.test(prep.message), 'sem variável sobrando');
  assert.equal((await card(c)).contacts.length, 0, 'sugestão não é contato');
  assert.equal((await card(c)).lastContact, null);

  const text = `${prep.message}\nAté breve! 😊 & abraço`;
  const { url } = ok(await rec.post(`/api/staff/crm/contacts/${prep.interactionId}/open`, { message: text }));
  assert.ok(url.startsWith('https://wa.me/5511976543210?text='));
  assert.equal(new URL(url).searchParams.get('text'), text, 'o texto editado vai inteiro no link');
  const row = () => server.db((d) => d.prepare('SELECT status, contacted_at FROM crm_interactions WHERE id = ?').get(prep.interactionId));
  assert.deepEqual({ ...row() }, { status: 'whatsapp_opened', contacted_at: null });
  const contacted = async () => ok(await owner.get('/api/staff/crm/returns')).results.contacted, before = await contacted();
  assert.equal((await card(c)).contacts[0].status, 'whatsapp_opened');

  ok(await rec.patch(`/api/staff/crm/contacts/${prep.interactionId}`, { status: 'contacted', note: 'Vai ver a agenda' }));
  assert.equal(row().status, 'contacted');
  assert.ok(row().contacted_at > 0);
  assert.deepEqual([(await card(c)).contacts[0].note, (await card(c)).contacts[0].by], ['Vai ver a agenda', RECEPTION]);
  assert.equal(await contacted(), before + 1, 'só agora entra no resultado');
  assert.equal((await rec.post('/api/staff/crm/contacts', { clientId: c })).data.code, 'resting', 'a carência começa no registro do contato');
  for (const status of ['pending', 'whatsapp_opened', 'x', null]) assert.equal((await rec.patch(`/api/staff/crm/contacts/${prep.interactionId}`, { status })).status, 400);
  for (const message of ['', null, 'x'.repeat(1600)]) assert.equal((await rec.post(`/api/staff/crm/contacts/${prep.interactionId}/open`, { message })).status, 400);
});

test('"não quer mais mensagens" vale para sempre e em qualquer caminho', async () => {
  const c = await newClient(); visit(c, 45); visit(c, -5, { status: 'confirmed', hour: 12 });
  const a = ok(await owner.post('/api/staff/crm/contacts', { clientId: c })), b = ok(await owner.post('/api/staff/crm/contacts', { clientId: c, reason: 'confirmation' }));
  ok(await owner.patch(`/api/staff/crm/contacts/${a.interactionId}`, { status: 'do_not_contact' }));
  assert.equal((await card(c)).doNotContact, true);
  assert.equal((await owner.post(`/api/staff/crm/contacts/${b.interactionId}/open`, { message: 'Olá de novo' })).status, 409, 'conversa preparada antes também para');
  assert.equal((await owner.post('/api/staff/crm/contacts', { clientId: c, reason: 'confirmation' })).status, 409);
});

test('contato feito por telefone é registrado sem abrir o WhatsApp', async () => {
  const c = await newClient(); visit(c, 45);
  ok(await rec.post('/api/staff/crm/contacts/register', { clientId: c, note: 'Liguei, volta sexta' }));
  assert.deepEqual([(await card(c)).contacts[0].status, (await card(c)).contacts[0].note], ['contacted', 'Liguei, volta sexta']);
  assert.equal((await rec.post('/api/staff/crm/contacts/register', { clientId: 'naoexiste' })).status, 404);
});

test('link rastreável: não identifica a pessoa e liga a reserva ao contato', async () => {
  const ana = ok(await owner.get('/api/staff/clients?q=Ana%20Ribeiro')).clients.find((c) => c.name === 'Ana Ribeiro');
  const prep = ok(await owner.post('/api/staff/crm/contacts', { clientId: ana.id })), link = prep.message.match(/https?:\/\/\S+\/\?r=([\w-]+)/);
  assert.ok(link[0].startsWith(server.base) && !/ana|ribeiro/i.test(link[0]));
  const pub = ok(await server.browser().get(`/api/ref?r=${link[1]}`));
  assert.deepEqual(Object.keys(pub).sort(), ['proId', 'serviceId', 'start', 'valid']);
  assert.deepEqual(ok(await server.browser().get('/api/ref?r=inventado')), { valid: false });
  const site = await siteLogin(server, 'Ana Ribeiro'), [start] = await laterSlots(site, 'rafael', 'padrao');
  const h = ok(await site.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start, ref: link[1] }));
  const bk = ok(await site.post('/api/bookings', { holdId: h.holdId, phone: phone() }));
  assert.equal((await card(ana.id)).contacts.find((i) => i.id === prep.interactionId).status, 'booked');
  const seen = ok(await owner.get(`/api/staff/agenda?date=${dayKey(start)}&pro=rafael`)).bookings.find((b) => b.id === bk.id);
  assert.equal(seen.attributed, true);
  // Outra pessoa usando o mesmo link agenda normalmente, sem contar como retorno da Ana
  server.db((d) => d.prepare('UPDATE crm_interactions SET contacted_at = contacted_at - 700000000 WHERE client_id = ?').run(ana.id)); // passou a carência
  const again = ok(await owner.post('/api/staff/crm/contacts', { clientId: ana.id })), ref = again.message.match(/\?r=([\w-]+)/)[1];
  const friend = await visitor(server, 'Amiga da Ana'), [s2] = await laterSlots(friend, 'rafael', 'padrao', 3);
  const h2 = ok(await friend.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start: s2, ref }));
  ok(await friend.post('/api/bookings', { holdId: h2.holdId, phone: phone() }));
  assert.equal(server.db((d) => d.prepare('SELECT status FROM crm_interactions WHERE id = ?').get(again.interactionId).status), 'pending');
});

test('resultado do CRM: retorno vem de agendamento de verdade feito depois do contato', async () => {
  const c = await newClient(); visit(c, 45);
  const { results: r0 } = ok(await owner.get('/api/staff/crm/returns'));
  const prep = ok(await owner.post('/api/staff/crm/contacts', { clientId: c }));
  ok(await owner.patch(`/api/staff/crm/contacts/${prep.interactionId}`, { status: 'contacted' }));
  const { results: r1 } = ok(await owner.get('/api/staff/crm/returns'));
  assert.deepEqual([r1.contacted - r0.contacted, r1.booked - r0.booked], [1, 0]);
  const [start] = await laterSlots(server.browser(), 'leo', 'padrao', 4);
  const bk = ok(await owner.post('/api/staff/bookings', { proId: 'leo', serviceId: 'padrao', start, clientId: c, interactionId: prep.interactionId }));
  const { results: r2 } = ok(await owner.get('/api/staff/crm/returns'));
  assert.deepEqual([r2.booked - r1.booked, r2.revenue - r1.revenue], [1, 0], 'marcou, mas ainda não é receita');
  ok(await owner.post(`/api/staff/bookings/${bk.id}/cancel`));
  assert.equal(ok(await owner.get('/api/staff/crm/returns')).results.booked, r1.booked, 'cancelou: não conta');
});

test('mensagens e regras: a gestão edita e o próximo contato já usa', async () => {
  const { templates, variables, rules } = ok(await owner.get('/api/staff/crm/templates'));
  assert.ok(variables.primeiro_nome && rules.minVisitsForHabit === 3);
  const t = templates.find((x) => x.reason === 'recovery');
  ok(await owner.put(`/api/staff/crm/templates/${t.id}`, { body: 'Oi [primeiro_nome], a [empresa] sente sua falta! [desconhecida]' }));
  const c = await newClient({ name: 'Rita Moura' }); visit(c, 45);
  assert.equal(ok(await owner.post('/api/staff/crm/contacts', { clientId: c })).message, 'Oi Rita, a Empresa Exemplo sente sua falta! [desconhecida]');
  for (const body of ['', 'oi', null, 'x'.repeat(1100)]) assert.equal((await owner.put(`/api/staff/crm/templates/${t.id}`, { body })).status, 400);
  for (const bad of [{ toleranceDays: -1 }, { toleranceDays: '3' }, { minVisitsForHabit: 1 }, { inactiveDays: 5 }, { requireConsent: 'nao' }]) assert.equal((await owner.put('/api/staff/crm/rules', bad)).status, 400);
  const late = await newClient(); visit(late, 40);
  assert.equal((await card(late)).cls, 'overdue');
  ok(await owner.put('/api/staff/crm/rules', { toleranceDays: 20 }));
  assert.equal((await card(late)).cls, 'due_soon', 'com mais tolerância deixa de ser atraso');
  ok(await owner.put('/api/staff/crm/rules', { toleranceDays: 3 }));
});

/* ── Cadastro de clientes ── */
test('cadastro sem duplicidade: o mesmo telefone em outra grafia é o mesmo cliente', async () => {
  const a = await newClient({ name: 'Fulano Teste', phone: '(11) 8888-7777' });
  const dup = await rec.post('/api/staff/clients', { name: 'Fulano T.', phone: '+55 11 98888-7777' });
  assert.deepEqual([dup.status, dup.data.code, dup.data.clientId], [409, 'duplicate', a]);
  const other = await newClient();
  assert.equal((await rec.patch(`/api/staff/clients/${other}`, { phone: '011 98888-7777' })).status, 409);
  const family = await newClient(); ok(await rec.patch(`/api/staff/clients/${family}`, { phone: '011 98888-7777', shared: true })); ok(await rec.patch(`/api/staff/clients/${family}`, { phone: null }));
  const [start] = await laterSlots(server.browser(), 'leo', 'manutencao', 5);
  const bk = ok(await rec.post('/api/staff/bookings', { proId: 'leo', serviceId: 'manutencao', start, name: 'Fulano', phone: '11988887777', channel: 'telefone' }));
  assert.equal(bk.customerId, a, 'agendamento por telefone reaproveita o cadastro');
  ok(await rec.patch(`/api/staff/clients/${a}`, { notes: 'Alérgico a mentol', email: 'fulano@exemplo.com' }));
  assert.deepEqual([(await card(a)).notes, (await card(a)).phone, (await card(a)).history[0].id], ['Alérgico a mentol', '(11) 98888-7777', bk.id]);
  for (const bad of [{ name: '' }, { name: null }, { phone: '123' }, { email: 'x' }, { consent: 'sim' }, { doNotContact: 'x' }]) assert.equal((await rec.patch(`/api/staff/clients/${a}`, bad)).status, 400, JSON.stringify(bad));
});

test('reserva do site com telefone já cadastrado: ninguém é associado sozinho; a gestão junta e nada se perde', async () => {
  const tel = phone(), id = await newClient({ name: 'Conhecido da Casa', phone: tel }), b = await visitor(server, 'Conhecido');
  visit(id, 40);
  const [start] = await laterSlots(b, 'rafael', 'manutencao', 6);
  const bk = await bookOnSite(b, 'rafael', 'manutencao', start, { phone: tel, consent: true });
  assert.ok(!(await card(id)).history.some((h) => h.id === bk.id), 'telefone digitado não é prova de identidade');
  const [dup] = (await card(id)).duplicates;
  assert.deepEqual([dup.name, dup.hasAccount, dup.bookings], ['Conhecido', true, 1]);
  assert.equal((await rec.post(`/api/staff/clients/${id}/merge`, { otherId: dup.id })).status, 403, 'juntar cadastros é de quem administra');
  ok(await owner.post(`/api/staff/clients/${id}/merge`, { otherId: dup.id }));
  const c = await card(id);
  assert.deepEqual([c.history.length, c.history.some((h) => h.id === bk.id), c.visits, c.consent, c.name, c.duplicates.length], [2, true, 1, 'granted', 'Conhecido da Casa', 0]);
  assert.equal((await rec.get(`/api/staff/clients/${dup.id}`)).status, 404);
  assert.equal(ok(await b.get('/api/bookings')).bookings.length, 1, 'no aplicativo a pessoa vê só o que ela mesma marcou');
});

test('número compartilhado: marcar como pessoas diferentes, juntar sem perder a recusa, e nunca juntar duas contas', async () => {
  const tel = phone(), mae = await newClient({ name: 'Rosa Mãe', phone: tel });
  assert.equal((await rec.post('/api/staff/clients', { name: 'Caio Filho', phone: tel })).data.code, 'duplicate');
  const caio = ok(await rec.post('/api/staff/clients', { name: 'Caio Filho', phone: tel, shared: true })).id;
  const start = (await laterSlots(server.browser(), 'leo', 'manutencao', 7)), book = (body) => rec.post('/api/staff/bookings', { proId: 'leo', serviceId: 'manutencao', phone: tel, channel: 'telefone', ...body });
  const ask = await book({ start: start[0], name: 'Pedro Outro' });
  assert.deepEqual([ask.status, ask.data.code, ask.data.clients.map((x) => x.id).sort()], [409, 'phone_exists', [mae, caio].sort()], 'nome diferente: pergunta em vez de escolher');
  assert.equal(ok(await book({ start: start[0], name: 'Caio' })).customerId, caio);
  assert.ok(![mae, caio].includes(ok(await book({ start: start[1], name: 'Pedro Outro', newClient: true })).customerId));
  const count = async () => ok(await owner.get('/api/staff/clients/duplicates')).pairs.filter((p) => p.clients.some((c) => [mae, caio].includes(c.id))).length;
  assert.equal(await count(), 3);
  ok(await owner.post(`/api/staff/clients/${mae}/distinct`, { otherId: caio }));
  assert.equal(await count(), 2, 'conferido, não pergunta de novo');
  ok(await rec.patch(`/api/staff/clients/${caio}`, { consent: 'denied', doNotContact: true }));
  assert.equal((await card(mae)).contact.code, 'blocked', 'o número é o mesmo: quem recebe a mensagem já recusou');
  ok(await owner.post(`/api/staff/clients/${mae}/merge`, { otherId: caio }));
  assert.deepEqual([(await card(mae)).consent, (await card(mae)).doNotContact], ['denied', true], 'a recusa prevalece');
  const [x, y] = [await visitor(server, 'Conta Um'), await visitor(server, 'Conta Dois')];
  const other = phone(), free = await laterSlots(x, 'rafael', 'rapido', 8), b1 = await bookOnSite(x, 'rafael', 'rapido', free[0], { phone: other }), b2 = await bookOnSite(y, 'rafael', 'rapido', free[1], { phone: other });
  const [c1, c2] = [b1, b2].map((b) => server.db((d) => d.prepare('SELECT customer_id AS c FROM bookings WHERE id = ?').get(b.id).c));
  assert.equal((await owner.post(`/api/staff/clients/${c1}/merge`, { otherId: c2 })).data.code, 'two_accounts');
});

/* ── Lista de espera ── */
test('lista de espera: horário liberado aponta os clientes compatíveis, e a reserva continua passando pela trava', async () => {
  const [start] = await laterSlots(server.browser(), 'rafael', 'padrao', 7), date = dayKey(start);
  const bk = ok(await rec.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start, name: 'Vai Cancelar', phone: phone() }));
  const wait = async (extra = {}) => { const clientId = await newClient(); ok(await rec.post('/api/staff/waitlist', { clientId, serviceId: 'padrao', dateFrom: date, dateTo: date, ...extra })); return clientId; };
  const yes = await wait({ proId: 'rafael' }), any = await wait({ serviceId: 'rapido' });
  const no = [await wait({ proId: 'leo' }), await wait({ dateFrom: dayKey(day(20)), dateTo: dayKey(day(21)) }), await wait({ timeFrom: '00:00', timeTo: '00:15' }), await wait({ serviceId: 'completo' }).then(() => null), await wait({ serviceId: 'sessao' })].filter(Boolean);
  const cancel = ok(await rec.post(`/api/staff/bookings/${bk.id}/cancel`, { reason: 'Cliente pediu' }));
  assert.ok(cancel.waiting >= 2);
  const offers = async () => ok(await rec.get('/api/staff/waitlist')).offers.filter((o) => o.start === start);
  const got = new Set((await offers()).map((o) => o.clientId));
  assert.ok(got.has(yes) && got.has(any) && no.every((id) => !got.has(id)));

  const offer = (await offers()).find((o) => o.clientId === yes);
  const prep = ok(await rec.post('/api/staff/crm/contacts', { clientId: yes, reason: 'slot_freed', offerId: offer.id }));
  assert.equal(ok(await server.browser().get(`/api/ref?r=${prep.message.match(/\?r=([\w-]+)/)[1]}`)).start, start, 'o link já leva ao horário liberado');
  const fast = await visitor(server, 'Cliente Rápido');
  const h = ok(await fast.post('/api/holds', { proId: 'rafael', serviceId: 'padrao', start }));
  assert.equal((await offers()).length, 0, 'horário em reserva some da lista de oportunidades');
  const book = () => rec.post('/api/staff/bookings', { proId: 'rafael', serviceId: 'padrao', start, clientId: yes, offerId: offer.id });
  assert.equal((await book()).status, 409);
  await fast.del(`/api/holds/${h.holdId}`);
  assert.equal((await book()).status, 200);
  assert.equal((await offers()).length, 0);
});

test('cliente entra na lista pelo site; pedido repetido não duplica; dados inválidos são recusados', async () => {
  const b = await visitor(server, 'Na Espera'), tel = phone(), ask = { serviceId: 'padrao', dateFrom: dayKey(day(3)), dateTo: dayKey(day(5)), phone: tel };
  assert.ok(ok(await b.post('/api/waitlist', ask)).id);
  assert.equal(ok(await b.post('/api/waitlist', ask)).repeated, true);
  const entries = ok(await rec.get('/api/staff/waitlist')).entries.filter((e) => e.clientName === 'Na Espera');
  assert.equal(entries.length, 1);
  for (const bad of [{ dateTo: dayKey(day(1)) }, { dateFrom: dayKey(day(-9)), dateTo: dayKey(day(-8)) }, { dateFrom: '2027-02-30' }, { timeFrom: '25:00' }, { phone: '1' }]) assert.equal((await b.post('/api/waitlist', { ...ask, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await b.post('/api/waitlist', { ...ask, serviceId: 'naoexiste' })).status, 409);
  ok(await rec.del(`/api/staff/waitlist/${entries[0].id}`));
  assert.equal(ok(await rec.get('/api/staff/waitlist')).entries.filter((e) => e.clientName === 'Na Espera').length, 0);
  assert.equal((await rec.del('/api/staff/waitlist/naoexiste')).status, 404);
});
