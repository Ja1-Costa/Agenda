// Descobre, pelo Host (e no desenvolvimento também pelo caminho), qual interface está sendo acessada
// e de qual estabelecimento. Hosts desconhecidos são recusados. O resultado só escolhe a interface:
// as permissões são validadas em cada rota.
import { config } from './config.js';
import { establishmentByDomain, establishmentBySlug } from './db.js';

export const hostOf = (req) => (req.headers.host || '').toLowerCase().replace(/:\d+$/, '');

export function resolveSurface(req, pathname) {
  const host = hostOf(req);
  if (host === config.adminHost) return { surface: 'painel', host };
  if (host === config.platformHost) return { surface: 'platform', host };

  if (config.devHosts.includes(host)) {
    if (/^\/(painel|api\/painel)(\/|$)/.test(pathname)) return { surface: 'painel', host };
    if (/^\/(plataforma|api\/plataforma)(\/|$)/.test(pathname)) return { surface: 'platform', host };
    return { surface: 'site', host, est: establishmentBySlug(config.defaultEstablishment) || null, auth: true };
  }

  let slug = null;
  if (config.rootDomain && host.endsWith(`.${config.rootDomain}`)) slug = host.slice(0, -(config.rootDomain.length + 1));
  else if (!config.rootDomain && host.endsWith('.localhost')) slug = host.slice(0, -'.localhost'.length);
  const est = slug && /^[a-z0-9-]+$/.test(slug) ? establishmentBySlug(slug) : establishmentByDomain(host);
  const auth = host === config.publicAuthHost; // callback central do login público
  if (est) return { surface: 'site', host, est, auth };
  if (auth) return { surface: 'auth', host, auth: true };
  return null;
}

/** URL pública de um estabelecimento (montada a partir do banco, nunca do cabeçalho da requisição). */
export function siteOrigin(est) {
  if (est.custom_domain) return `${config.protocol}://${est.custom_domain}`;
  if (config.rootDomain) return `${config.protocol}://${est.slug}.${config.rootDomain}`;
  if (est.slug === config.defaultEstablishment) return config.baseUrl;
  return `${config.protocol}://${est.slug}.localhost${config.portSuffix}`;
}

export const painelOrigin = () => (config.rootDomain ? `${config.protocol}://${config.adminHost}` : config.baseUrl);
export const painelBase = () => (config.rootDomain ? '' : '/painel');
export const platformOrigin = () => (config.rootDomain ? `${config.protocol}://${config.platformHost}` : config.baseUrl);
export const publicAuthOrigin = () => (config.rootDomain ? `${config.protocol}://${config.publicAuthHost}` : config.baseUrl);
