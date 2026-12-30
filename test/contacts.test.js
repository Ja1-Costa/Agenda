// Carência e contatos comerciais: a regra vale para todos, em todos os caminhos, e o servidor é quem garante.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeGoogle } from './fake-google.js';
import { DAY, dayKey, enter, laterSlots, phone, realServer } from './helpers.js';

let google, r, server, owner, manager, rec, seq = 0;
const ok = (x) => { assert.equal(x.status, 200, JSON.stringify(x.data)); return x.data; };
before(async () => {
  google = await startFakeGoogle(); r = await realServer(google); ({ server, owner } = r);
  for (const [email, role] of [['gerente@exemplo.com', 'manager'], ['recepcao@exemplo.com', 'receptionist']]) ok(await owner.post('/api/staff/access', { email, role }));
  manager = await enter(server, google, 'gerente@exemplo.com', 'staff'); rec = await enter(server, google, 'recepcao@exemplo.com', 'staff');
});
after(async () => { await server.stop(); await google.stop(); });
const client = async (extra = {}) => ok(await owner.post('/api/staff/clients', { name: `Contato ${++seq}`, phone: phone(), consent: 'granted', ...extra })).id;
const prepare = (who, clientId, extra = {}) => who.post('/api/staff/crm/contacts', { clientId, ...extra });
const open = (who, id) => who.post(`/api/staff/crm/contacts/${id}/open`, { message: 'Olá, tudo bem?' });
const result = (who, id, status) => who.patch(`/api/staff/crm/contacts/${id}`, { status });
const state = async (id) => ok(await owner.get(`/api/staff/clients/${id}`)).contact;
/** Faz um contato completo e, se pedido, volta o relógio dele. */
const contacted = async (id, ago = 0, who = rec) => { const p = ok(await prepare(who, id)); ok(await open(who, p.interactionId)); ok(await result(who, p.interactionId, 'contacted')); if (ago) server.db((d) => d.prepare('UPDATE crm_interactions SET contacted_at = contacted_at - ?, opened_at = opened_at - ?, created_at = created_at - ? WHERE id = ?').run(ago, ago, ago, p.interactionId)); return p.interactionId; };
const book = async (clientId, n = 5) => ok(await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start: (await laterSlots(server.browser(), r.rafa, r.curto, n))[0], clientId }));

test('carência: ninguém contata de novo, nem proprietário, com nenhum motivo, serviço, modelo ou parâmetro', async () => {
  const c = await client();
  await contacted(c);
  for (const who of [owner, manager, rec]) for (const extra of [{}, { reason: 'recovery' }, { reason: 'slot_freed' }, { reason: 'reschedule' }, { reason: 'other' }, { serviceId: r.longo }, { override: true }, { force: true, skipCooldown: true, nextContactAt: 1 }]) {
    const x = await prepare(who, c, extra);
    assert.deepEqual([x.status, x.data.code], [409, 'resting'], JSON.stringify(extra));
  }
  const s = await state(c);
  assert.deepEqual([s.ok, s.title, s.daysLeft], [false, 'Cliente contatado recentemente', 7]);
  assert.equal(s.until - s.lastContact, 7 * DAY);
  assert.match(s.why, /Para preservar a confiança.*a partir de \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}.*Contatar no momento certo/);
  assert.ok(!/cooldown|override|erro|409/i.test(s.why + s.title));
});

test('o prazo é exato: um minuto antes não pode, depois pode', async () => {
  const [a, b] = [await client(), await client()];
  await contacted(a, 7 * DAY - 60_000); await contacted(b, 7 * DAY + 60_000);
  assert.deepEqual([(await prepare(owner, a)).status, (await prepare(owner, b)).status], [409, 200]);
  assert.equal((await state(a)).daysLeft, 1);
});

test('sete dias é o mínimo: a configuração amplia, nunca reduz, nem com valor antigo gravado no banco', async () => {
  for (const n of [0, 1, 6, -7, 6.9, '7']) assert.equal((await owner.put('/api/staff/crm/rules', { contactCooldownDays: n })).status, 400, String(n));
  server.db((d) => { const row = JSON.parse(d.prepare("SELECT value FROM settings WHERE key = 'app'").get().value); row.crm = { ...row.crm, contactCooldownDays: 0 }; d.prepare("UPDATE settings SET value = ? WHERE key = 'app'").run(JSON.stringify(row)); });
  assert.equal(ok(await owner.get('/api/staff/crm/templates')).rules.contactCooldownDays, 7);
  const c = await client(); await contacted(c, 10 * DAY);
  ok(await owner.put('/api/staff/crm/rules', { contactCooldownDays: 15 }));
  assert.equal((await prepare(owner, c)).data.code, 'resting', 'ampliar vale também para contatos já feitos');
  ok(await owner.put('/api/staff/crm/rules', { contactCooldownDays: 7 }));
  assert.equal((await prepare(owner, c)).status, 200);
});

