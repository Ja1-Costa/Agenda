// Validação em navegador real dos dois aplicativos (Agendamento e Gestão), em 8 larguras.
// Uso: npm run test:ui   [UI_WIDTHS=360,1280]   Capturas e relatório em test-results/ui/.
// Em cada largura: fluxos completos (cliente, administrador, recepção e colaborador) conferindo o CONTEÚDO das telas,
// e, em toda tela: rolagem horizontal, texto cortado em botões, alvos de toque < 44 px, janelas maiores que
// a tela, contraste (WCAG AA) e erros no console.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdirSync, mkdtempSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { cpus, tmpdir } = require('node:os');
const { join } = require('node:path');
const { deflateSync, crc32 } = require('node:zlib');

const SIZES = { 320: 568, 360: 800, 390: 844, 430: 932, 768: 1024, 1280: 720, 1440: 900, 1920: 1080 };
const widths = (process.env.UI_WIDTHS || Object.keys(SIZES).join(',')).split(',').map(Number);
const OUT = process.env.UI_OUT || join(__dirname, '../../test-results/ui');
const problems = [];

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
async function startServer() {
  const port = await freePort(), dir = mkdtempSync(join(tmpdir(), 'agenda-ui-'));
  const env = { ...process.env, NT_IGNORE_DOTENV: '1', NODE_ENV: 'test', DEMO_MODE: 'true', PORT: String(port), PUBLIC_URL: `http://localhost:${port}`, ADMIN_URL: '', BASE_URL: '', DB_FILE: join(dir, 'ui.db'), GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' };
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], { cwd: join(__dirname, '../..'), env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, no) => { proc.stdout.on('data', (d) => String(d).includes('no ar') && ok()); proc.on('exit', () => no(new Error('servidor não subiu'))); });
  return { db: join(dir, 'ui.db'), base: `http://localhost:${port}`, stop: () => { proc.removeAllListeners('exit'); proc.kill(); } };
}
/** PNG liso de verdade, para testar o envio de fotos. */
function png(w = 64, h = 64) {
  const raw = Buffer.alloc((w * 3 + 1) * h, 120), chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8 + d.length + 4); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc32(b), 8 + d.length); return o; };
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function audit([touch, W]) {
  const out = [], vis = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && !el.closest('.sr, .skip') && r.bottom > 0 && r.top < innerHeight ? r : null; };
  const over = Math.max(document.documentElement.scrollWidth, innerWidth) - W; // no celular a página larga amplia o innerWidth
  if (over > 0) out.push(`rolagem horizontal de ${over}px`);
  const modal = document.querySelector('dialog[open]');
  if (modal) { const r = modal.getBoundingClientRect(); if (r.top < -1 || r.bottom > innerHeight + 1 || r.width > innerWidth + 1) out.push(`janela maior que a tela (${Math.round(r.width)}×${Math.round(r.height)})`); }
  const root = modal || document;
  const name = (el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} "${(el.getAttribute('aria-label') || el.textContent || el.name || '').trim().slice(0, 28)}"`;
  for (const el of root.querySelectorAll('button, a[href], input, select, textarea')) {
    const r = vis(el);
    if (!r) continue;
    const box = (el.closest('label, .with-prefix, .search') || (el.matches('.who') && el.closest('li')) || el).getBoundingClientRect();
    if (touch && !el.closest('p, .notice, td, dd') && (box.height < 43.5 || box.width < 43.5)) out.push(`alvo pequeno ${name(el)} ${Math.round(box.width)}×${Math.round(box.height)}`);
    if (/^(BUTTON|A)$/.test(el.tagName) && el.scrollWidth > el.clientWidth + 1 && !el.matches('.wev, .ev') && getComputedStyle(el).overflow !== 'visible') out.push(`texto cortado ${name(el)}`);
    if (!el.matches('a, button') && !el.labels?.length && !el.getAttribute('aria-label') && el.type !== 'hidden') out.push(`campo sem rótulo ${name(el)}`);
  }
  // Palavra partida no meio e opção de lista cortada
  const ctx = document.createElement('canvas').getContext('2d');
  for (const el of root.querySelectorAll('*')) {
    const s = getComputedStyle(el), own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim();
    const txt = el.tagName === 'SELECT' ? el.selectedOptions[0]?.text : own;
    if (!txt || !vis(el) || el.closest("code, .sr, option, .cardy thead")) continue;
    ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;  ctx.letterSpacing = s.letterSpacing === "normal" ? "0px" : s.letterSpacing;
    const room = (/inline/.test(s.display) && el.tagName !== 'SELECT' ? (el.parentElement.closest(':not(span):not(b):not(small)') || el.parentElement) : el), rs = getComputedStyle(room), w = room.clientWidth - parseFloat(rs.paddingLeft) - parseFloat(rs.paddingRight);
    const need = Math.max(...(el.tagName === 'SELECT' ? [txt] : txt.split(/\s+/).filter((x) => x.length < 22 && !/[@/]/.test(x))).map((x) => ctx.measureText(x).width), 0);
    // Só algarismos: a tela usa os tabulares, que o canvas não mede. Vale o que está desenhado: uma linha só, sem sobrar
    if (/^[\d:.,\s]+$/.test(txt) && el.tagName !== 'SELECT') { const wrapped = [...el.childNodes].some((n) => { if (n.nodeType !== 3 || !n.textContent.trim()) return false; const g = document.createRange(); g.selectNode(n); return new Set([...g.getClientRects()].map((q) => Math.round(q.top))).size > 1; }); if (wrapped || el.scrollWidth > el.clientWidth + 1 && s.display !== 'inline') out.push(`número quebrado ${name(el)}`); continue; }
    if (w > 0 && need > w + 2) out.push(`texto cortado ou quebrado ${name(el)}`);
  }
  // Contraste do texto visível sobre o fundo sólido mais próximo
  const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number), lum = (c) => c.slice(0, 3).map((x) => { x /= 255; return x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4; }).reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0);
  const seen = new Set();
  for (const el of root.querySelectorAll('*')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !vis(el) || el.closest(':disabled, .off, [aria-hidden=true], .past')) continue;
    const s = getComputedStyle(el); let bg = [255, 255, 255];
    for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 3 || c[3] > .95) { bg = c; break; } }
    const [a, b] = [lum(rgb(s.color)) + .05, lum(bg) + .05], ratio = Math.max(a, b) / Math.min(a, b), big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.6 && s.fontWeight >= 700);
    const key = `${s.color}|${bg}`;
    if (ratio < (big ? 3 : 4.5) && !seen.has(key)) { seen.add(key); out.push(`contraste ${ratio.toFixed(2)} em ${name(el)}`); }
  }
  return [...new Set(out)].slice(0, 12);
}

async function run(W, browser) {
  const H = SIZES[W] || 800, server = await startServer(), B = server.base, dir = join(OUT, String(W)), phone = W < 768, touch = W <= 768;
  mkdirSync(dir, { recursive: true });
  let n = 0, quiet = false; // quiet: recusa do servidor esperada pelo teste
  const say = (where, what) => problems.push(`[${W}] ${where}: ${what}`);
  const open = async () => {
    const c = await browser.newContext({ viewport: { width: W, height: H }, isMobile: phone, hasTouch: touch, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
    await c.route(/^https?:\/\/(?!localhost)/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'externo' }));
    const p = await c.newPage();
    p.setDefaultTimeout(9000);
    p.on('pageerror', (e) => say(p.url(), `erro JS: ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && !quiet && say(p.url(), `console: ${m.text()} ${m.location().url}`));
    return p;
  };
  const check = async (p, name) => { await p.waitForTimeout(260); for (const x of await p.evaluate(audit, [touch, W])) say(name, x); const file = join(dir, `${String(++n).padStart(2, '0')}-${name}`); await p.screenshot({ path: `${file}.png` });
    // A mesma tela no outro tema: precisa do mesmo acabamento
    const was = await p.evaluate(() => { const d = document.documentElement.dataset, w = d.theme; d.theme = w === 'dark' ? 'light' : 'dark'; return w; });
    await p.waitForTimeout(170); for (const x of await p.evaluate(audit, [touch, W])) say(`${name} (${was === 'dark' ? 'claro' : 'escuro'})`, x); await p.screenshot({ path: `${file}-escuro.png` });
    await p.evaluate((w) => { document.documentElement.dataset.theme = w; }, was); };
  const expect = async (p, sel, what) => { try { await p.waitForSelector(sel); } catch { say(what, `não apareceu: ${sel}`); throw new Error(`${what}: ${sel}`); } };
  const goto = async (p, path, sel) => { await p.goto(`${B}${path}`); await expect(p, sel, path); };
  const toast = async (p, text) => expect(p, `.toast:has-text("${text}")`, `aviso "${text}"`);
  const flows = {
    /* ── APP DE AGENDAMENTO ── */
    async agendamento() {
      const p = await open();
      await goto(p, '/', '.hero h1'); await check(p, 'agendamento-inicio');
      const text = await p.innerText('body');
      if (/admin|gest[ãa]o|financeiro|comiss|dashboard|crm/i.test(text)) say('agendamento', 'texto interno visível para o cliente');
      if (/navalha|barb|tatu|cabelo/i.test(text + await p.title())) say('agendamento', 'sobrou texto de segmento');
      for (const s of ['Serviços', 'Profissionais', 'Produtos', 'Contato']) await p.locator(`h2:has-text("${s}")`).scrollIntoViewIfNeeded(); await check(p, 'agendamento-inicio-fim');
      await goto(p, '/#/agendar', '[data-service]'); await check(p, 'agendamento-1-servico'); await p.click('[data-service=padrao]'); await expect(p, '[data-pro=any]', 'profissional'); await check(p, 'agendamento-2-profissional');
      await p.click('[data-pro=any]'); await expect(p, '.time', 'horários sem login'); await p.click('.day:not(:disabled):not([aria-pressed=true]):not(:has-text("Lotado")):not(:has-text("Sem vaga")) >> nth=2'); await p.click('.time >> nth=0'); await check(p, 'agendamento-3-horario');
      await p.click('[data-take]:visible'); await expect(p, '#dn', 'login só na confirmação'); await check(p, 'agendamento-entrar');
      await p.fill('#dn', 'Paula Teste'); await p.click('dialog [type=submit]'); await expect(p, '#count b', 'reserva');
      if (await p.locator('[name=placement], [name=size]').count()) say('agendamento', 'campo de segmento específico na confirmação');
      if (await p.locator('[name=consent]').isVisible()) say('agendamento', 'pede autorização de WhatsApp sem número'); await p.fill('[name=phone]', '119'); await p.click('[form=confirm]:visible'); await expect(p, '[data-field=phone] .error', 'número incompleto avisado');
      await p.fill('[name=phone]', '11900007777'); await p.check('[name=consent]'); await check(p, 'agendamento-4-confirmar');
      await p.reload(); await expect(p, '#count b', 'reserva retomada ao recarregar'); await p.fill('[name=phone]', '11900007777'); await p.check('[name=consent]');
      await p.click('[form=confirm]:visible'); await expect(p, '.done-mark', 'confirmado'); await check(p, 'agendamento-confirmado');
      await p.click('main a[href="#/horarios"]'); await expect(p, '[data-move]', 'meus horários'); await check(p, 'agendamento-meus-horarios');
      await p.click('[data-move]'); await expect(p, '.time', 'remarcar'); await p.click('.day:not(:disabled):not([aria-pressed=true]):not(:has-text("Lotado")):not(:has-text("Sem vaga")) >> nth=3'); await p.click('.time >> nth=1'); await p.click('[data-take]:visible'); await expect(p, '#count b', 'remarcação');
      if (await p.locator('[name=phone]').isVisible()) say('agendamento', 'pediu de novo dados que já tinha'); await check(p, 'agendamento-cliente-conhecido');
      await p.click('[form=confirm]:visible'); await expect(p, 'h1:has-text("Horário remarcado")', 'remarcado com um toque');
      await goto(p, '/', '.mine-next'); await p.click('.mine-next'); await p.click('[data-cancel]'); await expect(p, '[data-yes]', 'confirmar cancelamento'); await check(p, 'agendamento-cancelar'); await p.click('[data-yes]'); await toast(p, 'Horário cancelado');
      const n = await open(); await goto(n, '/#/agendar', '[data-service]'); await n.click('[data-service=padrao]'); await n.click('[data-pro=any]'); await n.click('.day:not(:disabled):not(:has-text("Lotado")):not(:has-text("Sem vaga")) >> nth=4'); await n.click('.time >> nth=0'); await n.click('[data-take]:visible'); await n.fill('#dn', 'Nina Sem Número'); await n.click('dialog [type=submit]'); await expect(n, '#count b', 'reserva sem número'); await check(n, 'agendamento-sem-numero'); await n.click('[form=confirm]:visible'); await expect(n, '.done-mark', 'confirmado sem número'); await n.context().close();
      await goto(p, '/#/perfil', '#consent'); if (!await p.isChecked('#consent')) say('perfil', 'autorização dada no agendamento não apareceu'); await check(p, 'agendamento-perfil');
      await p.click('#out'); await p.waitForFunction(() => !document.querySelector('#out')); await goto(p, '/#/perfil', 'main [data-login]');
      if (await p.evaluate(() => Object.keys(sessionStorage).length) || (await p.innerText('body')).includes('Paula')) say('agendamento', 'dados da conta anterior sobraram depois de sair');
      await p.context().close();
    },
    /* ── APP DE GESTÃO ── */
    async gestao() {
      const p = await open(), mais = async (r) => { if (phone) { await p.click('#nav a[href="#/mais"]'); await p.click(`main a[href="#/${r}"]`); } else await goto(p, `/admin/#/${r}`, '#view > *'); };
      await goto(p, '/admin/', '[data-id]'); await check(p, 'gestao-entrar'); if (/agendar|cliente/i.test(await p.innerText('body'))) say('gestao', 'a entrada oferece outro aplicativo'); await p.click('[data-id]:has-text("Marina")');
      await expect(p, '.stat b:has-text("R$")', 'início com valores'); await expect(p, '.people-list li', 'oportunidades de retorno'); await check(p, 'gestao-inicio');
      const nav = await p.locator('#nav a').allInnerTexts(); if (phone && nav.map((x) => x.replace(/\d|\s/g, '')).join() !== 'Início,Agenda,CRM,Mais') say('gestao', `navegação inferior: ${nav}`);
      await p.click('[data-pending]'); await expect(p, '[data-st=completed]', 'baixas'); await check(p, 'gestao-baixas'); const before = await p.locator('[data-row]').count(); await p.click('[data-st=completed] >> nth=0'); await p.waitForFunction((k) => document.querySelectorAll('[data-row]').length < k, before); await p.click('dialog [data-close] >> nth=0');
      await p.click(phone ? '#nav a[href="#/agenda"]' : '#side a[href="#/agenda"]'); await expect(p, '.strip', 'agenda'); await p.click('[data-go="1"]'); await expect(p, '[data-appt]', 'agenda do dia'); await check(p, 'gestao-agenda-dia');
      await p.click('[data-appt] >> nth=0'); await expect(p, 'dialog .kv', 'detalhe'); await check(p, 'gestao-atendimento'); await p.click('[data-x=reschedule]'); await expect(p, 'dialog .time', 'remarcar'); await check(p, 'gestao-remarcar'); await p.click('dialog .time >> nth=0'); await p.click('dialog [type=submit]'); await toast(p, 'Remarcado');
      await p.click('[data-v=week]'); await expect(p, W >= 1024 ? '.week [data-appt]' : '.stack [data-appt]', 'semana'); await check(p, 'gestao-agenda-semana'); await p.click('[data-v=day]');
      await p.click('[data-block-new]'); await expect(p, 'dialog [name=from]', 'bloqueio'); await p.click('dialog [data-close] >> nth=0');
      await p.click('[data-new]:visible'); await expect(p, '#q', 'novo agendamento'); await p.click('dialog [type=submit]'); await expect(p, 'dialog .error', 'validação'); await p.click('dialog [data-new]'); await p.fill('dialog [name=name]', 'Cliente Balcão'); await p.fill('dialog [name=phone]', '11900006666'); await p.selectOption('dialog [name=serviceId]', 'manutencao');
      const day = await p.evaluate(() => new Date(Date.now() + 6 * 864e5).toLocaleDateString('sv-SE'));
      await p.fill('dialog [name=day]', day); await p.waitForTimeout(400); await p.click('dialog .time >> nth=0'); await check(p, 'gestao-novo-agendamento'); await p.click('dialog [type=submit]'); await toast(p, 'Agendado');
      await p.click(phone ? '#nav a[href="#/crm"]' : '#side a[href="#/crm"]'); await expect(p, '.people-list li', 'crm'); await check(p, 'gestao-crm');
      for (const c of ['due_soon', 'inactive', 'overdue']) { await p.click(`[data-v=${c}]`); await expect(p, `[data-v=${c}][aria-pressed=true]`, c); await expect(p, '.people-list li, .empty', `lista ${c}`); }
      await p.click('.people-list li:has-text("João Martins") [data-contact]'); await expect(p, '#wa', 'contato'); await p.fill('[name=message]', 'Olá, João! Vamos agendar? ção & 1'); await check(p, 'gestao-whatsapp');
      const [pop] = await Promise.all([p.context().waitForEvent('page'), p.click('#wa')]); await pop.waitForURL(/wa\.me/); const href = new URL(pop.url()); if (href.host !== 'wa.me' || href.pathname !== '/5511900000001' || href.searchParams.get('text') !== 'Olá, João! Vamos agendar? ção & 1') say('whatsapp', `link errado: ${href}`); await pop.close();
      await expect(p, '[data-s=contacted]', 'resultado'); await p.bringToFront(); await check(p, 'gestao-resultado'); await p.click('[data-s=contacted]'); await toast(p, 'Contato registrado');
      // Carência: botão indisponível, explicação amigável e nenhum jeito de ignorar
      const joao = p.locator('.people-list li:has-text("João Martins")'); await joao.locator('button:disabled').waitFor(); await joao.locator('[data-why]').click(); await expect(p, 'dialog:has-text("Cliente contatado recentemente")', 'explicação da carência'); await check(p, 'gestao-carencia');
      const why = await p.innerText('dialog'); if (!/Contatar no momento certo/.test(why) || !/Disponível a partir de/.test(why) || /cooldown|override|forçar|ignorar|mesmo assim|\b409\b/i.test(why)) say('carência', `texto: ${why}`); await p.click('dialog footer [data-close]');
      await p.click('a[href="#/crm/espera"]'); await expect(p, '[data-add]', 'espera'); await check(p, 'gestao-lista-espera'); await goto(p, '/admin/#/crm/mensagens', '[data-t]'); await check(p, 'gestao-mensagens');
      if (phone) { await p.click('#nav a[href="#/mais"]'); await expect(p, '#out', 'mais'); await check(p, 'gestao-mais'); }
      await mais('clientes'); await expect(p, '#list a', 'clientes'); await check(p, 'gestao-clientes'); await p.fill('#q', 'joao martins'); await p.waitForFunction(() => document.querySelectorAll('#list li').length === 1); await p.click('#list a'); await expect(p, 'text=Retorno atrasado em 8 dias', 'exemplo do João'); await expect(p, '.ret', 'retorno por serviço'); if (!await p.locator('[data-contact]').isDisabled()) say('carência', 'a ficha deixa contatar'); await expect(p, 'text=Cliente contatado recentemente', 'explicação na ficha'); await check(p, 'gestao-cliente');
      // Alertas da agenda (a demonstração não usa o Google: a resposta é montada com um atendimento de verdade; o fluxo real está em first-day)
      const b0 = (await (await p.context().request.get(`${B}/api/staff/dashboard`)).json()).next[0], mk = (kind, variant, title, text, x = {}) => ({ kind, variant, title, text, bookingId: b0.id, booking: b0, ...x });
      await p.route(/api\/staff\/alerts$/, (q) => q.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [mk('sync', 'sync', 'Atenção: agendamento aguardando sincronização', 'O atendimento foi registrado normalmente, mas ainda não apareceu no Google Agenda. Vamos tentar sincronizá-lo novamente. Confira o horário e, caso necessário, ajuste o atendimento diretamente na agenda do estabelecimento.'), mk('conflict', 'conflict', 'Atenção: possível conflito de horário', 'Foi identificado outro compromisso no Google Agenda durante o período deste atendimento. Confira sua disponibilidade e decida se deseja manter, remarcar ou cancelar o agendamento.', { start: b0.start, end: b0.end })] }) }));
      await goto(p, '/admin/#/inicio', '.alerts'); await p.reload(); await expect(p, '.alerts [data-ack]', 'alertas'); await check(p, 'gestao-alertas'); await p.click('.alerts [data-see] >> nth=0'); await expect(p, 'dialog .kv', 'detalhe pelo alerta'); await expect(p, 'dialog [data-x=reschedule]', 'remarcar pelo alerta'); await expect(p, 'dialog [data-x=cancel]', 'cancelar pelo alerta'); await p.click('dialog [data-close] >> nth=0'); await p.unroute(/api\/staff\/alerts$/); await p.reload();
      // Avisos de backup e de restauração, e as divergências com o Google (a resposta é montada; o fluxo real está em first-day)
      const real = await (await p.context().request.get(`${B}/api/staff/dashboard`)).json(), item = (variant, title, text, x = {}) => ({ kind: 'restore', variant, title, text, itemId: variant, bookingId: b0.id, booking: b0, proId: b0.proId, start: b0.start + 72e5, end: b0.end + 72e5, ...x });
      await p.route(/api\/staff\/dashboard$/, (q) => q.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...real, backup: { failed: true, message: 'Não foi possível concluir o backup dos seus dados. O último backup válido foi preservado. Para manter suas informações protegidas, recomendamos gerar um novo backup manual.', lastValidAt: Date.now() - 864e5 }, restored: { at: Date.now(), backupAt: Date.now() - 864e5, carried: false, text: 'Após restaurar um backup, recomendamos conferir os agendamentos e os registros financeiros do período recuperado. Algumas informações posteriores à data do backup podem precisar de conferência manual.' } }) }));
      await p.route(/api\/staff\/alerts$/, (q) => q.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [item('changed', 'Atenção: horário diferente no Google Agenda', 'Depois da restauração, este atendimento está em um horário aqui e em outro no Google Agenda. Nada foi alterado. Confira com o cliente qual é o certo: remarque aqui ou envie o horário do sistema ao Google.'), item('unmatched', 'Atenção: horário no Google que não está no sistema', 'Pode ser um atendimento marcado depois da data do backup.', { booking: null, bookingId: null, summary: 'Atendimento · Fulano' }), item('unchecked', 'Atenção: Google Agenda ainda não conferido', 'Vamos tentar de novo.', { booking: null, bookingId: null, start: undefined, end: undefined })] }) }));
      await p.reload(); await expect(p, '[data-new-backup]', 'botão de novo backup'); await expect(p, '[data-item=push]', 'enviar ao Google'); await expect(p, '[data-item=retry]', 'conferir de novo'); await check(p, 'gestao-avisos-restauracao'); await p.locator('[data-item=retry]').scrollIntoViewIfNeeded(); await check(p, 'gestao-divergencias');
      await p.unroute(/api\/staff\/alerts$/); await p.unroute(/api\/staff\/dashboard$/); await p.reload();
      await goto(p, '/admin/#/backup', '#now'); await check(p, 'gestao-backup');
      { const [f] = await Promise.all([p.waitForEvent('download'), p.click('#now')]); if (!/^backup-.+\.xlsx$/.test(f.suggestedFilename())) say('backup', `nome do arquivo: ${f.suggestedFilename()}`); if (require('fs').readFileSync(await f.path()).subarray(0, 2).toString() !== 'PK') say('backup', 'arquivo inválido'); await toast(p, 'Planilha baixada'); }
      await p.selectOption('[name=every]', 'weekly'); await expect(p, '[name=weekday]', 'dia da semana'); if (await p.locator('[name=monthday]').isVisible()) say('backup', 'dia do mês aparece no semanal'); await p.selectOption('[name=weekday]', '5'); await p.selectOption('[name=hour]', '22'); await p.click('#plan [type=submit]'); await toast(p, 'Programação salva');
      await p.waitForSelector('[data-file]', { timeout: 25_000 }); await expect(p, '#next:has-text("Próximo backup")', 'próxima data'); await check(p, 'gestao-backup-programado');
      await goto(p, '/admin/#/inicio', '.notice[href="#/backup"]'); await check(p, 'gestao-inicio-backup'); await p.click('.notice[href="#/backup"]');
      { const [f] = await Promise.all([p.waitForEvent('download'), p.click('[data-file]')]); await f.path(); await expect(p, '#copies :text("já baixado")', 'marca como baixado'); }
      await goto(p, '/admin/#/integracoes', '[data-new-backup]'); await p.click('[data-new-backup]'); await toast(p, 'Backup concluído e conferido'); await expect(p, '[data-backup] .tag.ok', 'último backup válido'); await check(p, 'gestao-backup');
      await goto(p, '/admin/#/inicio', '.stats'); await p.fill('[aria-label^="Buscar cliente por"]:visible', 'joao'); await expect(p, '#found a:has-text("João Martins"):visible, #found-top a:has-text("João Martins"):visible', 'busca rápida'); await check(p, 'gestao-busca-rapida');
      // Mesmo número com outro nome: pergunta de quem é; depois a gestão confere os cadastros repetidos
      await p.click('[data-new]:visible'); await p.click('dialog [data-new]'); await p.fill('dialog [name=name]', 'Outra Pessoa'); await p.fill('dialog [name=phone]', '11900000001'); await p.selectOption('dialog [name=serviceId]', 'manutencao'); await p.fill('dialog [name=day]', day); await p.waitForTimeout(400); await p.click('dialog .time >> nth=1'); quiet = true; await p.click('dialog [type=submit]'); await expect(p, '[data-decide]', 'número já cadastrado'); quiet = false; await check(p, 'gestao-numero-repetido'); await p.click('[data-decide] button:has-text("outra pessoa")'); await toast(p, 'Agendado');
      await goto(p, '/admin/#/clientes/repetidos', '[data-apart]'); await check(p, 'gestao-cadastros-repetidos'); await p.click('[data-apart]'); await expect(p, '#dups .empty', 'par conferido');
      await mais('categorias'); await p.click('[data-k=service]'); await p.fill('dialog [name=name]', 'Categoria nova'); await p.click('dialog [type=submit]'); await expect(p, '#cats :text("Categoria nova")', 'categoria'); await check(p, 'gestao-categorias');
      await mais('servicos'); await expect(p, '#list [data-id]', 'serviços'); await check(p, 'gestao-servicos'); await p.click('#new'); await expect(p, 'dialog [name=price]', 'form serviço'); await p.fill('[name=name]', 'Serviço novo'); await p.click('dialog [type=submit]'); await expect(p, '.error:has-text("preço")', 'preço obrigatório'); await p.fill('[name=price]', '35,50'); await check(p, 'gestao-servico-form'); await p.click('dialog [type=submit]'); await expect(p, '#list :text("R$ 35,50")', 'serviço salvo');
      // Categoria nova direto do formulário, também quando já existem outras; repetida é recusada no próprio campo
      for (const [n, cat] of [['A', 'Direto do serviço'], ['B', 'Mais uma']]) { await p.click('#new'); await p.fill('dialog [name=name]', `Com categoria ${n}`); await p.fill('dialog [name=price]', '10'); await p.selectOption('dialog [name=categoryId]', '+nova'); await p.click('dialog [type=submit]'); await expect(p, 'dialog [data-field=category] .error', 'nome da categoria obrigatório'); if (n === 'B') { quiet = true; await p.fill('dialog [name=category]', 'direto do SERVIÇO'); await p.click('dialog [type=submit]'); await expect(p, 'dialog [data-field=category] .error:has-text("Já existe")', 'categoria repetida'); quiet = false; } else await check(p, 'gestao-servico-categoria-nova'); await p.fill('dialog [name=category]', cat); await p.click('dialog [type=submit]'); await expect(p, `#chips .chip:has-text("${cat}")`, `categoria ${cat}`); }
      await mais('produtos'); await expect(p, '#list [data-id]', 'produtos'); await check(p, 'gestao-produtos'); await p.click('#new'); await p.setInputFiles('dialog input[type=file]', { name: 'f.png', mimeType: 'image/png', buffer: png() }); await toast(p, 'Imagem enviada'); await p.fill('[name=name]', 'Produto novo'); await p.fill('[name=price]', '29,90'); await p.selectOption('dialog [name=categoryId]', '+nova'); await p.fill('dialog [name=category]', 'Direto do produto'); await check(p, 'gestao-produto-form'); await p.click('dialog [type=submit]'); await expect(p, '#list img', 'produto com foto');
      await mais('colaboradores'); await expect(p, '#list a', 'colaboradores'); await check(p, 'gestao-colaboradores'); await p.click('#list a >> nth=0'); await expect(p, '.hours-edit', 'ficha'); await check(p, 'gestao-colaborador'); for (const s of ['.hours-edit', '[name=commission]', '[name=email]']) { await p.locator(s).scrollIntoViewIfNeeded(); await check(p, `gestao-colaborador${s.replace(/\W+/g, '-')}`); }
      await p.fill('[name=title]', 'Especialista sênior'); await p.click('main [type=submit]'); await toast(p, 'Colaborador salvo'); await expect(p, ':text("Especialista sênior")', 'especialidade salva');
      await mais('financeiro'); await expect(p, '.amount b:has-text("R$")', 'financeiro'); await check(p, 'gestao-financeiro'); await p.click('[data-v=week]'); await p.waitForTimeout(300); await check(p, 'gestao-financeiro-semana');
      await p.click('[data-v=horarios]'); await expect(p, '.heat td.h1', 'mapa de ocupação'); if (await p.getAttribute('[data-v=week]', 'aria-pressed') !== 'true') say('horarios', 'perdeu o período ao trocar de aba'); await p.click('[data-v=month]'); await p.waitForTimeout(300); await check(p, 'gestao-horarios');
      const column = await p.evaluate(() => { const x = (s) => Math.round(document.querySelector(`.by-hour ${s} > .n`).getBoundingClientRect().right); return [x('thead tr'), x('tbody tr'), x('tfoot tr')]; }); if (new Set(column).size > 1) say('horarios', `colunas desalinhadas: ${column}`);
      await p.locator('.heat td[data-w] >> nth=8').scrollIntoViewIfNeeded(); await p.locator('.heat td[data-w] >> nth=8').click(); await expect(p, '.heat-box .tip:not([hidden]):has-text("disponíveis")', 'tempo por trás da porcentagem'); await check(p, 'gestao-horarios-mapa');
      await p.selectOption('#hp', { index: 1 }); await p.selectOption('#hs', { index: 1 }); await p.waitForTimeout(350); await p.locator('.how summary').click(); await p.locator('.how').scrollIntoViewIfNeeded(); await check(p, 'gestao-horarios-filtro'); await p.selectOption('#hs', ''); await p.selectOption('#hp', '');
      for (let i = 0; i < 14; i++) await p.click('[data-go="1"]'); await expect(p, '.empty:has-text("Nenhum atendimento realizado ou marcado")', 'período vazio'); await check(p, 'gestao-horarios-vazio');
      await p.click('[data-v=""]'); await expect(p, '.bars', 'volta ao Resumo'); for (let i = 0; i < 14; i++) await p.click('[data-go="-1"]'); await expect(p, '.amount b:has-text("R$")', 'Resumo como antes');
      await mais('comissoes'); await expect(p, W < 1100 ? '.list-narrow b:has-text("R$")' : 'tbody td:has-text("R$")', 'comissões'); await check(p, 'gestao-comissoes'); await p.click('#rate'); await p.fill('[name=defaultCommission]', '35'); await p.click('dialog [type=submit]'); await expect(p, '#rate:has-text("35%")', 'comissão da casa');
      for (const [r, sel] of [['horarios', '.hours-edit'], ['permissoes', '#add'], ['permissoes/registro', '#sec li'], ['integracoes', '.uri'], ['backup', '#now'], ['conta', '#mfa'], ['identidade', '[name=headline]']]) { await goto(p, `/admin/#/${r}`, sel); await check(p, `gestao-${r.replace('/', '-')}`); }
      await p.fill('[name=headline]', `Teste ${W}`); await p.evaluate(() => { const i = document.querySelector('[name=brandColor]'); i.value = '#f2c94c'; i.dispatchEvent(new Event('input', { bubbles: true })); }); await p.click('main [type=submit]'); await toast(p, 'Identidade salva'); await check(p, 'gestao-cor-clara');
      const v = await open(); await goto(v, '/', `h1:has-text("Teste ${W}")`); await expect(v, ':text("Serviço novo")', 'serviço novo no agendamento'); await check(v, 'agendamento-cor-clara'); await v.context().close();
      await goto(p, '/equipe/', '.stats'); if (!p.url().includes('/admin/')) say('gestao', 'endereço antigo não leva à Gestão');
      await goto(p, '/admin/#/conta', '#out'); await p.click('#out'); await expect(p, '[data-id]', 'saiu da gestão'); await p.context().close();
      const r = await open(); await goto(r, '/admin/', '[data-id]'); await r.click('[data-id]:has-text("Júlia")'); await expect(r, '.stats', 'recepção'); if (/Fatur|Realizado no m|Previsto|Financeiro|Comiss/.test(await r.innerText('body'))) say('recepção', 'vê valores financeiros'); await check(r, 'recepcao-inicio'); await r.context().close();
    },
    /* ── Gestão com permissão de colaborador ── */
    async colaborador() {
      const p = await open();
      await goto(p, '/admin/', '[data-id]'); await p.click('[data-id]:has-text("Rafael")'); await expect(p, '.next-up', 'próximo atendimento'); await check(p, 'colaborador-inicio');
      if (/Léo|Bia Kuroda|Fatur|Clientes|CRM|Cadastros|Configura/.test(await p.innerText('body'))) say('colaborador', 'vê o que não é dele');
      const done = p.locator('[data-close-appt]'); if (await done.count()) { await done.first().click(); await toast(p, 'Atendimento concluído'); }
      await goto(p, '/admin/#/agenda', '.strip'); if (await p.locator('#fp, [data-new]:visible').count()) say('colaborador', 'agenda oferece o que ele não pode fazer'); await p.click('[data-block-new]'); await expect(p, 'dialog [name=from]', 'bloqueio'); await check(p, 'colaborador-bloquear');
      await p.fill('dialog [name=day]', await p.evaluate(() => new Date(Date.now() + 12 * 864e5).toLocaleDateString('sv-SE'))); await p.selectOption('[name=from]', '20:00'); await p.selectOption('[name=to]', '20:30'); await p.click('dialog [type=submit]'); await toast(p, 'Horário bloqueado'); await check(p, 'colaborador-agenda');
      await p.click('[data-v=week]'); await expect(p, '#body [data-appt].confirmed', 'semana do colaborador'); await p.click('#body [data-appt].confirmed >> nth=-1'); await expect(p, 'dialog [data-x=cancel]', 'colaborador pode cancelar'); if (await p.locator('dialog [data-x=reschedule]').count()) say('colaborador', 'remarcar apareceu para quem não pode'); await check(p, 'colaborador-atendimento'); await p.click('dialog [data-x=cancel]'); await p.click('[data-yes]'); await toast(p, 'ancelad');
      for (const [r, sel] of [['historico', '[data-appt]'], ['comissoes', '.amount b:has-text("R$")'], ['conta', '#mfa']]) { await goto(p, `/admin/#/${r}`, sel); await check(p, `colaborador-${r}`); }
      await goto(p, '/admin/#/crm', '.next-up'); await goto(p, '/admin/#/financeiro', '.next-up'); // sem permissão: volta ao início
      const st = (await p.context().request.get(`${B}/api/staff/finance`)).status(); if (st !== 403) say('colaborador', `financeiro respondeu ${st}`);
      await p.context().close();
    },
    /** Aparência: individual, sem login, por aplicativo, persistente e sem piscar. */
    async tema() {
      const p = await open(), theme = (x) => x.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor, document.querySelector('meta[name=theme-color]').content].join()), DARK = ['dark,rgb(20, 16, 18),#141012'], LIGHT = ['light,rgb(248, 247, 247),#ffffff', 'light,rgb(255, 255, 255),#ffffff'];
      const is = async (x, want, what) => { let got; for (let i = 0; i < 20; i++) { got = await theme(x); if (want.includes(got)) return; await x.waitForTimeout(50); } say('tema', `${what}: ${got}`); };
      await goto(p, '/', '.hero'); await is(p, LIGHT, 'padrão claro'); await p.emulateMedia({ colorScheme: 'dark' }); await is(p, DARK, 'automático acompanha o aparelho');
      await goto(p, '/#/perfil', '[data-set-theme]'); await p.click('[data-set-theme=light]'); await is(p, LIGHT, 'claro escolhido vence o aparelho'); await p.click('[data-set-theme=dark]'); await p.emulateMedia({ colorScheme: 'light' }); await is(p, DARK, 'escuro escolhido sem login');
      // Antes da primeira pintura: com o resto da página preso, o tema já está certo
      await p.route(/\/(site|admin)\/app\.js/, async (r) => { await new Promise((ok) => setTimeout(ok, 400)); await r.continue().catch(() => {}); });
      await p.reload({ waitUntil: 'commit' }); await p.waitForFunction(() => document.body); if (await p.evaluate(() => document.documentElement.dataset.theme) !== 'dark') say('tema', 'pisca claro ao abrir');
      await expect(p, '[data-set-theme=dark][aria-pressed=true]', 'escolha mostrada depois de recarregar'); await is(p, DARK, 'mantido ao recarregar');
      await goto(p, '/admin/', '[data-id]'); await is(p, LIGHT, 'a Gestão tem a própria preferência'); await p.click('[data-id]:has-text("Marina")'); await expect(p, '.stats', 'entrou');
      await goto(p, '/admin/#/conta', '[data-set-theme]'); await p.click('[data-set-theme=dark]'); await is(p, DARK, 'escuro na Gestão');
      // A escolha da administradora não muda a de mais ninguém, e sair da conta não apaga a do aparelho
      const v = await open(); await goto(v, '/', '.hero'); await is(v, LIGHT, 'outro visitante continua no claro'); await v.context().close();
      await p.click('#out'); await expect(p, '[data-id]', 'saiu'); await p.reload(); await expect(p, '[data-id]', 'entrada'); await is(p, DARK, 'mantido depois de sair');
      await goto(p, '/#/perfil', '[data-set-theme]'); await p.click('[data-set-theme=auto]'); await is(p, LIGHT, 'de volta ao automático'); await p.reload(); await expect(p, '[data-set-theme=auto][aria-pressed=true]', 'automático lembrado');
      // Cores de empresa extremas, nas telas em que a cor mais aparece
      const g = await open(); await goto(g, '/admin/', '[data-id]'); await g.click('[data-id]:has-text("Marina")'); await expect(g, '.stats', 'entrou');
      for (const c of ['#ffffff', '#fff200', '#000000', '#0a0a2a', '#ff0000', '#00ff66', '#808080']) {
        const r = await g.context().request.put(`${B}/api/staff/settings`, { data: { brandColor: c }, headers: { Origin: B } }); if (!r.ok()) say('tema', `cor ${c} recusada`);
        await g.goto(`${B}/admin/#/agenda`); await g.reload(); await expect(g, '.strip', 'agenda'); await check(g, `cor-${c.slice(1)}-gestao`);
        const x = await open(); await goto(x, '/', '.hero'); await check(x, `cor-${c.slice(1)}-inicio`); await x.click('[data-service=padrao]'); await x.click('[data-pro=any]'); await expect(x, '.time', 'horários'); await x.click('.time >> nth=0'); await check(x, `cor-${c.slice(1)}-horario`); await x.context().close();
      }
      await g.context().close(); await p.context().close();
    },
    /** Identidade TeuRitmo: marca no lugar certo, menu recolhível, troca rápida de tema e telas de carregamento, erro, sem conexão e textos longos. */
    async identidade() {
      const g = await open(), brand = (x) => x.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()), theme = (x) => x.evaluate(() => document.documentElement.dataset.theme), api = (x, m, path, data) => x.context().request[m](`${B}/api/staff/${path}`, { data, headers: { Origin: B } });
      await goto(g, '/admin/', '[data-id]'); if (!/teuritmo/i.test(await g.innerText('body')) || await g.locator('.motto').innerText() !== 'Teu negócio.\nTeu ritmo.') say('identidade', 'marca ou slogan fora da entrada');
      await g.click('[data-toggle-theme]:visible'); if (await theme(g) !== 'dark') say('tema', 'troca rápida na entrada'); await g.click('[data-id]:has-text("Marina")'); await expect(g, '.stats', 'entrou');
      if (await theme(g) !== 'dark') say('tema', 'escolha da entrada perdida ao entrar'); await g.click('[data-toggle-theme]:visible'); await g.reload(); await expect(g, '.stats', 'recarregou'); if (await theme(g) !== 'light') say('tema', 'troca rápida não foi lembrada');
      if (W >= 1100) { // menu recolhido: lembrado, com nome acessível em cada item
        const w = () => g.evaluate(() => document.querySelector('#side').offsetWidth), full = await w(); await g.click('[data-rail]'); if (await w() > 80 || full < 200) say('menu', `não recolheu: ${full} → ${await w()}`); await g.reload(); await expect(g, '.stats', 'recarregou'); if (await w() > 80) say('menu', 'não lembrou');
        for (const [name] of await g.locator('#side a:visible, #side button:visible').evaluateAll((l) => l.filter((x) => !(x.title || x.getAttribute('aria-label'))).map((x) => [x.outerHTML.slice(0, 80)]))) say('menu', `item sem nome: ${name}`);
        await check(g, 'gestao-menu-recolhido'); await g.click('#side a[title="Mais"]'); await expect(g, 'main a[href="#/servicos"]', 'cadastros com o menu recolhido'); await g.click('[data-rail]'); if (await w() < 200) say('menu', 'não expandiu');
      }
      if (!phone) { await g.goto(`${B}/admin/#/clientes`); await expect(g, '#list li', 'clientes'); await g.click('#topbar [data-new]'); await expect(g, 'dialog #q', 'agendar de qualquer tela'); await g.click('dialog [data-close] >> nth=0'); }
      // Textos no limite de tamanho
      const long = 'Instituto Interdisciplinar de Bem-Estar e Reabilitação Integr', before = (await (await api(g, 'get', 'catalog')).json()).settings; await api(g, 'put', 'settings', { name: long.slice(0, 60), brandColor: '#1d6b4f', headline: 'Atendimento individual com hora marcada, no seu tempo e do seu jeito aqui'.slice(0, 80), about: 'Texto de apresentação bem longo. '.repeat(12).trim() });
      const id = (await (await api(g, 'post', 'clients', { name: 'Maria Aparecida dos Santos Albuquerque de Vasconcelos Neta', phone: '11977776666', notes: 'Observação extensa sobre preferências. '.repeat(12) })).json()).id;
      await g.goto(`${B}/admin/#/clientes/${id}`); await g.reload(); await expect(g, '[data-client]', 'ficha'); await check(g, 'gestao-textos-longos'); if (await brand(g) !== '#b91c3c') say('identidade', `a Gestão perdeu o rubi: ${await brand(g)}`);
      const x = await open(); await goto(x, '/', '.hero'); if (await brand(x) !== '#1d6b4f') say('identidade', 'o Agendamento não usa a cor da empresa'); await check(x, 'agendamento-textos-longos');
      if (!/^powered by\s*teuritmo$/i.test((await x.innerText('#powered')).trim())) say('identidade', 'assinatura do produto'); if (/teuritmo/i.test(await x.innerText('main') + await x.title())) say('identidade', 'a marca do produto disputa com a do estabelecimento');
      await x.click('[data-toggle-theme]:visible'); await x.reload(); await expect(x, '.hero', 'recarregou'); if (await theme(x) !== 'dark') say('tema', 'troca rápida no Agendamento'); await x.click('[data-toggle-theme]:visible');
      // Carregando, falha e sem conexão, com o caminho de volta
      await x.route(/api\/availability/, async (q) => { await new Promise((ok) => setTimeout(ok, 1200)); await q.continue().catch(() => {}); }); await x.click('[data-service=padrao]'); await x.click('[data-pro=any]'); await expect(x, '.skeleton', 'carregando'); await check(x, 'agendamento-carregando'); await x.unroute(/api\/availability/); await expect(x, '.time', 'horários');
      quiet = true; await x.goto(`${B}/#/agendar`); await x.context().setOffline(true); await x.evaluate(() => { location.hash = '#/horarios'; }); await x.waitForTimeout(200); await x.evaluate(() => { location.hash = '#/agendar'; }); await x.waitForTimeout(300); await x.context().setOffline(false);
      await g.context().setOffline(true); await g.evaluate(() => { location.hash = '#/financeiro'; }); await expect(g, '[data-retry]', 'erro sem conexão'); await check(g, 'gestao-sem-conexao'); await g.context().setOffline(false); await g.click('[data-retry]'); await expect(g, '.amount b', 'voltou'); quiet = false;
      // Quem pediu menos movimento não vê animação
      await g.emulateMedia({ reducedMotion: 'reduce' }); await g.evaluate(() => { location.hash = '#/agenda'; }); await expect(g, '[data-block-new]', 'agenda'); await g.click('[data-block-new]'); const ms = await g.evaluate(() => parseFloat(getComputedStyle(document.querySelector('dialog[open]')).animationDuration)); if (ms > 0.001) say('movimento', `animação de ${ms}s com movimento reduzido`); await g.click('dialog [data-close] >> nth=0');
      await api(g, 'put', 'settings', { name: before.name, brandColor: before.brandColor, headline: before.headline, about: before.about }); await x.context().close(); await g.context().close();
    },
    /** Situações de borda achadas na revisão. */
    async bordas() {
      const p = await open(), slow = (re, ms) => p.route(re, async (r) => { await new Promise((ok) => setTimeout(ok, ms)); await r.continue().catch(() => {}); });
      await goto(p, '/admin/', '[data-id]'); await p.click('[data-id]:has-text("Marina")'); await expect(p, '.stats', 'entrou');
      // Resposta atrasada da tela anterior não pode desenhar sobre a atual
      await slow(/api\/staff\/(products|dashboard)$/, 700);
      await p.goto(`${B}/admin/#/produtos`); await p.waitForTimeout(150); await p.goto(`${B}/admin/#/servicos`); await p.waitForTimeout(1000);
      if (!(await p.innerText('#list')).includes('Atendimento padrão')) say('troca de tela', 'Serviços mostrou o conteúdo de Produtos');
      await p.goto(`${B}/admin/#/inicio`); await p.waitForTimeout(150); await p.goto(`${B}/admin/#/agenda`); await p.waitForTimeout(1000);
      if (await p.locator('.stats').count()) say('troca de tela', 'Agenda mostrou o Início');
      await p.unroute(/api\/staff\/(products|dashboard)$/);
      for (const h of ['clientes/%E0', 'colaboradores/naoexiste', 'permissoes/xyz', 'lixo/%']) { await p.goto(`${B}/admin/#/${h}`); await p.waitForTimeout(350); if ((await p.innerText('#view')).trim().length < 5) say(h, 'tela em branco'); }
      await goto(p, '/admin/#/colaboradores/naoexiste', ':text("Colaborador não encontrado")');
      // Registrar autorização pelo CRM não apaga as observações
      const S = p.context().request, all = (await (await S.get(`${B}/api/staff/crm/returns?cls=overdue&limit=200`)).json()).items.concat((await (await S.get(`${B}/api/staff/crm/returns?cls=inactive&limit=200`)).json()).items), c = all.find((x) => x.contact.code === 'no_consent');
      await S.patch(`${B}/api/staff/clients/${c.id}`, { data: { notes: 'ALERGIA' }, headers: { Origin: B } });
      await goto(p, '/admin/#/crm', '[data-v=inactive]'); if (c.cls === 'inactive') await p.click('[data-v=inactive]'); while (!await p.locator(`[data-auth="${c.id}"]`).count() && await p.locator('[data-more]').count()) await p.click('[data-more]');
      await p.click(`[data-auth="${c.id}"]`); await expect(p, 'dialog [name=consent]', 'autorização'); await p.selectOption('dialog [name=consent]', 'granted'); await p.click('dialog [type=submit]'); await toast(p, 'Cliente salvo');
      const now = await (await S.get(`${B}/api/staff/clients/${c.id}`)).json(); if (now.notes !== 'ALERGIA' || now.consent !== 'granted') say('crm', `observações perdidas ou autorização não salva (${now.notes}, ${now.consent})`);
      // Serviço desativado enquanto o cliente confirma
      const v = await open(); await goto(v, '/#/agendar/%', '[data-service]'); await v.click('[data-service=manutencao]'); await v.click('[data-pro=any]'); await v.click('.day:not(:disabled):not(:has-text("Lotado")):not(:has-text("Sem vaga")) >> nth=3'); await v.click('.time >> nth=0'); await v.click('[data-take]:visible'); await v.fill('#dn', 'Vera'); await v.click('dialog [type=submit]'); await expect(v, '#count b', 'reserva'); await v.fill('[name=phone]', '11900005555');
      await S.patch(`${B}/api/staff/services/manutencao`, { data: { active: false }, headers: { Origin: B } }); quiet = true; await v.click('[form=confirm]:visible'); await toast(v, 'disponível'); quiet = false; await expect(v, '[data-service=padrao]', 'volta à escolha do serviço'); await check(v, 'cliente-servico-saiu');
      // Voltar do navegador: uma etapa por vez, sem sair do agendamento
      const g = await open(); await goto(g, '/', '.hero'); await g.click('.cta'); await g.click('[data-service=padrao]'); await g.click('[data-pro=any]'); await expect(g, '.time', 'etapa 3');
      await g.goBack(); await expect(g, '[data-pro=any]', 'voltar da etapa 3 para a 2'); await g.goBack(); await expect(g, 'h1:has-text("Escolha o serviço")', 'voltar da etapa 2 para a 1'); await g.goBack(); await expect(g, '.hero', 'voltar da etapa 1 para o início'); await g.context().close();
      // Remarcação abandonada não contamina o próximo agendamento
      const m = await open(); await goto(m, '/', '.hero'); const demo = (await (await m.context().request.get(`${B}/api/catalog`)).json()).auth.demoUsers.find((u) => u.name === 'Ana Ribeiro'); await m.context().request.post(`${B}/api/auth/demo`, { data: { userId: demo.id }, headers: { Origin: B } });
      await m.reload(); await goto(m, '/#/horarios', '[data-move]'); await m.click('[data-move]'); await expect(m, 'h1:has-text("Escolha o novo horário")', 'remarcar'); await m.goBack(); await expect(m, '[data-move]', 'voltou para Meus horários'); await m.goto(`${B}/#/agendar`); await expect(m, 'h1:has-text("Escolha o serviço")', 'agendar começa do zero depois de desistir da remarcação'); await m.context().close();
      // Abrir o WhatsApp e não enviar não conta como contato; fechar sem responder exige registrar antes do próximo
      await goto(p, '/admin/#/crm', '.people-list li'); const w = await p.locator('.people-list li:has([data-contact])').first().locator('.title').innerText(), li = p.locator(`.people-list li:has-text("${w}")`), tap = async () => { const [x] = await Promise.all([p.context().waitForEvent('page'), p.click('#wa')]); await x.close().catch(() => {}); await expect(p, 'dialog:has-text("Como foi o contato")', 'pergunta do resultado'); await p.bringToFront(); };
      await li.locator('[data-contact]').click(); await tap(); await p.click('dialog header [data-close]'); await li.locator('[data-result]').waitFor(); await check(p, 'gestao-contato-sem-resultado');
      await li.locator('[data-result]').click(); await p.click('dialog [data-s=not_sent]'); await toast(p, 'nada foi enviado'); await li.locator('[data-contact]').waitFor();
      // Outra pessoa já está preparando: explica, sem abrir janela
      const j2 = await open(); await goto(j2, '/admin/', '[data-id]'); await j2.click('[data-id]:has-text("Júlia")'); await expect(j2, '.stats', 'recepção'); const cid = await li.getAttribute('data-client-row'); await j2.context().request.post(`${B}/api/staff/crm/contacts`, { data: { clientId: cid }, headers: { Origin: B } }); quiet = true; await li.locator('[data-contact]').click().catch(() => {}); await expect(p, 'dialog:has-text("Contato em andamento")', 'contato em andamento'); quiet = false; await p.click('dialog footer [data-close]'); await j2.context().close();
      // "Agendar mesmo assim" vale só para o horário mostrado: em outro horário, pergunta de novo
      const sent = [], replies = [[409, { error: 'O Google não respondeu.', code: 'external_unknown' }], [409, { error: 'Acabou de ser reservado.', code: 'slot_taken' }], [409, { error: 'O Google não respondeu.', code: 'external_unknown' }]];
      await p.route(/api\/staff\/bookings$/, (r) => { sent.push(r.request().postDataJSON()); const [status, body] = replies.shift(); return r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }); });
      await goto(p, '/admin/#/agenda', '.strip'); await p.click('[data-new]:visible'); await p.click('dialog [data-new]'); await p.fill('dialog [name=name]', 'Pessoa Nova'); await p.fill('dialog [name=phone]', '11900003333'); await p.selectOption('dialog [name=serviceId]', 'padrao'); await p.fill('dialog [name=day]', await p.evaluate(() => new Date(Date.now() + 9 * 864e5).toLocaleDateString('sv-SE'))); await p.waitForTimeout(400); quiet = true;
      await p.click('dialog .time >> nth=0'); await p.click('dialog [type=submit]'); await expect(p, '[data-decide]', 'pergunta sobre o Google'); await check(p, 'gestao-google-sem-resposta'); await p.click('[data-decide] button'); await toast(p, 'Acabou de ser reservado'); await p.waitForTimeout(400); await p.click('dialog .time >> nth=2'); await p.click('dialog [type=submit]'); await expect(p, '[data-decide]', 'pergunta de novo'); quiet = false;
      if (sent.map((x) => Boolean(x.skipExternal)).join() !== 'false,true,false') say('gestao', `"mesmo assim" vazou para outro horário: ${JSON.stringify(sent.map((x) => x.skipExternal))}`); await p.unroute(/api\/staff\/bookings$/); await p.click('dialog [data-close] >> nth=0');
      // Menu: a seção aberta pode ser fechada
      if (!phone && W >= 1100) { await goto(p, '/admin/#/servicos', '#list'); await p.click('[data-fold=Cadastros]'); if (await p.locator('#side a[href="#/servicos"]').count()) say('menu', 'Cadastros não fecha'); }
      // Reativar o único inativo não prende a lista no filtro
      await goto(p, '/admin/#/servicos', '#list'); await p.click('[data-c=off]'); await p.click('#list [data-id=manutencao]'); await p.click('dialog label:has([name=active])'); await p.click('dialog [type=submit]'); await toast(p, 'Serviço salvo'); await p.click('[data-c=off]'); await expect(p, '#list [data-id=padrao]', 'filtro de inativos desligável');
      // Dois clientes, o mesmo horário: só um passa
      const a = await open(), b = await open(); for (const [x, n] of [[a, 'Um'], [b, 'Dois']]) { await goto(x, '/', '.hero'); await x.context().request.post(`${B}/api/auth/demo`, { data: { name: `Cliente ${n}` }, headers: { Origin: B } }); await goto(x, '/#/agendar', '[data-service]'); await x.reload(); await x.click('[data-service=padrao]'); await x.click('[data-pro=rafael]'); await x.click('.day:not(:disabled):not(:has-text("Lotado")):not(:has-text("Sem vaga")) >> nth=4'); await expect(x, '.time', 'horários'); }
      const start = await a.getAttribute('.time >> nth=0', 'data-start'); await a.click(`[data-start="${start}"]`); await a.click('[data-take]:visible'); await expect(a, '#count b', 'primeiro reservou');
      try { await b.waitForFunction((t) => !document.querySelector(`[data-start="${t}"]`), start, { timeout: 5000 }); } catch { say('trava', 'o horário reservado continuou aparecendo para o segundo cliente'); }
      for (const x of [p, v, a, b]) await x.context().close();
    },
  };
  // Em sequência: cada fluxo usa os dados do servidor desta largura
  for (const [name, f] of Object.entries(flows)) if (!['bordas', 'tema'].includes(name) || [390, 1280].includes(W)) try { await f(); } catch (e) { say(name, `fluxo interrompido: ${e.message.replace(/\x1b\[\d+m/g, '').split('\n').slice(0, 12).join(' | ').slice(0, 700)} em ${e.stack.match(/ui\.e2e\.cjs:(\d+)/)?.[1]}`); for (const c of browser.contexts()) if (c.pages().some((x) => x.url().startsWith(B))) { await c.pages()[0].screenshot({ path: join(dir, `falha-${name}.png`) }).catch(() => {}); await c.close(); } }
  // Depois de um dia inteiro de uso pela interface, o banco precisa passar na conferência de backup
  const v = require('node:child_process').spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/backup.js', 'backup', `${server.db}.copia`, '--db', server.db], { cwd: join(__dirname, '../..'), env: { ...process.env, NT_IGNORE_DOTENV: '1' } });
  if (v.status) say('backup', `o banco usado pela interface foi rejeitado: ${v.stderr}`);
  server.stop();
  console.log(`${W} px: ${n} telas`);
}

(async () => {
  const browser = await chromium.launch(), queue = [...widths];
  await Promise.all(Array.from({ length: Math.min(queue.length, Math.max(1, cpus().length)) }, async () => { while (queue.length) await run(queue.shift(), browser); }));
  await browser.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'relatorio.txt'), problems.join('\n') || 'Sem problemas.');
  console.log(problems.length ? `\n${problems.length} problema(s):\n${problems.join('\n')}` : '\nSem problemas em nenhuma largura.');
  process.exitCode = problems.length ? 1 : 0;
})();
