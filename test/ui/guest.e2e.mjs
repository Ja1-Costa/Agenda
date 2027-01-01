// Instalação com entrada sem senha para o cliente e Google opcional, em navegador real: marcar, lembrar, ser avisado de um
// cancelamento, bloqueio, acesso em outro aparelho, exclusão dos dados. Uso: node test/ui/guest.e2e.mjs [390|1280]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from '../fake-google.js';
import { ALL_DAY, startServer } from '../helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const W = Number(process.argv[2]) || 390, phone = W < 768, OUT = process.env.UI_OUT || fileURLToPath(new URL(`../../test-results/ui/visitante-${W}/`, import.meta.url));
mkdirSync(OUT, { recursive: true });
const google = await startFakeGoogle(), CODE = 'codigo-de-teste-visitante', S = '/api/staff/';
const server = await startServer({ ...google.env, LOCAL_LOGIN: 'true', OWNER_EMAILS: 'Ja1', FIRST_ACCESS_CODE: CODE, ESTABLISHMENT_NAME: 'Barber Shop' });
const ok = (r) => { if (r.status !== 200) throw new Error(JSON.stringify(r.data)); return r.data; }, api = server.browser(); ok(await api.post(`${S}auth/password`, { code: CODE, password: 'senha do dono' }));
const cat = ok(await api.post(`${S}categories`, { kind: 'service', name: 'Cabelo' })).id, svc = ok(await api.post(`${S}services`, { name: 'Corte', categoryId: cat, price: 50, duration: 30 })).id;
for (const name of ['Rafa Lima', 'Léo Dias']) ok(await api.post(`${S}pros`, { name, hours: ALL_DAY, breaks: [], services: [svc] })); ok(await api.put(`${S}settings`, { whatsapp: '11988880000' }));
for (const [name, price, more] of [['Cafezinho', 5], ['Água', 0], ['Pomada', 39.9, { withBooking: false }]]) ok(await api.post(`${S}products`, { name, price, ...more }));
const browser = await chromium.launch(), problems = []; let n = 0, quiet = false;
const open = async () => {
  const c = await browser.newContext({ viewport: { width: W, height: phone ? 844 : 800 }, isMobile: phone, hasTouch: phone, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await c.route(/^https:\/\/(wa\.me|lh3)/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'externo' }));
  const p = await c.newPage(); p.setDefaultTimeout(8000); p.on('pageerror', (e) => problems.push(`erro JS: ${e.message}`)); p.on('console', (m) => m.type() === 'error' && !quiet && !/INCOMPLETE_CHUNKED/.test(m.text()) && problems.push(`console: ${m.text()} ${m.location().url}`)); return p;
};
const expect = (x, what) => { if (!x) problems.push(what); };
const shot = async (p, name) => {
  await p.waitForTimeout(300);
  for (const theme of ['light', 'dark']) {
    await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme); await p.waitForTimeout(120);
    for (const x of await p.evaluate((w) => { const out = [], over = Math.max(document.documentElement.scrollWidth, innerWidth) - w; if (over > 0) out.push(`rolagem horizontal de ${over}px`); for (const e of document.querySelectorAll('.btn, .input')) { const r = e.getBoundingClientRect(); if (r.width && r.height < 40) out.push(`alvo pequeno: ${e.textContent.trim().slice(0, 30)} ${Math.round(r.height)}px`); if (r.width && r.right > w + 1) out.push(`cortado: ${e.textContent.trim().slice(0, 30)}`); } return out; }, W)) problems.push(`${name} (${theme}): ${x}`);
    await p.screenshot({ path: `${OUT}/${String(++n).padStart(2, '0')}-${name}-${theme}.png` });
  }
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
};
const see = (p, t) => p.locator(`:text("${t}"):visible`).first().waitFor(), go = async (p, path) => { await p.goto(server.base + path); await p.waitForTimeout(300); };
const pick = async (p, nth) => { await go(p, '/'); await go(p, `/#/agendar/${svc}`); await p.waitForSelector('[data-pro=any], .day'); if (await p.locator('[data-pro=any]').isVisible()) await p.click('[data-pro=any]'); await p.click('.day:not(:disabled) >> nth=3'); await p.click(`.time >> nth=${nth}`); await p.click('[data-take]:visible'); };