test('cadastro repetido com o mesmo número não é atalho, e juntar cadastros leva a carência junto', async () => {
  const tel = phone(), a = await client({ phone: tel }), b = await client({ phone: tel, shared: true });
  await contacted(a);
  assert.equal((await prepare(owner, b)).data.code, 'resting', 'quem recebe a mensagem é a mesma pessoa');
  const c = await client(), d = await client();
  await contacted(c);
  ok(await owner.post(`/api/staff/clients/${d}/merge`, { otherId: c }));
  assert.equal((await prepare(owner, d)).data.code, 'resting');
});

test('um contato registrado não pode ser desfeito para fugir da carência', async () => {
  const c = await client(), id = await contacted(c);
  assert.equal((await result(owner, id, 'not_sent')).status, 409);
  for (const s of ['awaiting', 'interested', 'no_interest']) ok(await result(owner, id, s)); // mudar o resultado pode
  assert.equal((await state(c)).code, 'resting');
  assert.equal((await open(rec, id)).status, 409, 'nem reabrir a mesma mensagem');
});

test('dois operadores ao mesmo tempo: só um prepara, e ninguém passa antes do resultado', async () => {
  const c = await client(), all = await Promise.all([owner, manager, rec].map((w) => prepare(w, c)));
  assert.deepEqual(all.map((x) => x.status).sort(), [200, 409, 409]);
  const i = all.findIndex((x) => x.status === 200), who = [owner, manager, rec][i], other = [owner, manager, rec][(i + 1) % 3], id = all[i].data.interactionId;
  assert.equal(all[(i + 1) % 3].data.code, 'in_progress');
  assert.equal((await open(other, id)).data.code, 'in_progress', 'ninguém abre a conversa preparada por outra pessoa');
  assert.equal((await prepare(who, c)).status, 200, 'quem começou pode recomeçar');
  const mine = ok(await prepare(who, c)).interactionId;
  assert.equal((await open(who, id)).status, 404, 'a versão anterior deixa de valer');
  ok(await open(who, mine));
  const wait = await prepare(other, c);
  assert.deepEqual([wait.data.code, wait.data.interactionId], ['unresolved', mine]);
  assert.equal((await prepare(who, c)).data.code, 'unresolved', 'abrir não prova o envio: falta registrar');
  ok(await result(other, mine, 'not_sent'));
  assert.equal((await prepare(other, c)).status, 200, 'não foi enviada: a pessoa continua disponível');
});

test('preparação esquecida vence em 10 minutos; WhatsApp aberto sem resultado vence com a carência', async () => {
  const c = await client(), p = ok(await prepare(rec, c)).interactionId;
  const back = (id, ms) => server.db((d) => d.prepare('UPDATE crm_interactions SET created_at = created_at - ?, opened_at = opened_at - ? WHERE id = ?').run(ms, ms, id));
  back(p, 11 * 60_000);
  assert.equal((await open(rec, p)).data.code, 'contact_expired');
  const q = ok(await prepare(owner, c)).interactionId; ok(await open(owner, q));
  back(q, 6 * DAY); assert.equal((await prepare(rec, c)).data.code, 'unresolved');
  back(q, 2 * DAY); assert.equal((await prepare(rec, c)).status, 200);
});

test('a situação é conferida de novo ao abrir: recusa ou contato registrado no meio do caminho impedem', async () => {
  const a = await client(), pa = ok(await prepare(rec, a)).interactionId;
  ok(await owner.patch(`/api/staff/clients/${a}`, { consent: 'denied', doNotContact: true }));
  const x = await open(rec, pa);
  assert.deepEqual([x.status, x.data.code, x.data.title], [409, 'blocked', 'Preferência de contato do cliente']);
  assert.match(x.data.error, /não deseja receber contatos.*relação de confiança/);
  const b = await client(), pb = ok(await prepare(rec, b)).interactionId;
  ok(await owner.post('/api/staff/crm/contacts/register', { clientId: b, note: 'Ligou' }));
  assert.equal((await open(rec, pb)).data.code, 'resting');
});

test('recusa não vence com a carência', async () => {
  const c = await client(), id = await contacted(c, 30 * DAY);
  ok(await result(rec, id, 'do_not_contact'));
  server.db((d) => d.prepare('UPDATE crm_interactions SET contacted_at = 1 WHERE client_id = ?').run(c));
  assert.equal((await prepare(owner, c)).data.code, 'blocked');
});

