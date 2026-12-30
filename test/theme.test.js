// Cor da empresa legível nos dois temas, para qualquer cor escolhida (WCAG AA).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { brandCss, brandVars, RUBY } from '../public/shared/brand.js';

const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a) + 0.05, lum(b) + 0.05]; return Math.max(x, y) / Math.min(x, y); };
const css = readFileSync(new URL('../public/shared/tokens.css', import.meta.url), 'utf8');
const tokens = (t) => Object.fromEntries([...css.slice(css.indexOf(`[data-theme=${t}] {`)).split('}')[0].matchAll(/(--[\w-]+): (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));

test('cor da empresa: botão, link, destaque e seleção legíveis em claro e escuro, em 4.100 cores', () => {
  const steps = Array.from({ length: 16 }, (_, i) => (i * 17).toString(16).padStart(2, '0')), colors = [RUBY];
  for (const r of steps) for (const g of steps) for (const b of steps) colors.push(`#${r}${g}${b}`);
  for (const dark of [false, true]) {
    const { '--surface': page, '--bg': canvas } = tokens(dark ? 'dark' : 'light');
    for (const c of colors) {
      const v = brandVars(c, dark), at = `${c} no ${dark ? 'escuro' : 'claro'}`;
      assert.ok(ratio(v['--brand'], v['--brand-ink']) >= 4.5, `botão ${at}`);
      assert.ok(ratio(v['--brand-hover'], v['--brand-ink']) >= 4.5, `botão com o cursor em cima ${at}`);
      assert.ok(ratio(v['--brand-strong'], page) >= 4.5 && ratio(v['--brand-strong'], v['--brand-soft']) >= 4.5, `link ${at}`);
      assert.ok(ratio(v['--brand-strong'], canvas) >= 4.5, `link no fundo da página ${at}`);
      assert.ok(ratio(v['--brand-edge'], page) >= 3, `contorno do que está selecionado ${at}`);
    }
  }
  assert.equal(brandVars('#7a1f5c')['--brand'], '#7a1f5c', 'cor legível não é alterada');
});

test('textos e situações do sistema passam no contraste mínimo nos dois temas', () => {
  for (const t of ['light', 'dark']) {
    const k = tokens(t);
    for (const [fg, ...bgs] of [['--ink', '--bg', '--surface', '--surface-2'], ['--ink-2', '--bg', '--surface', '--surface-2'], ['--ink-3', '--bg', '--surface', '--surface-2'], ['--ok', '--ok-bg', '--surface'], ['--warn', '--warn-bg', '--surface'], ['--bad', '--bad-bg', '--surface'], ['--info', '--info-bg'], ['--on-solid', '--bad-solid', '--toast']]) for (const bg of bgs) assert.ok(ratio(k[fg], k[bg]) >= 4.5, `${fg} sobre ${bg} no ${t}: ${ratio(k[fg], k[bg]).toFixed(2)}`);
    for (const [bg, fg] of [['--heat-0', '--ink-2'], ['--heat-1', '--heat-ink'], ['--heat-2', '--heat-ink'], ['--heat-3', '--on-solid'], ['--heat-4', '--heat-ink-strong']]) assert.ok(ratio(k[fg], k[bg]) >= 4.5, `mapa de ocupação: ${fg} sobre ${bg} (${t}): ${ratio(k[fg], k[bg]).toFixed(2)}`);
    assert.ok(ratio(k['--field'], k['--surface']) >= 3, `contorno dos campos (${t}): ${ratio(k['--field'], k['--surface']).toFixed(2)}`);
    assert.ok(ratio(k['--placeholder'], k['--surface']) >= 4.5, `exemplo nos campos (${t})`);
  }
});

test('nenhuma cor fixa fora dos tokens, e nenhum filtro de inversão', () => {
  for (const f of ['shared/ui.css', 'site/site.css', 'admin/admin.css']) {
    const s = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').replace(/url\("data:[^"]*"\)/g, '');
    assert.deepEqual(s.match(/#[0-9a-f]{3,8}\b|rgba?\(|invert\(/gi) || [], [], f);
  }
  assert.match(brandCss('#123456'), /\[data-theme=dark\]/);
  for (const f of ['index.html', 'admin/index.html']) { const h = readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'); assert.ok(h.indexOf('theme.js') < h.indexOf('stylesheet'), `${f}: tema antes do CSS`); }
});

test('identidade TeuRitmo: paleta oficial, rubi como padrão e erro com outro tom', () => {
  const [l, d] = ['light', 'dark'].map(tokens);
  assert.deepEqual([l['--brand'], l['--brand-2'], d['--brand'], d['--brand-2']], ['#b91c3c', '#e33c58', '#b91c3c', '#e33c58']);
  assert.deepEqual([l['--ink'], l['--surface'], l['--bg'], d['--bg'], d['--surface'], d['--line'], d['--ink']], ['#141012', '#ffffff', '#f8f7f7', '#141012', '#211c20', '#352e33', '#ffffff']);
  for (const [t, dark] of [[l, false], [d, true]]) for (const [k, v] of Object.entries(brandVars(RUBY, dark))) assert.equal(t[k], v, `${k}: o padrão da Gestão é o mesmo cálculo`);
  const hue = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), c = mx - Math.min(r, g, b); return (60 * (mx === r ? (g - b) / c : mx === g ? 2 + (b - r) / c : 4 + (r - g) / c) + 360) % 360; };
  for (const t of [l, d]) { const gap = Math.abs(hue(t['--bad']) - hue(t['--brand-strong'])); assert.ok(Math.min(gap, 360 - gap) >= 24, 'erro não se confunde com a marca'); }
});
