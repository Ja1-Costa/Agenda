// Estado do painel da equipe.
import { api as rawApi } from '../shared/api.js';

export const P = {
  me: null,        // /api/painel/me: usuário, papel, permissões, estabelecimento
  catalog: null,   // profissionais, serviços, configurações, comissões
  route: 'inicio',
  mode: 'barber',
};

export const api = (path, opts) => rawApi(`/api/painel${path}`, opts);
export const can = (perm) => Boolean(P.me?.perms?.includes(perm));
export const proById = (id) => P.catalog?.professionals.find((p) => p.id === id);
export const serviceById = (id) => P.catalog?.services.find((s) => s.id === id);
export const activePros = () => (P.catalog?.professionals || []).filter((p) => p.active && (can('agenda.all') || p.id === P.me.proId));

/** Registradas pelo app.js. */
export const shell = { go: (r) => { location.hash = `#${r}`; }, reloadCatalog: async () => {}, applyTheme: () => {}, render: () => {} };

export const store = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch { /* sem armazenamento */ } },
};
