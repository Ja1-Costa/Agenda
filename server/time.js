export const MIN = 60_000;
export const UNIT_MIN = 15;                 // granularidade do lock de horários
export const UNIT_MS = UNIT_MIN * MIN;

export const pad = (n) => String(n).padStart(2, '0');
export const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const fromMin = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const atMinutes = (day, min) => { const x = startOfDay(day); x.setMinutes(min); return x; };
export const minutesOfDay = (d) => d.getHours() * 60 + d.getMinutes();
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
export const startOfWeek = (d) => { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); };
export const overlaps = (aS, aE, bS, bE) => aS < bE && aE > bS;

/** Unidades de 15 min cobertas por um intervalo [start, end). */
export const unitsOf = (start, end) => {
  const out = [];
  for (let u = Math.floor(start / UNIT_MS); u * UNIT_MS < end; u++) out.push(u);
  return out;
};
