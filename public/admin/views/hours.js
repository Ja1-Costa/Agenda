// Editor de horários por dia da semana (colaborador e estabelecimento).
import { toMin, WEEK, WEEKDAYS } from '../../shared/core.js';
import { $, $$ } from '../../shared/ui.js';
import { TIMES } from '../../shared/staff/appointments.js';

const sel = (value, label) => `<select class="input" aria-label="${label}">${TIMES.map(([t]) => `<option ${t === value ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
export const pair = (a, b, what) => `<span class="pair grow">${sel(a, `${what}: início`)}<span class="small muted">às</span>${sel(b, `${what}: fim`)}</span>`;
export const hoursEditor = (h) => `<div class="hours-edit" data-field="hours">${WEEK.map((d) => `<div class="line" data-d="${d}"><label class="check"><input type="checkbox" ${h[d] ? 'checked' : ''} /><span>${WEEKDAYS[d]}</span></label><div ${h[d] ? '' : 'hidden'}>${pair(...(h[d] || ['09:00', '18:00']), WEEKDAYS[d])}</div></div>`).join('')}</div>`;
export function bindHours(root) { $('.hours-edit', root).addEventListener('change', (e) => { if (e.target.type === 'checkbox') e.target.closest('.line').lastElementChild.hidden = !e.target.checked; }); }
export function readHours(root) {
  const out = {};
  for (const l of $$('.hours-edit .line', root)) { const [a, b] = $$('select', l).map((s) => s.value); out[l.dataset.d] = $('input', l).checked ? [a, b] : null; if (out[l.dataset.d] && toMin(b) <= toMin(a)) throw Object.assign(new Error('Horário inválido'), { fields: { hours: `${WEEKDAYS[l.dataset.d]}: o fim precisa ser depois do início` } }); }
  return out;
}
