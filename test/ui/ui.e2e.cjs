// Validação visual e funcional das duas interfaces em 6 resoluções (Playwright).
// Uso: npm run test:ui   (capturas em test-results/ui/<largura>x<altura>/)
//
// Para cada resolução:
//  - Site: início → agendar (profissional, serviço, horário) → login → confirmação → meus horários → remarcar → cancelar → perfil
//  - Painel: login → visão geral → agenda (detalhe, novo atendimento) → clientes (ficha) → CRM (WhatsApp + resultado)
//            → financeiro → comissões → administração → minha conta
// Verificações automáticas: rolagem horizontal involuntária, alvos de toque < 44 px (até 768 px de largura),
// erros de JavaScript na página e o link do WhatsApp gerado (wa.me com texto codificado).
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

// UI_SKIP_MAIN=1 roda só a checagem de contraste dos temas
const VIEWPORTS = process.env.UI_SKIP_MAIN ? [] : [[320, 568], [360, 800], [390, 844], [430, 932], [768, 1024], [1440, 900]];
const OUT = process.env.UI_OUT || join(__dirname, '../../test-results/ui');
const port = 6100 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${port}`;

const problems = [];
const note = (vp, where, msg) => problems.push(`[${vp}] ${where}: ${msg}`);

async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), 'agenda-ui-'));
  const proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: join(__dirname, '../..'),
    env: { ...process.env, NT_IGNORE_DOTENV: '1', PORT: String(port), BASE_URL: BASE, DB_FILE: join(dir, 'ui.db'), DEMO_MODE: 'true', GOOGLE_CLIENT_ID: '', ROOT_DOMAIN: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((res) => proc.stdout.on('data', (d) => d.toString().includes('Agenda em') && res()));
  return () => { proc.kill(); rmSync(dir, { recursive: true, force: true }); };
}

/** Rolagem horizontal e alvos de toque visíveis menores que 44 × 44. */
async function audit(page, vp, where, { touch }) {
  const r = await page.evaluate((checkTouch) => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const small = [];
    if (checkTouch) {
      const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], summary';
      for (const el of document.querySelectorAll(sel)) {
        const st = getComputedStyle(el);
        if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
        if (el.closest('[hidden], .sr-only, .skip-link, .modal-root:not(.open)')) continue;
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) continue; // fora da tela
        let target = box;
        if ((el.type === 'checkbox' || el.type === 'radio') && el.closest('label')) target = el.closest('label').getBoundingClientRect();
        if (el.closest('.switch')) target = el.closest('.switch-row, label')?.getBoundingClientRect() || box;
        if (el.closest('.input') && el.matches('input, select, textarea')) target = el.closest('.input').getBoundingClientRect();
        if (target.height < 43.5 || target.width < 43.5) small.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}"${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24)}" ${Math.round(target.width)}×${Math.round(target.height)}`);
      }
    }
    return { overflow, small: [...new Set(small)] };
  }, touch);
  if (r.overflow > 1) note(vp, where, `rolagem horizontal de ${r.overflow}px`);
  for (const s of r.small.slice(0, 8)) note(vp, where, `alvo de toque pequeno: ${s}`);
}

