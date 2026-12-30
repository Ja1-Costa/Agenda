// Ciclo completo de um estabelecimento REAL, do banco vazio ao faturamento, só pela interface e em navegador real:
// a proprietária entra com Google (servidor OAuth falso), cadastra tudo na Gestão, muda a identidade; o cliente vê no
// aplicativo de Agendamento, agenda e conecta o Google Agenda; a Gestão recebe, conclui e confere financeiro e CRM.
// Uso: node test/ui/first-day.e2e.mjs [390|1280]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from '../fake-google.js';
import { startServer } from '../helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const require = createRequire(import.meta.url), { deflateSync, crc32 } = require('node:zlib');
const W = Number(process.argv[2]) || 390, phone = W < 768, H = phone ? 844 : 800;
const OUT = fileURLToPath(new URL(`../../test-results/ui/ciclo-${W}/`, import.meta.url));
mkdirSync(OUT, { recursive: true });
const google = await startFakeGoogle(), env = { ...google.env, OWNER_EMAILS: 'dona@exemplo.com', ESTABLISHMENT_NAME: 'Estabelecimento novo' };
const server = await startServer(() => env); // env é relido a cada reinício: é assim que o relógio avança
const browser = await chromium.launch(), problems = [];
let n = 0, page, shift = 0;

