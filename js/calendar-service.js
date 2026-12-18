// Camada única de agenda usada pela interface.
// Se o Google estiver conectado, lê/grava no Google Agenda;
// caso contrário usa um "backend" de demonstração no localStorage.
import { CONFIG } from './config.js';
import { CATEGORIES, PROFESSIONALS, SERVICES, proById, serviceById } from './data.js';
import { GoogleCalendar } from './google-calendar.js';
import { addDays, addMinutes, atMinutes, overlaps, rng, startOfDay, toMin } from './utils.js';

/* ───────────── Modelo normalizado ─────────────
 * {
 *   id, proId, serviceId, start: Date, end: Date,
 *   clientName, clientPhone, clientEmail, notes, placement, size,
 *   price, external (evento que não foi criado pelo app), title, link, source
 * }
 */

/* ───────────── Demo (localStorage) ───────────── */
const DEMO_KEY = 'nt.demo.appointments.v1';

const FIRST = ['Ana', 'Bruno', 'Carla', 'Diego', 'Eduarda', 'Felipe', 'Gabriel', 'Helena', 'Igor', 'Júlia', 'Lucas', 'Marina', 'Nicolas', 'Paula', 'Renan', 'Sofia', 'Thiago', 'Vitória'];
const LAST = ['Almeida', 'Barbosa', 'Costa', 'Ferraz', 'Lima', 'Moura', 'Pires', 'Ramos', 'Santos', 'Teixeira'];

function seedDemo() {
  const rand = rng(20261124);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const list = [];
  const today = startOfDay(new Date());
  for (const pro of PROFESSIONALS) {
    const services = SERVICES.filter((s) => s.category === pro.category);
    for (let d = -6; d <= 14; d++) {
      const day = addDays(today, d);
      const hours = pro.hours[day.getDay()];
      if (!hours) continue;
      const [open, close] = hours.map(toMin);
      let t = open;
      while (t < close) {
        const svc = pick(services);
        const fill = pro.category === 'barber' ? 0.45 : 0.4;
        const start = atMinutes(day, t);
        const end = addMinutes(start, svc.duration);
        const inBreak = pro.breaks.some(([a, b]) => overlaps(start, end, atMinutes(day, toMin(a)), atMinutes(day, toMin(b))));
        if (t + svc.duration <= close && !inBreak && rand() < fill) {
          list.push({
            id: `demo-${pro.id}-${d}-${t}`, proId: pro.id, serviceId: svc.id,
            start: start.toISOString(), end: end.toISOString(),
            clientName: `${pick(FIRST)} ${pick(LAST)}`,
            clientPhone: `(11) 9${Math.floor(1000 + rand() * 8999)}-${Math.floor(1000 + rand() * 8999)}`,
            clientEmail: '', notes: '', price: svc.price,
          });
          t += svc.duration;
        } else {
          t += pro.slotStep * (1 + Math.floor(rand() * 3));
        }
      }
    }
    // Um bloqueio pessoal para mostrar eventos "externos"
    const day = addDays(today, 2);
    if (pro.hours[day.getDay()]) {
      list.push({ id: `demo-block-${pro.id}`, proId: pro.id, external: true, title: 'Compromisso pessoal',
        start: atMinutes(day, toMin('16:00')).toISOString(), end: atMinutes(day, toMin('17:30')).toISOString() });
    }
  }
  return list;
}

// localStorage pode estar indisponível (modo privado, iframes com sandbox):
// nesse caso os dados ficam só em memória durante a visita.
let memory = null;
const storage = {
  get() { try { return localStorage.getItem(DEMO_KEY); } catch { return memory; } },
  set(v) { memory = v; try { localStorage.setItem(DEMO_KEY, v); } catch { /* só memória */ } },
  clear() { memory = null; try { localStorage.removeItem(DEMO_KEY); } catch { /* só memória */ } },
};

const demo = {
  load() {
    let raw = storage.get();
    if (!raw) { raw = JSON.stringify(seedDemo()); storage.set(raw); }
    return JSON.parse(raw).map((a) => ({ ...a, start: new Date(a.start), end: new Date(a.end), source: 'demo' }));
  },
  save(list) { storage.set(JSON.stringify(list)); },
  reset() { storage.clear(); },
};

