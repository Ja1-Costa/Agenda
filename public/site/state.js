// Estado do site. Rascunhos ficam só na aba (sessionStorage) e nunca guardam nome, telefone ou observações.
import { api } from '../shared/core.js';
export const S = { cat: null, me: null, ref: null, nav: 0 }; // nav muda a cada troca de tela
export const service = (id) => S.cat.services.find((s) => s.id === id);
export const pro = (id) => S.cat.pros.find((p) => p.id === id);
export const store = {
  get(k) { try { return JSON.parse(sessionStorage.getItem(`ag.${k}`)); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(`ag.${k}`, JSON.stringify(v)); } catch { /* sem armazenamento */ } },
  del(k) { try { sessionStorage.removeItem(`ag.${k}`); } catch { /* idem */ } },
  clear() { try { Object.keys(sessionStorage).filter((k) => k.startsWith('ag.')).forEach((k) => sessionStorage.removeItem(k)); } catch { /* idem */ } },
};
export async function loadCatalog() { S.cat = await api('/api/catalog'); S.me = S.cat.me; }
export const hooks = { login: () => {}, render: () => {}, talk: () => {} };