function png([r, g, b], w = 96, h = 96) {
  const raw = Buffer.alloc((w * 3 + 1) * h), part = (t, d) => { const x = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(d.length + 12); o.writeUInt32BE(d.length); x.copy(o, 4); o.writeUInt32BE(crc32(x), d.length + 8); return o; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', deflateSync(raw)), part('IEND', Buffer.alloc(0))]) };
}
const open = async () => {
  const c = await browser.newContext({ viewport: { width: W, height: H }, isMobile: phone, hasTouch: phone, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await c.route(/^https:\/\/lh3\./, (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  if (shift) await c.addInitScript((ms) => { const R = Date; globalThis.Date = class extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + ms); } static now() { return R.now() + ms; } }; }, shift);
  const p = await c.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => problems.push(`erro JS: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && !/ERR_CONNECTION_REFUSED|INCOMPLETE_CHUNKED/.test(m.text()) && problems.push(`console: ${m.text()} ${m.location().url}`));
  return p;
};
const see = (t) => page.locator(`:text("${t}"):visible`).first().waitFor();
const expect = (ok, what) => { if (!ok) problems.push(what); };
const shot = async (name) => {
  await page.waitForTimeout(250);
  const over = await page.evaluate((w) => Math.max(document.documentElement.scrollWidth, innerWidth) - w, W);
  expect(over <= 0, `${name}: rolagem horizontal de ${over}px`);
  await page.screenshot({ path: `${OUT}${String(++n).padStart(2, '0')}-${name}.png` });
};
const go = async (path) => { await page.goto(server.base + path); await page.waitForTimeout(350); };
const signIn = async (who) => { google.answer = who; await page.click('a[href^="/auth/google"]:visible'); };

try {
  /* 1. Banco vazio */
  const admin = page = await open();
  await go('/'); await see('ainda não foram publicados'); expect(!await page.locator('.cta').count(), 'botão de agendar sem ter serviço'); await shot('agendamento-vazio');
  await go('/admin/'); await shot('gestao-entrar');
  await signIn({ email: 'dona@exemplo.com', cancel: true }); await see('Login cancelado');
  await signIn({ email: 'intruso@exemplo.com' }); await see('não tem acesso'); await shot('gestao-sem-acesso');
  await signIn({ email: 'dona@exemplo.com', name: 'Dona Silva' }); await page.waitForSelector('.stats'); await see('Configuração inicial'); await see('Ainda não dá para agendar'); await shot('gestao-inicio-vazio');
  for (const r of ['agenda', 'crm', 'crm/espera', 'financeiro', 'comissoes', 'clientes', 'servicos', 'produtos', 'colaboradores', 'categorias']) { await go(`/admin/#/${r}`); expect((await page.innerText('#view')).trim().length > 20, `${r}: tela vazia sem explicação`); await shot(`vazio-${r.replace('/', '-')}`); }

  /* 2. Cadastros, só pela interface */
  for (const [kind, name] of [['service', 'Consultas'], ['service', 'Acompanhamento'], ['product', 'Loja']]) { await go('/admin/#/categorias'); await page.click(`button[data-k=${kind}]:has-text("Nova")`); await page.fill('dialog [name=name]', name); await page.click('dialog [type=submit]'); await page.locator(`#cats li:has-text("${name}")`).waitFor(); }
  for (const [name, cat, price, dur, back] of [['Primeira consulta', 'Consultas', '120,50', '30', ''], ['Retorno', 'Acompanhamento', '80', '45', '20']]) {
    await go('/admin/#/servicos'); await page.click('#new'); await page.fill('dialog [name=name]', name); await page.selectOption('dialog [name=categoryId]', { label: cat }); await page.fill('dialog [name=price]', price); await page.selectOption('dialog [name=duration]', dur); await page.fill('dialog [name=expectedDays]', back);
    await page.click('dialog [type=submit]'); await page.locator(`#list li:has-text("${name}")`).waitFor();
  }
  await shot('servicos');
  await go('/admin/#/produtos'); await page.click('#new'); await page.setInputFiles('dialog input[type=file]', png([200, 120, 60])); await see('Imagem enviada'); await page.fill('dialog [name=name]', 'Caderno'); await page.selectOption('dialog [name=categoryId]', { label: 'Loja' }); await page.fill('dialog [name=price]', '25'); await page.fill('dialog [name=description]', 'Capa dura'); await page.click('dialog [type=submit]'); await page.locator('#list li:has-text("Caderno") img').waitFor(); await shot('produtos');
  for (const [name, title, email, pct, only] of [['Zeca Lima', 'Atendimento', 'zeca@exemplo.com', '40', null], ['Nina Reis', 'Acompanhamento', '', '', 'Retorno']]) {
    await go('/admin/#/colaboradores/novo'); await page.waitForSelector('[name=name]'); await page.setInputFiles('main input[type=file]', png([60, 120, 160])); await see('Imagem enviada'); await page.fill('[name=name]', name); await page.fill('[name=title]', title); await page.fill('[name=bio]', 'Apresentação curta.'); await page.fill('[name=email]', email); await page.fill('[name=commission]', pct);
    for (const l of await page.locator('[data-field=services] label').all()) { const want = !only || (await l.innerText()).includes(only); await l.locator('input').setChecked(want); }
    for (const l of await page.locator('.hours-edit .line').all()) { await l.locator('input').check(); await l.locator('select').nth(0).selectOption('08:00'); await l.locator('select').nth(1).selectOption('20:00'); }
    await page.click('main [type=submit]'); await page.locator(`#list li:has-text("${name}") img`).waitFor();
  }
  await shot('colaboradores');

  await go('/admin/#/horarios'); await page.fill('[name=cancelNoticeHours]', '1'); await page.click('main [type=submit]'); await see('Horários salvos');
  await go('/admin/#/inicio'); await see('já conseguem agendar'); await shot('gestao-configuracao-quase-pronta');

  /* 3. Identidade: nome, cor, logotipo, capa, textos e contato */
  await go('/admin/#/identidade'); await page.fill('[name=name]', 'Clínica Horizonte');
  await page.locator('input[type=file]').nth(0).setInputFiles(png([20, 90, 160])); await see('Imagem enviada'); await page.waitForTimeout(300); await page.locator('input[type=file]').nth(1).setInputFiles(png([90, 160, 200], 640, 360)); await page.waitForTimeout(600);
  await page.evaluate(() => { const i = document.querySelector('[name=brandColor]'); i.value = '#7a1f5c'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.fill('[name=headline]', 'Cuidado com hora marcada'); await page.fill('[name=about]', 'Atendimento individual.'); await page.fill('[name=whatsapp]', '11911112222'); await page.fill('[name=address]', 'Rua das Flores, 10'); await page.fill('[name=city]', 'Campinas, SP');
  expect((await page.locator('.preview').innerText()).includes('Cuidado com hora marcada') && await page.locator('.preview .art img').count() === 2, 'a prévia não mostrou as mudanças antes de salvar'); expect((await (await page.context().request.get(`${server.base}/api/catalog`)).json()).settings.name !== 'Clínica Horizonte', 'a prévia mudou o aplicativo do cliente antes de salvar'); await page.click('main [type=submit]'); await see('Identidade salva'); await shot('identidade');
  await go('/admin/#/inicio'); await page.waitForSelector('.stats'); expect(!await page.locator('text=Configuração inicial').count(), 'configuração inicial não sumiu');

  /* 4. O aplicativo de Agendamento reflete tudo */
  const client = page = await open();
  await go('/'); await page.waitForSelector('.hero'); const home = (await page.innerText('body')).replace(/\u00a0/g, ' ');
  for (const t of ['Clínica Horizonte', 'Cuidado com hora marcada', 'Atendimento individual.', 'Consultas', 'Primeira consulta', 'R$ 120,50', '30 min', 'Acompanhamento', 'Retorno', 'R$ 80', 'Zeca Lima', 'Nina Reis', 'Caderno', 'Capa dura', 'R$ 25', '(11) 91111-2222', 'Rua das Flores, 10, Campinas, SP']) expect(home.includes(t), `não refletiu no agendamento: ${t}`);
  expect(!/Estabelecimento novo|Empresa Exemplo/.test(home), 'nome antigo ainda aparece');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()) === '#7a1f5c', 'a cor da empresa não mudou');
  expect((await page.title()).includes('Clínica Horizonte'), 'título da aba');
  expect((await (await page.context().request.get(`${server.base}/manifest-site.webmanifest`)).json()).name === 'Clínica Horizonte', 'nome no aplicativo instalado');
  for (const i of await page.locator('img[src*="/media/"]:visible').all()) await i.scrollIntoViewIfNeeded(); // fotos carregam conforme aparecem
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => [...document.images].filter((i) => i.src.includes('/media/') && i.offsetParent).every((i) => i.complete && i.naturalWidth > 0)) && await page.locator('img[src*="/media/"]').count() >= 5, 'logotipo, capa ou fotos não carregaram'); await page.evaluate(() => scrollTo(0, 0)); await shot('agendamento-com-identidade');
  const logo = await page.locator('.id img:visible, .top .brand img:visible').first().boundingBox(), brand = await page.locator('.id > span:visible, .top .brand > span:last-child:visible').first().boundingBox();
  expect(logo.width === logo.height && logo.width <= 48 && brand.height <= 32, `logotipo ou nome deformado: ${JSON.stringify([logo, brand])}`);

  /* 5. Agendamento do cliente, com login só na confirmação */
  await page.click('[data-service]:has-text("Retorno")'); await page.locator('[data-pro=any]').waitFor(); await page.click('[data-pro]:has-text("Zeca")'); await page.click('.day:not(:disabled) >> nth=1'); await page.click('.time >> nth=2'); let when = Number(await page.getAttribute('.time[aria-pressed=true]', 'data-start'));
  await page.click('[data-take]:visible'); await shot('agendamento-entrar'); await signIn({ email: 'cliente@exemplo.com', name: 'Cliente Real' }); await page.waitForSelector('#count b'); // voltou do Google no mesmo ponto
  await page.fill('[name=phone]', '11988887777'); await page.check('[name=consent]'); await page.click('[form=confirm]:visible'); await page.waitForSelector('.done-mark'); await shot('agendamento-confirmado');
  await go('/#/perfil'); await page.waitForSelector('[data-connect]'); google.answer = { email: 'cliente@exemplo.com', calendar: false }; await page.click('[data-connect]'); await see('a agenda não foi autorizada'); expect(await page.locator('#out').count(), 'recusar a agenda desconectou o cliente');
  google.answer = { email: 'cliente@exemplo.com' }; await page.click('[data-connect]'); await see('Google Agenda conectado');
  for (let i = 0; i < 40 && !google.events('cliente@exemplo.com').length; i++) await page.waitForTimeout(100);
  expect(google.events('cliente@exemplo.com').length === 1, 'o horário marcado não chegou ao Google Agenda');

  // O cadastro muda depois de vendido; a remarcação mantém o combinado (R$ 80, 45 min)
  page = admin; const setService = async (price, dur) => { await go('/admin/#/servicos'); await page.click('#list [data-id]:has-text("Retorno")'); await page.fill('dialog [name=price]', price); await page.selectOption('dialog [name=duration]', dur); await page.click('dialog [type=submit]'); await see('Serviço salvo'); };
  await setService('150', '90');
  page = client; await go('/#/horarios'); await page.reload(); await page.click('[data-move]'); await see('Escolha o novo horário'); await page.click('.day:not(:disabled):not([aria-pressed=true]) >> nth=2'); await page.click('.time >> nth=3'); when = Number(await page.getAttribute('.time[aria-pressed=true]', 'data-start'));
  const resume = (await page.locator(phone ? '#bar' : '#side').innerText()).replace(/\u00a0/g, ' '); expect(/R\$ 80/.test(resume) && /45 min/.test(resume), `resumo da remarcação: ${resume}`); await shot('agendamento-remarcar');
  await page.click('[data-take]:visible'); await page.waitForSelector('#count b'); await page.click('[form=confirm]:visible'); await see('Horário remarcado');
  expect(JSON.stringify(server.db((d) => d.prepare("SELECT price, (end - start) / 60000 AS min FROM bookings WHERE status = 'confirmed'").all())) === '[{"price":80,"min":45}]', 'a remarcação mudou o combinado');
  page = admin; await setService('80', '45');

  /* 6. Apareceu na Gestão, para a proprietária e para o colaborador */
  page = admin; await go('/admin/#/inicio'); await page.locator('[data-appt]:has-text("Cliente Real")').waitFor(); await go('/admin/#/financeiro'); await page.waitForSelector('.stat'); await shot('gestao-previsto');
  const amounts = async () => (await page.locator('.stats').first().innerText()).replace(/\s+/g, ' ');
  const month = (ms) => new Date(ms).getMonth(); if (month(when) !== month(Date.now())) { await page.click('[data-go="1"]'); await page.waitForTimeout(400); }
  expect(/realizados R\$ 0 .*Previsto R\$ 80/.test(await amounts()), `antes de atender: ${await amounts()}`);
  const zeca = page = await open(); await go('/admin/'); await signIn({ email: 'zeca@exemplo.com', name: 'Zeca Lima' }); await page.locator('.next-up:has-text("Cliente Real")').waitFor(); await shot('gestao-colaborador');

  /* 6b. O Google sai do ar: o cliente agenda, a gestão é avisada, tenta de novo e decide sobre um conflito */
  google.answer = { email: 'zeca@exemplo.com' }; await go('/admin/#/conta'); await page.click('[data-connect]'); await see('Google Agenda conectado'); google.fail = { calendar: 503 };
  page = client; await go('/#/agendar'); await page.click('[data-service]:has-text("Primeira consulta")'); if (await page.locator('[data-pro]').count()) await page.click('[data-pro]:has-text("Zeca")'); await page.click('.day:not(:disabled) >> nth=4'); await see('Você pode agendar normalmente'); await page.click('.time >> nth=1'); const other = Number(await page.getAttribute('.time[aria-pressed=true]', 'data-start')); await page.click('[data-take]:visible'); await page.waitForSelector('#count b'); await page.click('[form=confirm]:visible'); await page.waitForSelector('.done-mark');
  page = admin; await go('/admin/#/inicio'); await see('agendamento aguardando sincronização'); await shot('gestao-alerta-sincronizacao'); google.addEvent('zeca@exemplo.com', { summary: 'Médico', start: { dateTime: new Date(other).toISOString() }, end: { dateTime: new Date(other + 36e5).toISOString() } }); google.reset(); google.answer = null;
  await page.click('[data-retry-sync]'); await see('possível conflito de horário'); expect(!(await page.innerText('#view')).includes('Médico'), 'expôs o compromisso pessoal'); await shot('gestao-alerta-conflito'); await page.click('[data-ack]'); await see('Atendimento mantido'); await page.waitForTimeout(600); expect(!await page.locator('.alerts').count(), 'o alerta não saiu depois da ciência');
  const rows = server.db((d) => d.prepare("SELECT start FROM bookings WHERE status = 'confirmed'").all()); expect(rows.length === 2, 'o sistema mexeu nos atendimentos por causa do Google');
  await page.click(`[data-appt]:has-text("Primeira consulta")`); await page.click('[data-x=cancel]'); await page.click('[data-yes]'); await see('Atendimento cancelado');

  /* 7. O horário chega (relógio adiantado no servidor e no navegador): concluir o atendimento */
  shift = when + 50 * 60_000 - Date.now(); env.TIME_SHIFT_MIN = String(Math.round(shift / 60_000)); env.NODE_OPTIONS = `--import ${new URL('../clock.js', import.meta.url).href}`; await server.restart();
  if (shift > 2.9 * 86400_000) console.log(`(relógio avançado ${(shift / 86400_000).toFixed(1)} dias: a sessão da equipe venceria por inatividade)`); server.db((d) => d.prepare("UPDATE sessions SET last_seen = last_seen + ?, expires_at = expires_at + ? WHERE kind = 'staff'").run(shift, shift));
  const later = async (old) => { const state = await old.context().storageState(); const p = await open(); await p.context().addCookies(state.cookies); await old.context().close(); return p; };
  await zeca.context().close(); page = await later(admin); await go('/admin/#/inicio'); await page.click('[data-pending]'); await page.click('[data-st=completed]'); await page.waitForTimeout(500);
  await go('/admin/#/financeiro'); await page.waitForSelector('.stat'); await page.waitForTimeout(300); await shot('gestao-realizado');
  expect(/realizados R\$ 80 .*Previsto R\$ 0/.test(await amounts()), `depois de atender: ${await amounts()}`);
  await go('/admin/#/comissoes'); await see('Zeca Lima'); await shot('gestao-comissoes'); const row = (await page.locator(phone ? '.list-narrow li:has-text("Zeca")' : 'tbody tr:has-text("Zeca")').innerText()).replace(/\s+/g, ' '); expect(/40%/.test(row) && /R\$ 32/.test(row), `comissão de 40% sobre R$ 80: ${row}`);
  await go('/admin/#/clientes'); await page.click('#list a:has-text("Cliente Real")'); await see('Histórico de atendimentos'); const card = (await page.innerText('#view')).replace(/\u00a0/g, ' '); expect(/Realizado/.test(card) && /Retorno/.test(card) && /20 dias/.test(card) && /R\$ 80/.test(card), 'histórico do CRM incompleto'); await shot('gestao-ficha-cliente');

  /* 8. 25 dias depois: retorno esperado em 20, atrasado em 5 */
  shift += 25 * 86400_000; env.TIME_SHIFT_MIN = String(Math.round(shift / 60_000)); await server.restart();
  server.db((d) => d.prepare("UPDATE sessions SET last_seen = last_seen + ?, expires_at = expires_at + ? WHERE kind = 'staff'").run(25 * 86400_000, 25 * 86400_000)); // a sessão venceria antes; aqui interessa o CRM
  page = await later(page); await go('/admin/#/crm'); const li = page.locator('.people-list li:has-text("Cliente Real")'); await li.waitFor(); expect(/5 dias de atraso/.test(await li.innerText()), `situação no CRM: ${await li.innerText()}`); await shot('gestao-crm-atrasado');
  await li.locator('[data-contact]').click(); await page.waitForSelector('#wa'); await shot('gestao-whatsapp'); await page.context().route(/wa\.me/, (q) => q.fulfill({ status: 200, contentType: 'text/html', body: 'ok' })); const [pop] = await Promise.all([page.context().waitForEvent('page'), page.click('#wa')]); await pop.waitForURL(/wa\.me/); const wa = new URL(pop.url()); expect(wa.origin + wa.pathname === 'https://wa.me/5511988887777' && /Olá, Cliente!/.test(wa.searchParams.get('text')), `link do WhatsApp: ${wa}`); await pop.close(); await page.click('[data-s=contacted]'); await see('Contato registrado'); await li.locator('button:disabled').waitFor(); expect(/Novo contato a partir de/.test(await li.innerText()), 'a carência não apareceu na lista'); 
  /* 9. Aparência: escolhida por cada pessoa, mantida ao recarregar */
  await page.keyboard.press('Escape'); await go('/admin/#/conta'); await page.click('[data-set-theme=dark]'); await page.reload(); await page.waitForSelector('[data-set-theme=dark][aria-pressed=true]'); await go('/admin/#/crm'); await li.waitFor(); await shot('gestao-crm-escuro');
  page = client; await go('/'); expect(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'o tema da administradora mudou o do cliente');
  await go('/#/perfil'); await page.click('[data-set-theme=dark]'); await go('/'); await page.reload(); await page.waitForSelector('.hero'); expect(await page.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'tema do cliente não foi mantido'); await shot('agendamento-escuro');
  await go('/#/perfil'); await page.click('[data-set-theme=auto]'); expect(await page.evaluate(() => document.documentElement.dataset.theme) === 'light', 'automático não seguiu o aparelho');
  /* 10. Backup que falha, novo backup pelo painel, restauração e volta ao trabalho */
  const { execFileSync } = await import('node:child_process'), CLI = fileURLToPath(new URL('../../server/backup.js', import.meta.url));
  const cli = (...a) => { try { return [0, execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...a, '--db', server.dbFile], { env: { ...process.env, NT_IGNORE_DOTENV: '1', NODE_OPTIONS: env.NODE_OPTIONS, TIME_SHIFT_MIN: env.TIME_SHIFT_MIN }, stdio: 'pipe' }).toString()]; } catch (e) { return [e.status, String(e.stderr)]; } };
  google.shift = shift; page = await open(); await go('/admin/'); await signIn({ email: 'dona@exemplo.com', name: 'Dona Silva' }); await page.waitForSelector('.stats'); const boss = page;
  const price = server.db((d) => { const p = d.prepare('SELECT id, price FROM bookings LIMIT 1').get(); d.prepare('UPDATE bookings SET price = -1 WHERE id = ?').run(p.id); return p; }); expect(cli('backup')[0] === 1, 'aprovou um backup incoerente');
  await page.reload(); await see('Não foi possível concluir o backup dos seus dados'); await shot('gestao-backup-falhou'); server.db((d) => d.prepare('UPDATE bookings SET price = ? WHERE id = ?').run(price.price, price.id));
  await page.click('[data-new-backup]'); await see('Backup concluído e conferido'); await page.waitForTimeout(500); expect(!await page.locator('[data-backup]').count(), 'o aviso não saiu depois do backup bem-sucedido');
  const { readdirSync } = await import('node:fs'), dir = `${server.dbFile.slice(0, server.dbFile.lastIndexOf('/'))}/backups`, file = `${dir}/${readdirSync(dir).filter((f) => f.endsWith('.db')).sort().at(-1)}`;
  await server.halt(); const [code, out] = cli('restore', file, '--replace', '--admin', 'dona@exemplo.com'); expect(code === 0, `restauração: ${out}`); await server.start(server.port);
  await page.reload(); await see('Por segurança, as sessões anteriores foram encerradas'); await shot('gestao-entrar-de-novo');
  await signIn({ email: 'dona@exemplo.com', name: 'Dona Silva' }); await see('recomendamos conferir os agendamentos'); await shot('gestao-restaurado'); await go('/admin/#/financeiro'); await see('Valores a conferir'); await shot('gestao-financeiro-a-conferir'); await go('/admin/#/inicio'); await page.click('[data-restored]'); await page.waitForTimeout(500); expect(!await page.locator('[data-restored]').count(), 'o aviso não saiu depois da conferência');
  const before = problems.length; page = client; await go('/#/horarios'); await page.reload(); await see('Entre'); const denied = problems.splice(before); expect(denied.every((x) => /401 .*\/api\/bookings/.test(x)), `erros além da sessão encerrada: ${denied}`); await shot('agendamento-sessao-encerrada'); await boss.context().close();
  await client.context().close();
} catch (e) { problems.push(`interrompido: ${e.message.split('\n').slice(0, 4).join(' | ')} em ${e.stack.match(/first-day\.e2e\.mjs:(\d+)/)?.[1]}`); await page.screenshot({ path: `${OUT}falha.png` }).catch(() => {}); }
await browser.close();
await server.stop().catch((e) => problems.push(e.message));
await google.stop();
console.log(problems.length ? `[${W}] ${problems.length} problema(s):\n${[...new Set(problems)].join('\n')}` : `[${W}] Ciclo completo: ${n} telas, sem problemas.`);
process.exit(problems.length ? 1 : 0);
