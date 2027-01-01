// Horário em .ics: a agenda do próprio celular abre, guarda e avisa um dia e duas horas antes. Não depende de conta Google.
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
const text = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** Linhas de até 75 bytes, como o formato pede, sem partir um caractere no meio. */
function fold(line) {
  const out = []; let cur = '', size = 0;
  for (const ch of line) { const n = Buffer.byteLength(ch); if (size + n > 73) { out.push(cur); cur = ' '; size = 1; } cur += ch; size += n; }
  return [...out, cur].join('\r\n');
}
export function bookingIcs({ id, start, end, title, place, description, host }) {
  const alarm = (before) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text(title)}`, `TRIGGER:-${before}`, 'END:VALARM'];
  return `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TeuRitmo//Agenda//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT', `UID:${id}@${host}`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`,
    `SUMMARY:${text(title)}`, ...(place ? [`LOCATION:${text(place)}`] : []), ...(description ? [`DESCRIPTION:${text(description)}`] : []), ...alarm('P1D'), ...alarm('PT2H'), 'END:VEVENT', 'END:VCALENDAR'].map(fold).join('\r\n')}\r\n`;
}
