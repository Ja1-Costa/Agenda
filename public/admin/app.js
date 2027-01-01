// Aplicativo de GESTÃO: administradores e colaboradores entram aqui. O menu segue as permissões de cada um;
// o servidor confere de novo em cada chamada.
import { esc } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import { appearance, avatar } from '../shared/ui.js';
import * as account from './account.js';
import { api, can, logout, start, T } from './session.js';
import { quickSearch } from './search.js';
import * as agenda from './views/agenda.js';
import { newBooking } from './views/booking-form.js';
import * as backup from './views/backup.js';
import * as categories from './views/categories.js';
import * as clients from './views/clients.js';
import * as commissions from './views/commissions.js';
import * as crm from './views/crm.js';
import * as finance from './views/finance.js';
import * as home from './views/home.js';
import * as mine from './views/mine.js';
import * as products from './views/products.js';
import * as pros from './views/pros.js';
import * as services from './views/services.js';
import * as settings from './views/settings.js';

const has = (p) => () => can(p), own = () => !can('agenda.all');
/** Celular e tablet: tudo o que não cabe na barra, separado por assunto. */
const more = {
  render(el) {
    const item = ([n, r]) => `<li><a class="row slim" href="#/${n}">${icon(r.icon)}<span class="grow">${r.label}</span>${icon('right')}</a></li>`;
    const groups = T.menu().map(([title, list]) => [title, list.filter(([, r]) => !(typeof r.bottom === 'function' ? r.bottom() : r.bottom))]).filter(([, l]) => l.length);
    el.innerHTML = `<div class="narrow page"><h1>Mais</h1>
      ${groups.map(([title, list]) => `<section>${title ? `<h2 class="group">${title}</h2>` : ''}<ul class="card">${list.map(item).join('')}</ul></section>`).join('')}
      <section><h2 class="group">Conta</h2><ul class="card"><li><a class="row slim" href="#/conta">${avatar(T.me, 'sm')}<span class="grow">${esc(T.me.name)}</span>${icon('right')}</a></li>${can('settings.manage') ? `<li><a class="row slim" href="${esc(T.cat.siteUrl)}/" target="_blank" rel="noopener">${icon('external')}<span class="grow">Abrir página de agendamento</span></a></li>` : ''}<li><button class="row slim" id="out">${icon('logout')}<span class="grow">Sair</span></button></li></ul></section>${appearance()}</div>`;
    el.querySelector('#out').onclick = logout;
  },
};

const routes = {
  inicio: { get view() { return can('dashboard.view') ? home : mine.today; }, label: 'Início', icon: 'home', bottom: true, badge: 'alerts' },
  agenda: { view: agenda, label: 'Agenda', icon: 'calendar', bottom: true },
  crm: { view: crm, label: 'CRM', icon: 'whatsapp', bottom: true, badge: 'crm', show: has('crm.use') },
  financeiro: { view: finance, label: 'Financeiro', icon: 'chart', show: has('finance.view') },
  comissoes: { get view() { return can('finance.view') ? commissions : mine.commissions; }, label: 'Comissões', icon: 'percent', show: () => can('finance.view') || own(), bottom: own },
  historico: { view: mine.history, label: 'Histórico', icon: 'list', show: own },
  clientes: { view: clients, label: 'Clientes', icon: 'users', show: has('clients.view') },
  servicos: { view: services, label: 'Serviços', icon: 'list', show: has('catalog.manage') },
  produtos: { view: products, label: 'Produtos e adicionais', icon: 'box', show: has('catalog.manage') },
  colaboradores: { view: pros, label: 'Colaboradores', icon: 'user', show: has('catalog.manage') },
  categorias: { view: categories, label: 'Categorias', icon: 'tag', show: has('catalog.manage') },
  identidade: { view: settings.identity, label: 'Identidade', icon: 'palette', show: has('settings.manage') },
  horarios: { view: settings.hours, label: 'Horários de funcionamento', icon: 'clock', show: has('settings.manage') },
  permissoes: { view: settings.access, label: 'Permissões', icon: 'shield', show: has('staff.manage') },
  backup: { view: backup, label: 'Backup', icon: 'download', show: has('staff.manage') },
  integracoes: { view: settings.integrations, label: 'Integrações', icon: 'sync', show: has('settings.manage') },
  mais: { view: more, label: 'Mais', icon: 'more', bottom: true },
  conta: { view: account, label: 'Minha conta', icon: 'user', parent: 'mais' },
};

/** Contadores do menu: horários liberados com alguém na lista de espera e alertas da agenda. Sem rede, tenta no próximo aviso. */
const COUNT = { crm: ['crm.use', async () => (await api('waitlist', { app: true })).offers.filter((o) => o.status === 'open').length], alerts: ['agenda.all', async () => (await api('alerts', { app: true })).items.length] };
const count = async (k) => { if (!can(COUNT[k][0])) return; try { const n = await COUNT[k][1](); if (n !== T.badges[k]) { T.badges[k] = n; T.chrome?.(); } } catch { /* próximo aviso */ } };
await start({
  routes, search: quickSearch, create: () => newBooking({ onDone: () => T.render() }), onEvent: (ev) => { if (['waitlist', 'bookings'].includes(ev.type)) count('crm'); if (['sync', 'bookings'].includes(ev.type)) count('alerts'); },
  menu: [
    ['', ['inicio']],
    ['Gestão', ['agenda', 'crm', 'financeiro', 'comissoes', 'historico']],
    ['Cadastros', ['clientes', 'servicos', 'produtos', 'colaboradores', 'categorias'], { fold: true, icon: 'grid' }],
    ['Configurações', ['identidade', 'horarios', 'permissoes', 'backup', 'integracoes'], { fold: true, icon: 'settings' }],
  ],
});
if (T.me) Object.keys(COUNT).forEach(count);
