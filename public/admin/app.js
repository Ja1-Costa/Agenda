// Área do ADMINISTRADOR (proprietário, gerente e recepção). Os itens dependem das permissões;
// o servidor confere de novo em cada chamada.
import { esc } from '../shared/core.js';
import { icon } from '../shared/icons.js';
import * as account from '../shared/staff/account.js';
import { api, can, logout, start, T } from '../shared/staff/session.js';
import { avatar } from '../shared/ui.js';
import * as agenda from './views/agenda.js';
import * as clients from './views/clients.js';
import * as crm from './views/crm.js';
import * as dashboard from './views/dashboard.js';
import * as finance from './views/finance.js';
import * as products from './views/products.js';
import * as pros from './views/pros.js';
import * as services from './views/services.js';
import * as settings from './views/settings.js';

const catalog = () => can('catalog.manage');
const more = {
  render(el) {
    const item = (href, ico, label, extra = '') => `<li><a class="row" href="${href}" ${extra}>${icon(ico)}<span class="grow"><span class="title">${label}</span></span>${icon('right')}</a></li>`;
    const list = (names) => names.filter((r) => routes[r].show()).map((r) => item(`#/${r}`, routes[r].icon, routes[r].label)).join('');
    const manage = list(['servicos', 'produtos', 'colaboradores', 'financeiro', 'configuracoes']);
    el.innerHTML = `<div class="narrow page" style="gap:16px"><div class="page-head" style="margin:0"><h1>Mais</h1></div>${manage ? `<div class="card"><ul>${manage}</ul></div>` : ''}
      <div class="card"><ul>${item(`${esc(T.cat.siteUrl)}/`, 'external', 'Ver página de agendamento', 'target="_blank" rel="noopener"')}<li><a class="row" href="#/conta">${avatar(T.me)}<span class="grow"><span class="title">${esc(T.me.name)}</span><span class="small muted">${esc(T.me.roleLabel)}</span></span>${icon('right')}</a></li><li><button class="row" id="out">${icon('logout')}<span class="grow"><span class="title">Sair</span></span></button></li></ul></div></div>`;
    el.querySelector('#out').onclick = logout;
  },
};

const routes = {
  inicio: { view: dashboard, label: 'Dashboard', short: 'Início', icon: 'home', group: 'dia', bottom: true },
  agenda: { view: agenda, label: 'Agenda', icon: 'calendar', group: 'dia', bottom: true },
  clientes: { view: clients, label: 'Clientes', icon: 'users', group: 'dia', bottom: true },
  crm: { view: crm, label: 'CRM', icon: 'whatsapp', group: 'dia', bottom: true, badge: true },
  servicos: { view: services, label: 'Serviços', icon: 'tag', group: 'gestao', show: catalog },
  produtos: { view: products, label: 'Produtos', icon: 'box', group: 'gestao', show: catalog },
  colaboradores: { view: pros, label: 'Colaboradores', icon: 'scissors', group: 'gestao', show: catalog },
  financeiro: { view: finance, label: 'Financeiro e comissões', icon: 'chart', group: 'gestao', show: () => can('finance.view') },
  configuracoes: { view: settings, label: 'Configurações', icon: 'settings', group: 'gestao', show: () => can('settings.manage') },
  mais: { view: more, label: 'Mais', icon: 'more', bottom: true },
  conta: { view: account, label: 'Minha conta', icon: 'user', parent: 'mais' },
};

/** Contador do CRM: horários liberados com alguém na lista de espera. */
const badge = async () => { try { T.badge = (await api('waitlist', { app: true })).offers.filter((o) => o.status === 'open').length; T.chrome?.(); } catch { /* sem permissão ou sem rede */ } };
await start({ area: 'admin', routes, groups: ['dia', 'gestao'], home: { route: 'inicio', account: 'conta' }, onEvent: (ev) => { if (['waitlist', 'bookings'].includes(ev.type)) badge(); } });
if (T.me) badge();