try {
  const c = await open(); await pick(c, 0); await see(c, 'Continuar com Google'); await see(c, 'Sem senha para lembrar'); await see(c, 'Prefira o WhatsApp'); expect(!await c.locator('dialog [type=password]').count(), 'pede senha para marcar'); await shot(c, 'entrar');
  quiet = true; await c.fill('dialog [name=name]', 'Ana Souza'); await c.fill('dialog [name=contact]', '123'); await c.click('dialog [type=submit]'); await c.waitForSelector('dialog [data-field=contact] .error'); quiet = false;
  await c.fill('dialog [name=contact]', '(11) 95555-1234'); await c.click('dialog [type=submit]'); await c.waitForSelector('#count b'); expect(!await c.locator('[name=phone]').isVisible(), 'pede de novo o contato'); expect(!await c.locator('#order :text("Pomada")').count(), 'oferece produto que só vende no balcão');
  const coffee = c.locator('#order [data-item]', { hasText: 'Cafezinho' }), plus = coffee.locator('[data-step="1"]'); await plus.click(); await plus.click(); await coffee.locator('[data-step="-1"]').click(); await c.click('#order [data-item]:has-text("Água") [data-step="1"]'); await see(c, 'R$\u00a055'); await shot(c, 'confirmar'); await c.reload(); await c.waitForSelector('#count b'); expect((await coffee.locator('output').innerText()) === '1', 'recarregar perdeu o pedido');
  await c.click('[form=confirm]:visible'); await c.waitForSelector('#remind'); await see(c, 'Conectar Google Agenda'); await shot(c, 'para-nao-esquecer');
  const [f] = await Promise.all([c.waitForEvent('download'), c.click('#remind a[href$=".ics"]')]); expect(readFileSync(await f.path(), 'utf8').includes('TRIGGER:-PT2H'), 'arquivo da agenda sem aviso');
  google.answer = { email: 'ana.pessoal@exemplo.com' }; await c.click('#remind [data-connect]'); await c.waitForSelector('[data-cancel]'); await see(c, 'conectad'); await shot(c, 'meus-horarios');
  await c.click('[data-order]'); await c.click('dialog [data-item]:has-text("Água") [data-step="-1"]'); await shot(c, 'alterar-pedido'); await c.click('dialog [type=submit]'); await see(c, 'Pedido salvo'); await c.waitForTimeout(300); expect(!/Água/.test(await c.innerText('#view')), 'água continua no pedido');
  for (const i of [3, 6]) { await pick(c, i); await c.click('[form=confirm]:visible'); await c.waitForSelector('.done-mark'); } expect(!await c.locator('#remind').count(), 'oferece lembrete a quem já conectou'); await see(c, 'com aviso no celular');
  quiet = true; await pick(c, 9); await see(c, 'o máximo por pessoa'); await c.waitForSelector('dialog .btn.wa'); await shot(c, 'limite'); quiet = false; await c.click('dialog [data-close] >> nth=-1');
  const m = await open(); await pick(m, 20); await m.fill('dialog [name=name]', 'Lia'); await m.fill('dialog [name=contact]', 'lia@exemplo.com'); await m.click('dialog [type=submit]'); await m.waitForSelector('[data-give]'); await shot(m, 'sem-whatsapp'); await m.click('[data-give]'); await m.fill('[name=phone]', '11955559999'); await m.click('[form=confirm]:visible'); await m.waitForSelector('.done-mark'); await m.context().close();

  const g = await open(); await go(g, '/admin/'); await g.fill('[name=login]', 'Ja1'); await g.fill('[name=password]', 'senha do dono'); await g.click('[type=submit]'); await g.waitForSelector('.stats');
  await g.waitForSelector('.upcoming .order:has-text("1 Cafezinho")'); await shot(g, 'gestao-inicio-pedido'); await g.click('.upcoming [data-appt] >> nth=0'); await see(g, 'Alterar pedido'); await shot(g, 'gestao-atendimento-pedido');
  await g.click('dialog [data-order]'); await g.click('dialog [data-item]:has-text("Água") [data-step="1"]'); await g.click('dialog [type=submit]'); await g.waitForSelector('.upcoming .order:has-text("1 Cafezinho, 1 Água")');
  await go(g, '/admin/#/agenda'); await g.click('.strip [data-day] >> nth=0'); const b0 = ok(await api.get(`${S}dashboard`)).next[0], dk = new Date(b0.start).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); await g.fill('.pick-date input', dk); await g.waitForSelector(`[data-appt="${b0.id}"] .order`); await shot(g, 'gestao-agenda-pedido'); await g.click('[data-v=week]'); await g.waitForSelector(`[data-appt="${b0.id}"] .order`); await shot(g, 'gestao-semana-pedido');
  await go(g, '/admin/#/inicio'); await g.click('.upcoming [data-appt] >> nth=0'); await g.click('dialog [data-x=cancel]'); await g.fill('dialog [name=reason]', 'O Rafa ficou doente'); await shot(g, 'gestao-cancelar'); await g.click('dialog [data-yes]');
  await g.waitForSelector('dialog #send'); const text = await g.inputValue('dialog [name=text]'); for (const t of ['Oi, Ana!', 'Desculpa pelo desencontro', 'Corte', 'O Rafa ficou doente', '/#/agendar']) expect(text.includes(t), `mensagem sem "${t}"`); await shot(g, 'gestao-desculpas');
  await g.fill('dialog [name=text]', `${text} Abraço!`); const href = await g.getAttribute('#send', 'href'); expect(href.startsWith('https://wa.me/5511955551234?text=') && decodeURIComponent(href).endsWith('Abraço!'), 'link do WhatsApp não leva o texto editado'); await g.click('#send');
  await go(c, '/'); await c.waitForTimeout(200); await c.reload(); await c.waitForSelector('.mine-next'); expect(!await c.locator('[data-lost]').count(), 'aviso de cancelado para quem já tem outro horário do mesmo serviço');
  await go(c, '/#/horarios'); await see(c, 'Cancelado pelo estabelecimento'); await see(c, 'O Rafa ficou doente');

  await go(g, '/admin/#/clientes'); await g.click('a:has-text("Ana Souza")'); await g.waitForSelector('[data-account]'); await g.locator('[data-account]').scrollIntoViewIfNeeded(); await shot(g, 'gestao-ficha');
  await g.click('[data-account] [data-reset]'); const link = await g.innerText('dialog .uri'); await shot(g, 'gestao-link-aparelho'); await g.click('dialog [data-close] >> nth=-1');
  const d = await open(); await d.goto(link); await d.waitForSelector('[data-cancel]'); expect(!d.url().includes('entrar='), 'o código ficou no endereço');
  await g.click('[data-account] [data-block]'); await g.check('dialog [name=cancelUpcoming]'); await shot(g, 'gestao-bloquear'); await g.click('dialog [type=submit]'); await see(g, '2 horários cancelados'); await see(g, 'Liberar agendamento');
  await go(c, '/'); await c.reload(); await c.waitForSelector('[data-lost]'); await shot(c, 'inicio-cancelado'); quiet = true; await pick(c, 12); await see(c, 'Não foi possível agendar'); quiet = false;
  await go(c, '/#/privacidade'); await see(c, 'Para que usamos'); await shot(c, 'privacidade');
  await go(c, '/#/perfil'); await shot(c, 'perfil'); await c.click('#out'); await see(c, 'Sair deste aparelho'); await c.click('dialog [data-close] >> nth=-1'); await c.waitForTimeout(300); await c.click('#erase'); quiet = true; await c.click('dialog [data-yes]'); await c.waitForTimeout(600); if (await c.locator('dialog [data-yes]').count()) await c.click('dialog [data-yes]'); await c.waitForSelector('.hero'); await go(c, '/#/horarios'); await see(c, 'Entre para ver');
  quiet = false; await go(g, '/admin/#/horarios'); await g.waitForSelector('[name=maxUpcoming]'); await g.locator('[name=maxUpcoming]').scrollIntoViewIfNeeded(); await shot(g, 'gestao-limite');
  await g.click('[data-field=requirePhone]'); await g.locator('[data-field=requirePhone]').scrollIntoViewIfNeeded(); await shot(g, 'gestao-exigir'); await g.click('main [type=submit]'); await see(g, 'Horários salvos');
  const q = await open(); await pick(q, 24); await see(q, 'Para que serve?'); expect(!await q.locator(':text("WhatsApp ou e-mail")').count(), 'ainda oferece e-mail'); await shot(q, 'whatsapp-obrigatorio'); await q.fill('dialog [name=name]', 'Téo'); quiet = true; await q.click('dialog [type=submit]'); await q.waitForSelector('dialog [data-field=contact] .error'); quiet = false; await q.fill('dialog [name=contact]', '11955557788'); await q.click('dialog [type=submit]'); await q.click('[form=confirm]:visible'); await q.waitForSelector('.done-mark');
  await go(g, '/admin/#/clientes'); expect(!await g.locator('a:has-text("Ana Souza")').count(), 'cliente excluído continua na lista');
} catch (err) { problems.push(`interrompido: ${err.message.split('\n').slice(0, 3).join(' ')} ${/guest\.e2e\.mjs:(\d+)/.exec(err.stack)?.[1] || ''}`); for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/falha-${++n}.png` }).catch(() => {}); }
await browser.close(); await server.stop().catch((e) => problems.push(e.message)); await google.stop();
console.log(problems.length ? `[${W}] ${problems.length} problema(s):\n${[...new Set(problems)].join('\n')}` : `[${W}] Cliente sem senha: ${n} telas, sem problemas.`); process.exit(problems.length ? 1 : 0);
