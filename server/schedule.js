// Uma pergunta só, usada em toda gravação: neste instante, o profissional atende neste intervalo?
// Confere expediente, intervalos e ausências com os dados ATUAIS do banco. Conflito com outro horário é da trava (slot_units).
import { db } from './db.js';
import { dayKey, MIN, minutesOfDay, toMin } from './time.js';

/** null = atende. Senão, o motivo em uma frase. */
export function whyNot(pro, start, end) {
  const at = new Date(start), date = dayKey(at), from = minutesOfDay(at), to = from + (end - start) / MIN, h = pro.hours[at.getDay()];
  if (!h) return 'O profissional não atende mais neste dia da semana.';
  if (from < toMin(h[0]) || to > toMin(h[1])) return 'O horário de atendimento do profissional mudou.';
  if (pro.breaks.some(([a, b]) => from < toMin(b) && to > toMin(a))) return 'O profissional passou a ter um intervalo neste horário.';
  if (db.prepare('SELECT 1 FROM time_off WHERE pro_id = ? AND date_from <= ? AND date_to >= ?').get(pro.id, date, date)) return 'O profissional ficou indisponível neste dia.';
  return null;
}
