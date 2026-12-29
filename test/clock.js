// Desloca o relógio dos testes e dos servidores que eles sobem, para provar que nada depende da hora ou do dia.
// Uso: TIME_SHIFT_MIN=-600 NODE_OPTIONS="--import ./test/clock.js" npm test   (minutos somados à hora atual)
const Real = globalThis.Date, shift = (Number(process.env.TIME_SHIFT_MIN) || 0) * 60_000;
if (shift) {
  globalThis.Date = class Date extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + shift); }
    static now() { return Real.now() + shift; }
  };
}
