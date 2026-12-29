// Configuração inicial: o que falta para o cliente conseguir agendar, pelas MESMAS regras do catálogo público.
import { anyBookable } from './booking.js';
import { publicOffer } from './catalog.js';
import { db, DEFAULT_SETTINGS, EST, getPros, getServices, getSettings, setupDone } from './db.js';

export function setupStatus(ctx) {
  if (!ctx.perms.has('catalog.manage')) return null;
  const s = getSettings(EST), saved = setupDone(EST), offer = publicOffer(), bookable = anyBookable(offer);
  const services = getServices(EST).length, pros = getPros(EST);
  const has = (table) => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE establishment_id = ? LIMIT 1`).get(EST));
  // Cadastrado não é o mesmo que disponível: diz o que falta no meio do caminho
  const why = bookable ? null
    : !services ? 'Cadastre pelo menos um serviço.'
      : !pros.length ? 'Cadastre quem atende.'
        : !offer.services.length ? 'Nenhum serviço ativo tem alguém ativo que o realize. Confira os serviços de cada colaborador e as categorias.'
          : 'Os colaboradores não têm horário livre nos próximos dias. Confira expediente, folgas e a duração dos serviços.';
  return {
    ready: bookable, why,
    steps: [
      { key: 'identity', done: saved.includes('brandColor') || Boolean(s.logo) || s.brandColor !== DEFAULT_SETTINGS.brandColor, href: 'identidade' },
      { key: 'contact', done: Boolean(s.whatsapp || s.phone || s.address), href: 'identidade' },
      { key: 'hours', done: saved.includes('hours') || JSON.stringify(s.hours) !== JSON.stringify(DEFAULT_SETTINGS.hours), href: 'horarios' },
      { key: 'services', done: offer.services.length > 0 || services > 0, href: 'servicos' },
      { key: 'pros', done: offer.pros.length > 0, href: 'colaboradores' },
      { key: 'products', done: has('products'), href: 'produtos', optional: true },
    ],
  };
}

/** Colaboradores cuja agenda Google desconectou: os compromissos pessoais deixaram de bloquear horários. */
export const brokenCalendars = (ctx) => (ctx.perms.has('agenda.all') ? db.prepare(`SELECT p.name FROM staff s JOIN users u ON u.id = s.user_id JOIN professionals p ON p.id = s.pro_id
  WHERE s.establishment_id = ? AND s.active = 1 AND p.active = 1 AND u.calendar_status = 'error' ORDER BY p.name`).all(EST).map((r) => r.name) : []);