test('lembrete de horário marcado: permitido na carência, mas só com horário de verdade, só com texto de lembrete e uma vez por dia', async () => {
  const c = await client(); await contacted(c);
  assert.equal((await prepare(owner, c, { reason: 'confirmation' })).status, 400, 'sem horário marcado não há o que lembrar');
  const bk = await book(c), other = await client(), theirs = await book(other, 6);
  assert.equal((await prepare(owner, c, { reason: 'confirmation', bookingId: theirs.id })).status, 400, 'horário de outra pessoa não serve');
  const p = ok(await prepare(owner, c, { reason: 'confirmation', bookingId: bk.id }));
  assert.equal(p.operational, true);
  const reasons = server.db((d) => p.templates.map((t) => d.prepare('SELECT reason FROM message_templates WHERE id = ?').get(t.id).reason));
  assert.ok(reasons.length && reasons.every((x) => x === 'confirmation'), 'nenhum modelo de convite é oferecido no lembrete');
  assert.ok(!/\?r=/.test(p.message));
  const before = (await state(c)).until;
  ok(await open(owner, p.interactionId)); ok(await result(owner, p.interactionId, 'contacted'));
  assert.equal((await state(c)).until, before, 'lembrete não reinicia nem encurta a carência');
  assert.equal((await prepare(rec, c, { reason: 'confirmation' })).data.code, 'reminded');
  ok(await owner.post(`/api/staff/bookings/${theirs.id}/cancel`));
  assert.equal((await prepare(owner, other, { reason: 'confirmation' })).status, 400, 'cancelado não tem lembrete');
  assert.equal((await prepare(owner, other)).status, 200, 'e lembrete nenhum bloqueou o convite');
});

/* ── Lista de espera ── */
const freed = async (clientId, n) => {
  const [start] = await laterSlots(server.browser(), r.leo, r.curto, n), date = dayKey(start);
  ok(await owner.post('/api/staff/waitlist', { clientId, serviceId: r.curto, dateFrom: date, dateTo: date }));
  const bk = ok(await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.curto, start, name: `Desiste ${++seq}`, phone: phone() }));
  ok(await owner.post(`/api/staff/bookings/${bk.id}/cancel`));
  return { start, offer: ok(await rec.get('/api/staff/waitlist')).offers.find((o) => o.clientId === clientId && o.start === start) };
};

test('lista de espera: cliente em carência não é abordado por ninguém, nem com horário liberado', async () => {
  const c = await client(); await contacted(c);
  const { offer } = await freed(c, 9);
  assert.deepEqual([offer.contact.ok, offer.contact.code], [false, 'resting'], 'a tela já mostra indisponível');
  for (const who of [owner, manager, rec]) assert.equal((await prepare(who, c, { reason: 'slot_freed', offerId: offer.id })).data.code, 'resting');
  assert.equal((await prepare(owner, c, { reason: 'confirmation', offerId: offer.id })).status, 400);
});

test('lista de espera: cliente elegível, do aviso ao link, e a trava quando outro se antecipa', async () => {
  const c = await client(), { start, offer } = await freed(c, 10);
  assert.equal(offer.contact.ok, true);
  const p = ok(await prepare(rec, c, { reason: 'slot_freed', offerId: offer.id })), token = p.message.match(/\?r=([\w-]+)/)[1];
  ok(await open(rec, p.interactionId));
  const tag = async () => ok(await rec.get('/api/staff/waitlist')).offers.find((o) => o.id === offer.id)?.status;
  assert.equal(await tag(), 'open', 'abrir não é avisar');
  ok(await result(rec, p.interactionId, 'contacted'));
  assert.equal(await tag(), 'contacted');
  const link = ok(await server.browser().get(`/api/ref?r=${token}`));
  assert.deepEqual([link.valid, link.start, link.proId, link.serviceId], [true, start, r.leo, r.curto]);
  const [fast, slow] = [await enter(server, google, 'rapido@exemplo.com'), await enter(server, google, 'avisado@exemplo.com')], take = (b, ref) => b.post('/api/holds', { proId: r.leo, serviceId: r.curto, start, ref });
  const h = ok(await take(fast)); ok(await fast.post('/api/bookings', { holdId: h.holdId, phone: phone() }));
  const late = await take(slow, token);
  assert.equal(late.status, 409, 'o aviso não garante o horário');
  assert.equal((await owner.post('/api/staff/bookings', { proId: r.leo, serviceId: r.curto, start, clientId: c, offerId: offer.id })).status, 409);
  assert.equal(await tag(), undefined, 'a oportunidade some da lista');
});

