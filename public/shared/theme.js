// Aplica a identidade visual definida pelo administrador (cores, tema, cantos e fontes).
const hexToRgb = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const mix = ([r, g, b], [r2, g2, b2], t) => [r + (r2 - r) * t, g + (g2 - g) * t, b + (b2 - b) * t].map(Math.round);
const css = (rgb) => `rgb(${rgb.join(',')})`;
const luminance = ([r, g, b]) => {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

export function accentVars(hex, theme = 'dark') {
  const rgb = hexToRgb(/^#[0-9a-f]{6}$/i.test(hex) ? hex : '#e0a84f');
  const light = luminance(rgb) > 0.32;
  return {
    '--acc': css(rgb),
    // No tema claro, o tom "2" (usado em textos) escurece para manter contraste
    '--acc-2': css(theme === 'light' ? mix(rgb, [0, 0, 0], 0.48) : mix(rgb, [255, 255, 255], 0.38)),
    '--acc-rgb': rgb.join(', '),
    '--acc-ink': light ? css(mix(rgb, [0, 0, 0], 0.85)) : '#ffffff',
  };
}

export function applyTheme(settings, mode) {
  const root = document.documentElement;
  root.dataset.theme = settings.theme === 'light' ? 'light' : 'dark';
  root.dataset.radius = settings.radius || 'soft';
  root.dataset.font = settings.font || 'classic';
  root.dataset.mode = mode;
  const vars = accentVars(mode === 'tattoo' ? settings.accentTattoo : settings.accentBarber, settings.theme);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', settings.theme === 'light' ? '#f7f3ee' : '#0c0b0a');
}
