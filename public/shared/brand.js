// Cor da marca → variáveis do design system, sempre com contraste legível (WCAG AA).
// Usado pelo servidor (/brand.css) e pelo navegador (prévia em Configurações).
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const lum = (c) => c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
export const contrast = (a, b) => { const [x, y] = [lum(a) + 0.05, lum(b) + 0.05]; return Math.max(x, y) / Math.min(x, y); };
const WHITE = [255, 255, 255], INK = [20, 16, 18], PAPER = [248, 247, 247]; // branco, preto e fundo claro oficiais
const DARK = [33, 28, 32]; // --surface do tema escuro
/** Rubi TeuRitmo: identidade da Gestão e padrão de quem ainda não escolheu uma cor. */
export const RUBY = '#b91c3c';
const RUBY_2 = [227, 60, 88];
/** Clareia mantendo o tom: primeiro aviva a própria cor, só depois mistura branco. */
const lift = (c, t) => { const top = Math.max(...c), full = top && top < 217 ? c.map((x) => (x * 217) / top) : c; return t <= 0.5 ? mix(c, full, t * 2) : mix(full, WHITE, (t - 0.5) * 2); };
const lifted = (from, ok) => { let c = from; for (let t = 0; t <= 1 && !ok(c); t += 0.02) c = lift(from, t); return ok(c) ? c : WHITE; };
const until = (from, to, ok) => { let c = from; for (let t = 0; t <= 1 && !ok(c); t += 0.04) c = mix(from, to, t); return c; };
const inkOn = (bg) => (contrast(bg, WHITE) >= 4.5 ? WHITE : contrast(bg, INK) >= contrast(bg, WHITE) ? INK : WHITE);

/** Variações da cor da empresa para um tema. A cor escolhida só muda o quanto for preciso para dar para ler e enxergar. */
export function brandVars(color, dark = false) {
  const picked = rgb(/^#[0-9a-f]{6}$/i.test(color) ? color : RUBY), page = dark ? DARK : WHITE, far = dark ? WHITE : INK;
  // No escuro, uma cor quase preta sumiria no fundo: clareia até se destacar
  let base = dark ? lifted(picked, (c) => contrast(c, DARK) >= 2.4) : picked;
  if (contrast(base, inkOn(base)) < 4.6) base = until(base, far, (c) => contrast(c, inkOn(c)) >= 4.6);
  const ink = inkOn(base), soft = mix(page, base, dark ? 0.2 : 0.1);
  const clear = (c) => contrast(c, soft) >= 4.8 && contrast(c, page) >= 4.8 && (dark || contrast(c, PAPER) >= 4.6), strong = dark ? lifted(base, clear) : until(base, far, clear);
  // Contorno do que está selecionado ou ligado: sempre se separa do fundo, mesmo com cor muito clara ou muito escura
  const edge = dark ? lifted(base, (c) => contrast(c, page) >= 3.2) : until(base, far, (c) => contrast(c, page) >= 3.1);
  const second = hex(picked) === RUBY ? RUBY_2 : lift(base, 0.56); // segundo tom, só para a arte da abertura e gráficos
  return Object.fromEntries(Object.entries({
    '--brand': base, '--brand-ink': ink, '--brand-strong': strong, '--brand-soft': soft, '--brand-line': mix(page, base, dark ? 0.5 : 0.35), '--brand-edge': edge,
    '--brand-hover': mix(base, ink === WHITE ? INK : WHITE, 0.14), '--brand-2': second,
  }).map(([k, c]) => [k, hex(c)]));
}
const rules = (color, dark) => Object.entries(brandVars(color, dark)).map(([k, v]) => `${k}:${v}`).join(';');
/** `scope`: limita a um pedaço da tela (prévia em Identidade). */
export const brandCss = (color, scope = '') => (scope ? `${scope} [data-theme=light]{${rules(color)}}${scope} [data-theme=dark]{${rules(color, true)}}` : `:root,[data-theme=light]{${rules(color)}}[data-theme=dark]{${rules(color, true)}}`);
export function applyBrand(color, scope = '') {
  const id = scope ? 'brand-preview' : 'brand-live';
  let el = document.getElementById(id);
  if (!el) { el = document.createElement('style'); el.id = id; document.head.append(el); }
  el.textContent = brandCss(color, scope);
}
