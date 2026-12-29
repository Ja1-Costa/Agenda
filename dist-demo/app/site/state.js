// Estado do site público.
export const state = {
  catalog: null,   // { establishment, settings, professionals, services, auth, ... }
  me: null,        // consumidor logado (ou null = visitante)
  route: 'inicio',
  mode: 'barber',
  ref: null,       // token de link rastreável recebido (?r=…), sem dados pessoais
};

/** Funções registradas pelo app.js (evita import circular). */
export const app = {
  render: () => {},
  openLogin: () => {},
  applyTheme: () => {},
  go: (route) => { location.hash = `#${route}`; },
};

export const proById = (id) => state.catalog.professionals.find((p) => p.id === id);
export const serviceById = (id) => state.catalog.services.find((s) => s.id === id);

/** Guarda pequenos rascunhos na aba (progresso do agendamento). Falha silenciosa se indisponível. */
export const session = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch { /* sem armazenamento */ } },
};