/* ───────────── Google ⇄ modelo ───────────── */
function fromGoogle(ev) {
  const p = ev.extendedProperties?.private || {};
  const isApp = p.app === CONFIG.APP_TAG;
  const allDay = !ev.start?.dateTime;
  const start = allDay ? new Date(`${ev.start.date}T00:00:00`) : new Date(ev.start.dateTime);
  const end = allDay ? new Date(`${ev.end.date}T00:00:00`) : new Date(ev.end.dateTime);
  return {
    id: ev.id, source: 'google', link: ev.htmlLink,
    start, end, allDay,
    transparent: ev.transparency === 'transparent',
    external: !isApp,
    title: ev.summary || 'Ocupado',
    proId: p.proId, serviceId: p.serviceId,
    clientName: p.clientName, clientPhone: p.clientPhone, clientEmail: p.clientEmail,
    notes: p.notes, placement: p.placement, size: p.size,
    price: p.price ? Number(p.price) : 0,
  };
}

function toGoogle(pro, svc, start, client) {
  const end = addMinutes(start, svc.duration);
  const lines = [
    `Serviço: ${svc.name}`,
    `Profissional: ${pro.name}`,
    `Cliente: ${client.name}`,
    `Telefone: ${client.phone}`,
    client.email && `E-mail: ${client.email}`,
    client.placement && `Local do corpo: ${client.placement}`,
    client.size && `Tamanho aprox.: ${client.size}`,
    client.notes && `\nObservações:\n${client.notes}`,
    '\n— Agendado via Navalha & Tinta',
  ].filter(Boolean);

  return {
    summary: `${svc.name} · ${client.name}`,
    description: lines.join('\n'),
    start: { dateTime: start.toISOString(), timeZone: CONFIG.TIMEZONE },
    end: { dateTime: end.toISOString(), timeZone: CONFIG.TIMEZONE },
    colorId: CATEGORIES[pro.category].gcalColorId,
    attendees: client.email ? [{ email: client.email, displayName: client.name }] : undefined,
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 60 }, { method: 'email', minutes: 24 * 60 }] },
    extendedProperties: {
      private: {
        app: CONFIG.APP_TAG, proId: pro.id, serviceId: svc.id, price: String(svc.price),
        clientName: client.name, clientPhone: client.phone, clientEmail: client.email || '',
        notes: client.notes || '', placement: client.placement || '', size: client.size || '',
      },
    },
  };
}

/* ───────────── API pública ───────────── */
export const Calendar = {
  get mode() { return GoogleCalendar.connected ? 'google' : 'demo'; },

  /** Lista os compromissos de um profissional entre duas datas. */
  async list(pro, from, to) {
    if (this.mode === 'google') {
      const events = await GoogleCalendar.listEvents(pro.calendarId, from, to);
      return events
        .map(fromGoogle)
        .filter((a) => !a.transparent)
        // Na mesma agenda, eventos do app de outro profissional não bloqueiam este.
        .filter((a) => a.external || a.proId === pro.id);
    }
    return demo.load().filter((a) => a.proId === pro.id && overlaps(a.start, a.end, from, to));
  },

  /** Cria o agendamento. Revalida conflito antes de gravar. */
  async create(proId, serviceId, start, client) {
    const pro = proById(proId), svc = serviceById(serviceId);
    const end = addMinutes(start, svc.duration);
    const existing = await this.list(pro, startOfDay(start), addDays(startOfDay(start), 1));
    if (existing.some((a) => overlaps(start, end, a.start, a.end))) {
      const err = new Error('Esse horário acabou de ser ocupado. Escolha outro, por favor.');
      err.code = 'conflict';
      throw err;
    }

    if (this.mode === 'google') {
      const ev = await GoogleCalendar.insertEvent(pro.calendarId, toGoogle(pro, svc, start, client));
      return fromGoogle(ev);
    }

    const appt = {
      id: `demo-${Date.now()}`, proId, serviceId, start, end, price: svc.price,
      clientName: client.name, clientPhone: client.phone, clientEmail: client.email,
      notes: client.notes, placement: client.placement, size: client.size, source: 'demo',
    };
    const all = demo.load();
    all.push(appt);
    demo.save(all);
    return appt;
  },

  async remove(appt) {
    if (appt.source === 'google') {
      return GoogleCalendar.deleteEvent(proById(appt.proId)?.calendarId || 'primary', appt.id);
    }
    demo.save(demo.load().filter((a) => a.id !== appt.id));
  },

  resetDemo() { demo.reset(); },
};

/** Link "Adicionar ao Google Agenda" (funciona mesmo sem API). */
export function googleTemplateLink(appt) {
  const svc = serviceById(appt.serviceId), pro = proById(appt.proId);
  const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${svc.name} com ${pro.name}`,
    dates: `${f(appt.start)}/${f(appt.end)}`,
    details: `Agendado via Navalha & Tinta.\nProfissional: ${pro.name}`,
    ctz: CONFIG.TIMEZONE,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}
