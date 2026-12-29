// Cor da marca → variáveis do design system, sempre com contraste legível (WCAG AA).
// Usado pelo servidor (/brand.css) e pelo navegador (prévia em Configurações).
const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hex = (c) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const lum = (c) => c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
export const contrast = (a, b) => { const [x, y] = [lum(a) + 0.05, lum(b) + 0.05]; return Math.max(x, y) / Math.min(x, y); };
const WHITE = [255, 255, 255], INK = [22, 24, 29];

export function brandVars(color) {
  const base = rgb(/^#[0-9a-f]{6}$/i.test(color) ? color : '#1f5f4a');
  const ink = contrast(base, WHITE) >= 4.5 ? WHITE : INK;
  // Versão para texto e ícones: escurece até ler bem sobre o fundo claro
  let strong = base;
  for (let t = 0; t <= 1 && contrast(strong, mix(WHITE, base, 0.1)) < 4.8; t += 0.04) strong = mix(base, INK, t);
  return { '--brand': hex(base), '--brand-ink': hex(ink), '--brand-strong': hex(strong), '--brand-soft': hex(mix(WHITE, base, 0.1)), '--brand-line': hex(mix(WHITE, base, 0.35)), '--brand-hover': hex(mix(base, ink === WHITE ? INK : WHITE, 0.14)) };
}
export const brandCss = (color) => `:root{${Object.entries(brandVars(color)).map(([k, v]) => `${k}:${v}`).join(';')}}`;
export function applyBrand(color, el = document.documentElement) { for (const [k, v] of Object.entries(brandVars(color))) el.style.setProperty(k, v); }
