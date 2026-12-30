// Marca TeuRitmo. Geometria única para tela, ícones do aplicativo e arte de fundo: três peças de quadrante sobre o mesmo eixo,
// medidas no logotipo oficial. Não redesenhar: qualquer uso parte daqui.
export const PARTS = {
  arc: 'M0 63A39.5 43.5 0 0 1 39.5 19.5V39A19.7 24 0 0 0 19.8 63Z',      // faixa que sobe
  crest: 'M39.5 0A37.5 38 0 0 1 77 38H58.8A19.3 18.7 0 0 0 39.5 19.3Z',  // faixa que continua
  core: 'M39.5 38H58.8A19.3 19.5 0 0 1 39.5 57.5Z',                      // quarto de disco no encontro
};
/** Só o símbolo. As cores vêm dos tokens --logo-1 e --logo-2. */
export const symbol = (cls = '') => `<svg class="symbol ${cls}" viewBox="0 0 77 63" aria-hidden="true"><path class="p1" d="${PARTS.arc}"/><path class="p2" d="${PARTS.crest}"/><path class="p1" d="${PARTS.core}"/></svg>`;
/** Símbolo e nome do produto. */
export const lockup = (cls = '') => `<span class="lockup ${cls}">${symbol()}<span class="wordmark">teuritmo</span></span>`;
/** Arte de fundo: as duas faixas do símbolo, ampliadas e recortadas pela moldura. */
export const arcs = (cls = '') => `<svg class="arcs ${cls}" viewBox="0 0 77 63" preserveAspectRatio="xMaxYMid slice" aria-hidden="true"><path class="p1" d="${PARTS.arc}"/><path class="p2" d="${PARTS.crest}"/></svg>`;