async function run() {
  const stop = await startServer();
  const browser = await chromium.launch();
  try {
    for (const [W, H] of VIEWPORTS) {
      const vp = `${W}x${H}`;
      const dir = join(OUT, vp);
      mkdirSync(dir, { recursive: true });
      const mobile = W < 800;
      const touch = W <= 768;
      const narrow = W <= 760; // mesmo breakpoint do CSS (navegação inferior, botão flutuante, cards)
      const ctx = await browser.newContext({ viewport: { width: W, height: H }, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 1 });
      await ctx.route(/https:\/\/(wa\.me|api\.whatsapp\.com)\/.*/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: 'WhatsApp (simulado no teste)' }));
      const page = await ctx.newPage();
      page.on('pageerror', (e) => note(vp, 'js', e.message));
      const shot = async (name, { full = false } = {}) => {
        await page.waitForTimeout(450); // espera animações de abertura terminarem
        await page.screenshot({ path: join(dir, `${name}.png`), fullPage: full });
      };
      const check = (where) => audit(page, vp, where, { touch });

      /* ── SITE ── */
      await page.goto(`${BASE}/`); await page.waitForSelector('.home-hero');
      await shot('site-01-inicio'); await check('site/início');
      await page.click('.hero-cta a[href="#agendar"]');
      await page.waitForSelector('[data-action=pick-pro]');
      await shot('site-02-profissional'); await check('site/profissional');
      await page.click('[data-action=pick-pro] >> nth=0');
      await page.waitForSelector('[data-action=pick-svc]');
      await shot('site-03-servico'); await check('site/serviço');
      await page.click('[data-action=pick-svc] >> nth=0');
      await page.waitForSelector('.slot.free:not(:disabled)');
      await page.click('.slot.free:not(:disabled) >> nth=0');
      await shot('site-04-horario'); await check('site/horário');
      // Barra fixa não pode cobrir o último horário: rola até o fim e confere se dá para tocar
      const covered = await page.evaluate(() => {
        const bar = document.querySelector('.book-bar'); const slots = [...document.querySelectorAll('.slot')];
        if (!bar || getComputedStyle(bar).position !== 'fixed' || !slots.length) return false;
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        const last = slots.at(-1).getBoundingClientRect();
        return last.bottom > bar.getBoundingClientRect().top + 2;
      });
      if (covered) note(vp, 'site/horário', 'barra fixa cobre o último horário mesmo rolando até o fim');
      await page.click('[data-action=take]');
      await page.waitForSelector('#demo-name');
      await shot('site-05-login'); await check('site/login');
      await page.fill('#demo-name', `Cliente ${vp}`);
      await page.click('#demo-signup button');
      await page.waitForSelector('#hold-timer');
      await page.fill('#f-phone', '11987654321');
      await shot('site-06-confirmar'); await check('site/confirmar');
      await page.click('[data-action=confirm]');
      await page.waitForSelector('.success');
      await shot('site-07-sucesso'); await check('site/sucesso');
      await page.click('a[href="#meus"]:visible >> nth=0');
      await page.waitForSelector('.mine-item');
      await shot('site-08-meus-horarios'); await check('site/meus horários');
      // Remarcar: escolhe outro horário e confirma a troca
      await page.click('[data-action=reschedule-mine] >> nth=0');
      await page.waitForSelector('.day');
      await page.click('.day:not(.off):not(.selected):not(:disabled) >> nth=0');
      await page.waitForSelector('.slot.free:not(:disabled)');
      await page.click('.slot.free:not(:disabled) >> nth=0');
      await page.click('[data-action=take]');
      await page.waitForSelector('#hold-timer');
      await page.click('[data-action=confirm]');
      await page.waitForSelector('.success h1:has-text("remarcado")');
      await page.click('a[href="#meus"]:visible >> nth=0');
      await page.waitForSelector('[data-action=cancel-mine]');
      await page.click('[data-action=cancel-mine] >> nth=0');
      await page.waitForSelector('.modal [data-role=yes]');
      await shot('site-09-cancelar'); await check('site/cancelar');
      await page.click('.modal [data-role=yes]');
      await page.waitForTimeout(800);
      await page.goto(`${BASE}/#perfil`); await page.waitForSelector('.profile-card');
      await shot('site-10-perfil'); await check('site/perfil');

      /* ── PAINEL ── */
      await page.goto(`${BASE}/painel/`); await page.waitForSelector('.demo-user');
      await shot('painel-01-login'); await check('painel/login');
      await page.click('.demo-user:has-text("Marina Prado")');
      await page.waitForSelector('#ov .kpis');
      await page.waitForTimeout(600);
      await shot('painel-02-visao-geral'); await check('painel/visão geral');
      await page.goto(`${BASE}/painel/#agenda`); await page.waitForSelector('.date-nav');
      await page.click('[data-action=day][data-dir="1"]');
      await page.waitForTimeout(900);
      await shot('painel-03-agenda'); await check('painel/agenda');
      if (await page.$('.appt:visible')) {
        await page.click('.appt:visible >> nth=0');
      } else {
        await page.click('.ev:visible >> nth=0');
      }
      await page.waitForSelector('.modal .action-grid');
      await shot('painel-04-atendimento'); await check('painel/atendimento');
      await page.click('.modal-close');
      await page.waitForTimeout(300);
      await page.click(narrow ? '.fab' : '.agenda-tools [data-action=new-booking]');
      await page.waitForSelector('#cl-search');
      await page.click('[data-pick=new]');
      await page.fill('#nc-name', `Walk-in ${vp}`);
      await page.fill('#nc-phone', `1198${String(W).padStart(3, '0')}${String(H).slice(0, 4)}`);
      // Procura um dia com horário livre (cada resolução já ocupou alguns)
      for (let i = 2; i < 14 && !(await page.$('#nb-slots .slot.free')); i++) {
        const d = new Date(Date.now() + i * 86400_000).toISOString().slice(0, 10);
        await page.fill('#nb-date', d);
        await page.dispatchEvent('#nb-date', 'change');
        await page.waitForTimeout(500);
      }
      await page.click('#nb-slots .slot.free >> nth=0');
      await shot('painel-05-novo-atendimento'); await check('painel/novo atendimento');
      await page.click('#nb-save');
      await page.waitForTimeout(1200);
      if (await page.$('#modal-root #nb-save')) note(vp, 'painel/novo atendimento', `não salvou: ${(await page.$$eval('.toast', (t) => t.map((x) => x.innerText))).join(' | ')}`);

      await page.goto(`${BASE}/painel/#clientes`); await page.waitForSelector(narrow ? '.client-card' : '.clients-table tbody tr');
      await shot('painel-06-clientes'); await check('painel/clientes');
      await page.click(narrow ? '.client-card >> nth=0' : '.clients-table tbody tr >> nth=0');
      await page.waitForSelector('.modal .stat-grid');
      await shot('painel-07-ficha-cliente'); await check('painel/ficha do cliente');
      await page.click('.modal-close');

      await page.goto(`${BASE}/painel/#crm`); await page.waitForSelector('.opp');
      await shot('painel-08-crm'); await check('painel/crm');
      await page.click('[data-action=toggle-filters]');
      await shot('painel-09-crm-filtros'); await check('painel/crm filtros');
      await page.click('[data-action=toggle-filters]');
      await page.click('.opp [data-action=contact] >> nth=0');
      await page.waitForSelector('#wa-open');
      await page.fill('#wa-msg', `Olá! Teste de mensagem editada ${vp} — horários: [link]`);
      await shot('painel-10-whatsapp'); await check('painel/whatsapp');
      const href = await page.getAttribute('#wa-open', 'href');
      const u = new URL(href);
      if (u.hostname !== 'wa.me' || !/^\/\d{12,13}$/.test(u.pathname) || !u.searchParams.get('text')?.includes(`editada ${vp}`)) note(vp, 'painel/whatsapp', `link inválido: ${href}`);
      // Abre (nova aba = WhatsApp), volta e registra o resultado
      const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null), page.click('#wa-open')]);
      if (popup) await popup.close();
      await page.waitForSelector('#rs-status');
      await shot('painel-11-resultado-contato'); await check('painel/resultado do contato');
      await page.click('#rs-status [data-v=awaiting]');
      await page.click('#rs-next [data-d="3"]');
      await page.click('#rs-save');
      await page.waitForTimeout(500);
      await page.click('[data-action=tab][data-tab=espera]');
      await page.waitForTimeout(700);
      await shot('painel-12-lista-espera'); await check('painel/lista de espera');

      await page.goto(`${BASE}/painel/#financeiro`); await page.waitForSelector('.kpis');
      await page.waitForTimeout(500);
      await shot('painel-13-financeiro'); await check('painel/financeiro');
      await page.goto(`${BASE}/painel/#comissoes`); await page.waitForSelector('.cm-card');
      await shot('painel-14-comissoes'); await check('painel/comissões');
      await page.goto(`${BASE}/painel/#admin`); await page.waitForSelector('.preview-card');
      await shot('painel-15-administracao'); await check('painel/administração');
      await page.click('[data-action=tab][data-tab=equipe]');
      await page.waitForSelector('#inv-form');
      await shot('painel-16-equipe'); await check('painel/equipe');
      if (narrow) {
        await page.click('.bottom-nav [data-action=more]');
        await page.waitForSelector('.more-list');
        await shot('painel-17-mais'); await check('painel/mais');
        await page.click('.modal-close');
      }
      await page.goto(`${BASE}/painel/#conta`); await page.waitForSelector('#mfa-card');
      await shot('painel-18-minha-conta'); await check('painel/minha conta');
      await ctx.close();
      console.log(`✓ ${vp}`);
    }

    /* ── Temas claro e escuro: contraste dos textos (WCAG AA ≥ 4,5:1; títulos grandes ≥ 3:1) ── */
    for (const [W, H, theme] of [[390, 844, 'light'], [1440, 900, 'light'], [390, 844, 'dark']]) {
      const vp = `${W}x${H}-${theme === 'light' ? 'claro' : 'escuro'}`;
      const dir = join(OUT, vp);
      mkdirSync(dir, { recursive: true });
      const ctx = await browser.newContext({ viewport: { width: W, height: H }, isMobile: W < 800, hasTouch: W < 800 });
      await ctx.route(/https:\/\/(wa\.me|api\.whatsapp\.com)\/.*/, (r) => r.fulfill({ status: 200, body: 'ok' }));
      const page = await ctx.newPage();
      page.on('pageerror', (e) => note(vp, 'js', e.message));
      await page.goto(`${BASE}/painel/`); await page.waitForSelector('.demo-user');
      await page.click('.demo-user:has-text("Marina Prado")'); await page.waitForSelector('#ov .kpis');
      await page.evaluate((t) => fetch('/api/painel/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: t }) }), theme);
      const screens = [['site-inicio', `${BASE}/`, '.home-hero'], ['site-horarios', `${BASE}/#agendar`, '.pro-card'], ['painel-visao-geral', `${BASE}/painel/#inicio`, '#ov .kpis'],
        ['painel-agenda', `${BASE}/painel/#agenda`, '.date-nav'], ['painel-crm', `${BASE}/painel/#crm`, '.opp'], ['painel-clientes', `${BASE}/painel/#clientes`, W < 800 ? '.client-card' : '.clients-table']];
      for (const [name, url, sel] of screens) {
        await page.goto(url); await page.waitForSelector(sel); await page.waitForTimeout(500);
        await page.screenshot({ path: join(dir, `${name}.png`) });
        const bad = await page.evaluate(() => {
          const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(',').map(Number); return { r, g, b, a }; };
          const lum = ({ r, g, b }) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
          const bgOf = (el) => {
            const layers = [];
            for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 0.95) break; } }
            let base = { r: 255, g: 255, b: 255 };
            for (const c of layers.reverse()) base = { r: c.r * c.a + base.r * (1 - c.a), g: c.g * c.a + base.g * (1 - c.a), b: c.b * c.a + base.b * (1 - c.a) };
            return base;
          };
          const out = [];
          for (const el of document.querySelectorAll('body *')) {
            if (!el.childNodes.length || ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
            const st = getComputedStyle(el);
            if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) < 0.9 || el.closest('[disabled], .past, .off, .busy, .sk, .bg-glow')) continue;
            const r = el.getBoundingClientRect();
            if (!r.width || r.bottom < 0 || r.top > innerHeight) continue;
            // Texto sobre gradiente (botões principais, selos): o cálculo por cor sólida não se aplica; conferido nas capturas
            let grad = false;
            for (let e = el, i = 0; e && i < 4; e = e.parentElement, i++) if (getComputedStyle(e).backgroundImage.includes('gradient') && getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)') { grad = true; break; }
            if (grad) continue;
            const fg = parse(st.color); if (!fg) continue;
            const bg = bgOf(el);
            const [a, b] = [lum(fg) + 0.05, lum(bg) + 0.05];
            const ratio = Math.max(a, b) / Math.min(a, b);
            const large = parseFloat(st.fontSize) >= 24 || (parseFloat(st.fontSize) >= 18.6 && Number(st.fontWeight) >= 700);
            if (ratio < (large ? 3 : 4.5)) out.push(`"${el.textContent.trim().slice(0, 30)}" ${ratio.toFixed(2)}:1`);
          }
          return [...new Set(out)].slice(0, 6);
        });
        for (const b of bad) note(vp, name, `contraste baixo: ${b}`);
      }
      await page.evaluate(() => fetch('/api/painel/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme: 'dark' }) }));
      await ctx.close();
      console.log(`✓ ${vp}`);
    }
  } finally {
    await browser.close();
    stop();
  }
  writeFileSync(join(OUT, 'relatorio.txt'), problems.join('\n') || 'Sem problemas encontrados.');
  if (problems.length) { console.log(`\n${problems.length} problema(s):\n${problems.join('\n')}`); process.exitCode = 1; }
  else console.log('\nSem problemas: sem rolagem horizontal, alvos de toque ≥ 44 px, contraste AA nos dois temas, sem erros de JS.');
}

run().catch((e) => { console.error(e); process.exit(1); });