/* ═════ Achados da revisão adversarial ═════ */
const back = (id, ms) => server.db((d) => d.prepare('UPDATE crm_interactions SET created_at = created_at - ?, opened_at = opened_at - ?, contacted_at = contacted_at - ? WHERE id = ?').run(ms, ms, ms, id));

test('contato aberto há tempo não pode ser reaberto para render uma segunda mensagem', async () => {
  const c = await client(), p = ok(await prepare(rec, c)).interactionId; ok(await open(rec, p));
  const again = ok(await rec.post(`/api/staff/crm/contacts/${p}/open`, { message: 'Texto trocado' }));
  assert.ok(!again.url.includes('trocado'), 'reabrir logo depois repete a mensagem registrada');
  back(p, 11 * 60_000);
  assert.equal((await open(rec, p)).data.code, 'contact_expired');
  back(p, 8 * DAY);
  assert.equal((await open(rec, p)).status, 409);
  const [a, b] = await Promise.all([prepare(owner, c), prepare(manager, c)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409], 'um contato antigo sem resultado não esconde quem está preparando agora');
});

test('a carência acompanha o número: trocar o telefone, juntar ou refazer o cadastro não libera', async () => {
  const x = phone(), a = await client({ phone: x }); await contacted(a);
  ok(await owner.patch(`/api/staff/clients/${a}`, { phone: phone() }));
  assert.equal((await prepare(owner, a)).data.code, 'resting', 'a pessoa continua em carência no número novo');
  assert.equal((await prepare(owner, await client({ phone: x }))).data.code, 'resting', 'e o número antigo também');
  const y = phone(), b = await client({ phone: y }), keep = await client(); await contacted(b);
  ok(await owner.post(`/api/staff/clients/${keep}/merge`, { otherId: b }));
  assert.equal((await prepare(owner, await client({ phone: y }))).data.code, 'resting');
});

test('a recusa acompanha o número, e só sai quando alguém registra que a pessoa mudou de ideia', async () => {
  const x = phone(), a = await client({ phone: x });
  ok(await owner.patch(`/api/staff/clients/${a}`, { consent: 'denied', doNotContact: true }));
  ok(await owner.patch(`/api/staff/clients/${a}`, { phone: null }));
  const b = await client({ phone: x, consent: 'granted' });
  assert.equal((await prepare(owner, b)).data.code, 'blocked');
  assert.equal(ok(await owner.get(`/api/staff/clients/${b}`)).consent, 'denied', 'o cadastro refeito nasce com a recusa, à vista de todos');
  const other = await client(); ok(await owner.patch(`/api/staff/clients/${other}`, { phone: x, shared: true }));
  assert.equal((await prepare(owner, other)).data.code, 'blocked');
  ok(await owner.patch(`/api/staff/clients/${other}`, { phone: phone() }));
  ok(await owner.patch(`/api/staff/clients/${b}`, { consent: 'granted', doNotContact: false }));
  assert.equal((await prepare(owner, b)).status, 200);
  const y = phone(), gone = await client({ phone: y }), keep = await client();
  ok(await owner.patch(`/api/staff/clients/${gone}`, { consent: 'denied', doNotContact: true })); ok(await owner.post(`/api/staff/clients/${keep}/merge`, { otherId: gone }));
  assert.equal((await prepare(owner, await client({ phone: y }))).data.code, 'blocked');
});

test('lembrete não vira atalho: horário cancelado depois de aberto, texto trocado, e marcar e cancelar em sequência', async () => {
  const c = await client(); await contacted(c);
  const bk = await book(c, 8), p = ok(await prepare(owner, c, { reason: 'confirmation', bookingId: bk.id })).interactionId;
  ok(await open(owner, p));
  assert.ok(!ok(await owner.post(`/api/staff/crm/contacts/${p}/open`, { message: 'PROMOCAO 50%' })).url.includes('PROMOCAO'));
  ok(await owner.post(`/api/staff/bookings/${bk.id}/cancel`));
  assert.equal((await owner.post(`/api/staff/crm/contacts/${p}/open`, { message: 'PROMOCAO 50%' })).status, 400);
  await book(c, 9);
  assert.equal((await prepare(rec, c, { reason: 'confirmation' })).data.code, 'reminded', 'o limite é da pessoa, não do horário');
});

test('agendar com uma mensagem só preparada não conta como contato feito', async () => {
  const c = await client(), p = ok(await prepare(owner, c)).interactionId;
  ok(await owner.post('/api/staff/bookings', { proId: r.rafa, serviceId: r.curto, start: (await laterSlots(server.browser(), r.rafa, r.curto, 12))[0], clientId: c, interactionId: p }));
  assert.equal(server.db((d) => d.prepare('SELECT status FROM crm_interactions WHERE id = ?').get(p).status), 'pending');
});
