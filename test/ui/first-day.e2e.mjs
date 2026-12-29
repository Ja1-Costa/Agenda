// Primeiro dia de um estabelecimento real, no navegador: banco vazio e login Google (servidor OAuth falso).
// O proprietário entra, cadastra tudo pela interface; o cliente entra, agenda e conecta o Google Agenda.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from '../fake-google.js';
import { startServer } from '../helpers.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = fileURLToPath(new URL('../../test-results/ui/primeiro-dia/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const google = await startFakeGoogle();
const server = await startServer({ ...google.env, OWNER_EMAILS: 'dona@exemplo.com', ESTABLISHMENT_NAME: 'Barbearia Nova' });
const browser = await chromium.launch(), problems = [];
let n = 0, page;

const open = async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await c.route(/^https:\/\/lh3\./, (r) => r.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  page = await c.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => problems.push(`erro JS: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()} ${m.location().url}`));
};
const see = (t) => page.locator(`text=${t}`).first().waitFor();
const shot = async (name) => {
  await page.waitForTimeout(250);
  const over = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, innerWidth) - 390);
  if (over > 0) problems.push(`${name}: rolagem horizontal de ${over}px`);
  await page.screenshot({ path: `${OUT}${String(++n).padStart(2, '0')}-${name}.png` });
};
const go = async (path) => { await page.goto(server.base + path); await page.waitForTimeout(350); };

try {
  await open(); await go('/'); await shot('site-vazio');

  await go('/admin/'); await shot('login');
  google.answer = { email: 'dona@exemplo.com', cancel: true }; await page.click('a[href^="/auth/google"]'); await see('Login cancelado'); await shot('login-cancelado');
  google.answer = { email: 'intruso@exemplo.com' }; await page.click('a[href^="/auth/google"]'); await see('não tem acesso à área da equipe'); await shot('login-sem-acesso');
  google.answer = { email: 'dona@exemplo.com', name: 'Dona Silva' }; await page.click('a[href^="/auth/google"]'); await page.waitForSelector('.stats'); await see('Primeiros passos'); await shot('dashboard-vazio');
  for (const r of ['agenda', 'clientes', 'crm', 'crm/espera', 'servicos', 'produtos', 'colaboradores', 'financeiro', 'configuracoes/registro']) { await go(`/admin/#/${r}`); await shot(`vazio-${r.replace('/', '-')}`); }

  await go('/admin/#/servicos'); await page.click('#new'); await shot('novo-servico');
  if (!await page.locator('dialog [name=name]').count()) problems.push('novo serviço não abriu o formulário');
  await page.fill('dialog [name=name]', 'Corte'); await page.fill('dialog [name=category]', 'Cabelo'); await page.fill('dialog [name=price]', '50'); await page.click('dialog [type=submit]'); await see('Serviço salvo'); await shot('servico-salvo');
  await go('/admin/#/colaboradores'); await page.click('main a[href*="novo"]'); await page.waitForSelector('[name=name]'); await shot('novo-colaborador');
  await page.fill('[name=name]', 'Zeca Lima'); await page.fill('[name=title]', 'Barbeiro'); await page.fill('[name=email]', 'zeca@exemplo.com');
  if (!await page.isChecked('[name=service]')) problems.push('com uma categoria só, o serviço deveria vir marcado');
  await page.click('main [type=submit]'); await see('Colaborador salvo'); await shot('colaborador-salvo'); await go('/admin/'); await page.waitForSelector('.stats'); if (await page.locator('text=Primeiros passos').count()) problems.push('primeiros passos não sumiu');

  await open(); await go('/'); await shot('site-pronto');
  await page.click('[data-service]'); await page.click('.day:not(:disabled) >> nth=2'); await page.click('.time >> nth=0'); await page.click('[data-take]:visible'); await shot('cliente-login');
  google.answer = { email: 'cliente@exemplo.com', name: 'Cliente Real' }; await page.click('dialog a[href^="/auth/google"]'); await page.waitForURL(/#\/agendar/); await page.waitForTimeout(600); await shot('cliente-voltou-do-google');
  if (await page.locator('[data-take]:visible').count()) await page.click('[data-take]:visible');
  await page.fill('[name=phone]', '11988887777'); await page.click('[form=confirm]:visible'); await page.waitForSelector('.done-mark'); await shot('cliente-agendou');
  await go('/#/perfil'); await shot('perfil');
  google.answer = { email: 'cliente@exemplo.com', calendar: false }; await page.click('[data-connect]'); await see('a agenda não foi autorizada'); await shot('agenda-negada');
  google.answer = { email: 'cliente@exemplo.com' }; await page.click('[data-connect]'); await see('Google Agenda conectado'); await shot('agenda-conectada');
  for (let i = 0; i < 40 && !google.events('cliente@exemplo.com').length; i++) await page.waitForTimeout(100);
  if (google.events('cliente@exemplo.com').length !== 1) problems.push('o horário marcado não chegou ao Google Agenda');
  await page.reload(); await page.waitForSelector('#out'); await page.click('#out'); await page.waitForSelector('[data-login]');

  await open(); await go('/equipe/'); google.answer = { email: 'zeca@exemplo.com', name: 'Zeca Lima' }; await page.click('a[href^="/auth/google"]'); await page.locator('h1:has-text("Próximos atendimentos")').waitFor(); await see('Cliente Real'); await shot('colaborador');
} catch (e) { problems.push(`interrompido: ${e.message.split('\n').slice(0, 3).join(' | ')}`); await page.screenshot({ path: `${OUT}falha.png` }); }
await browser.close();
await server.stop().catch((e) => problems.push(e.message));
await google.stop();
console.log(problems.length ? `${problems.length} problema(s):\n${[...new Set(problems)].join('\n')}` : `Primeiro dia: ${n} telas, sem problemas.`);
process.exit(problems.length ? 1 : 0);
