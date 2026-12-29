// Servidor HTTP: um único backend para o site público, o painel da equipe e a plataforma.
import { config } from './config.js';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as admin from './admin.js';
import { listAudit } from './audit.js';
import * as site from './auth.js';
import * as booking from './booking.js';
import * as clients from './clients.js';
import * as crm from './crm.js';
import { db, getPros, getServices, getSettings } from './db.js';
import { stream } from './events.js';
import { HttpError } from './http-error.js';
import { requirePerm } from './permissions.js';
import * as platform from './platform.js';
import { limit } from './ratelimit.js';
import * as staff from './staff-auth.js';
import { dashboard } from './stats.js';
import * as team from './team.js';
import { painelOrigin, resolveSurface, siteOrigin } from './tenancy.js';
import * as waitlist from './waitlist.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

/* ───────────── Rotas ─────────────
 * surface: em que interface a rota existe. auth: 'site' | 'staff' | 'staff-pending' | 'platform'.
 */
const routes = [];
const on = (surface, method, path, handler, { auth } = {}) => {
  const keys = [];
  const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ surface, method, re, keys, handler, auth });
};
const S = (m, p, h, o) => on('site', m, p, h, o);
const P = (m, p, h, o) => on('painel', m, p, h, o);
const X = (m, p, h, o) => on('platform', m, p, h, o);

/* ═════════════ Site público ═════════════ */
S('GET', '/api/catalog', ({ est, user }) => {
  const settings = getSettings(est.id);
  const cats = settings.categories;
  return {
    establishment: { name: est.name, slug: est.slug },
    settings: { ...settings, crm: undefined, requireMfaPrivileged: undefined, defaultCommission: undefined },
    professionals: getPros(est.id).filter((p) => cats[p.category]).map(({ email, establishment_id, ...p }) => p),
    services: getServices(est.id).filter((s) => cats[s.category]).map(({ establishment_id, ...s }) => s),
    me: site.publicMe(user, est),
    auth: { google: config.googleEnabled, demo: config.demoMode, demoUsers: site.demoUsers(est) },
    timezone: config.timezone, holdMinutes: config.holdMinutes, bookingWindowDays: config.bookingWindowDays, cancelNoticeHours: settings.cancelNoticeHours,
  };
});
S('GET', '/api/availability', ({ est, query, user }) => booking.availability(est.id, {
  proId: query.get('pro'), serviceId: query.get('service'), from: query.get('from'), days: query.get('days'),
}, user));
S('GET', '/api/stream', ({ req, res, est }) => { stream(req, res, { estId: est.id, surface: 'site' }); });
S('GET', '/api/ref', ({ est, query }) => crm.resolvePublicRef(est.id, query.get('r')) || { valid: false });

S('GET', '/auth/google', ({ req, res, est, query }) => { site.googleStart(req, res, est, query); });
S('GET', '/auth/ticket', ({ req, res, est, query }) => { site.consumeTicket(req, res, est, query); });
S('POST', '/api/auth/demo', ({ req, res, est, body }) => site.demoLogin(req, res, est, body));
S('POST', '/api/auth/demo-signup', ({ req, res, est, body }) => site.demoSignup(req, res, est, body));
S('POST', '/api/auth/logout', ({ req, res }) => site.logout(req, res));
S('GET', '/api/me', ({ user, est }) => ({ me: site.publicMe(user, est) }));
S('PUT', '/api/me/consent', ({ est, user, body }) => clients.setOwnConsent(est.id, user, body.consent), { auth: 'site' });

S('POST', '/api/holds', ({ est, user, body }) => booking.createHold(est.id, user, body), { auth: 'site' });
S('DELETE', '/api/holds/:id', ({ est, user, params }) => booking.releaseHold(est.id, user, params.id), { auth: 'site' });
S('POST', '/api/holds/:id/release', ({ est, user, params }) => booking.releaseHold(est.id, user, params.id), { auth: 'site' });
S('POST', '/api/bookings', ({ est, user, body }) => booking.confirmHold(est.id, user, body), { auth: 'site' });
S('GET', '/api/bookings/mine', ({ est, user }) => ({ bookings: booking.myBookings(est.id, user) }), { auth: 'site' });
S('DELETE', '/api/bookings/:id', ({ est, user, params }) => booking.cancelOwnBooking(est.id, user, params.id), { auth: 'site' });
S('POST', '/api/waitlist', ({ est, user, body }) => {
  const c = clients.findOrCreateClient(est.id, { userId: user.id, name: user.name, email: user.demo ? null : user.email, phone: body.phone });
  return waitlist.publicJoinWaitlist(est.id, c.id, body);
}, { auth: 'site' });

/* ═════════════ Painel da equipe ═════════════ */
P('GET', '/api/painel/auth/options', () => ({ google: config.googleEnabled, demo: config.demoMode, demoUsers: staff.demoUsers() }));
P('GET', '/api/painel/auth/google', ({ req, res, query }) => { staff.googleStart(req, res, query); });
P('GET', '/api/painel/auth/google/callback', ({ req, res, query }) => staff.googleCallback(req, res, query));
P('POST', '/api/painel/auth/demo', ({ req, res, body }) => staff.demoLogin(req, res, body));
P('POST', '/api/painel/auth/demo-invite', ({ req, res, body }) => staff.demoAcceptInvite(req, res, body));
P('POST', '/api/painel/auth/logout', ({ req, res }) => staff.logout(req, res));
P('GET', '/api/painel/invite/:token', ({ params }) => staff.invitePreview(params.token));

P('GET', '/api/painel/me', ({ ctx }) => staff.me(ctx), { auth: 'staff-pending' });
P('PUT', '/api/painel/me/prefs', ({ ctx, body }) => {
  const prefs = JSON.stringify(body?.prefs ?? {});
  if (prefs.length > 4000) throw new HttpError(400, 'Preferências muito grandes');
  db.prepare('UPDATE users SET prefs = ? WHERE id = ?').run(prefs, ctx.user.id);
  return { ok: true };
}, { auth: 'staff' });
P('POST', '/api/painel/session/establishment', ({ req, ctx, body }) => staff.chooseEstablishment(req, ctx, body.establishmentId), { auth: 'staff-pending' });
P('POST', '/api/painel/mfa/setup', ({ ctx }) => staff.mfaSetup(ctx), { auth: 'staff-pending' });
P('POST', '/api/painel/mfa/enable', ({ req, ctx, body }) => staff.mfaEnable(req, ctx, body.code), { auth: 'staff-pending' });
P('POST', '/api/painel/mfa/verify', ({ req, ctx, body }) => staff.mfaVerify(req, ctx, body.code), { auth: 'staff-pending' });
P('POST', '/api/painel/mfa/disable', ({ req, ctx, body }) => staff.mfaDisable(req, ctx, body.code), { auth: 'staff' });
P('GET', '/api/painel/sessions', ({ ctx }) => ({ sessions: staff.listSessions(ctx) }), { auth: 'staff' });
P('DELETE', '/api/painel/sessions/:id', ({ ctx, params }) => staff.revokeOwnSession(ctx, params.id), { auth: 'staff' });
P('POST', '/api/painel/sessions/revoke-others', ({ ctx }) => staff.revokeOtherSessions(ctx), { auth: 'staff' });
P('GET', '/api/painel/stream', ({ req, res, ctx }) => { stream(req, res, { estId: ctx.est.id, surface: 'painel' }); }, { auth: 'staff' });

P('GET', '/api/painel/catalog', ({ ctx }) => {
  const data = admin.catalogData(ctx);
  if (!ctx.perms.has('finance.view') && !ctx.perms.has('commissions.manage')) data.rules = [];
  if (!ctx.perms.has('settings.manage')) data.settings = { ...data.settings, requireMfaPrivileged: undefined };
  return { ...data, timezone: config.timezone, siteUrl: siteOrigin(ctx.est) };
}, { auth: 'staff' });
P('GET', '/api/painel/dashboard', ({ ctx, query }) => dashboard(ctx, query), { auth: 'staff' });

P('GET', '/api/painel/agenda', ({ ctx, query }) => booking.staffAgenda(ctx, query), { auth: 'staff' });
P('GET', '/api/painel/slots', ({ ctx, query }) => booking.staffSlots(ctx, query), { auth: 'staff' });
P('POST', '/api/painel/bookings', ({ ctx, body }) => booking.staffCreateBooking(ctx, body), { auth: 'staff' });
P('POST', '/api/painel/bookings/:id/reschedule', ({ ctx, params, body }) => booking.staffReschedule(ctx, params.id, body), { auth: 'staff' });
P('POST', '/api/painel/bookings/:id/cancel', ({ ctx, params, body }) => booking.staffCancel(ctx, params.id, body.reason), { auth: 'staff' });
P('PATCH', '/api/painel/bookings/:id', ({ ctx, params, body }) => booking.staffSetStatus(ctx, params.id, body), { auth: 'staff' });
P('POST', '/api/painel/blocks', ({ ctx, body }) => booking.staffCreateBlock(ctx, body), { auth: 'staff' });
P('DELETE', '/api/painel/blocks/:id', ({ ctx, params }) => booking.staffDeleteBlock(ctx, params.id), { auth: 'staff' });

P('GET', '/api/painel/clients', ({ ctx, query }) => clients.listClients(ctx, query), { auth: 'staff' });
P('POST', '/api/painel/clients', ({ ctx, body }) => clients.createClient(ctx, body), { auth: 'staff' });
P('GET', '/api/painel/clients/:id', ({ ctx, params }) => clients.getClient(ctx, params.id), { auth: 'staff' });
P('PATCH', '/api/painel/clients/:id', ({ ctx, params, body }) => clients.updateClient(ctx, params.id, body), { auth: 'staff' });

P('GET', '/api/painel/crm/meta', ({ ctx }) => crm.crmMeta(ctx), { auth: 'staff' });
P('GET', '/api/painel/crm/overview', ({ ctx, query }) => crm.overview(ctx, query), { auth: 'staff' });
P('GET', '/api/painel/crm/opportunities', ({ ctx, query }) => crm.opportunities(ctx, query), { auth: 'staff' });
P('POST', '/api/painel/crm/contacts', ({ ctx, body }) => crm.prepareContact(ctx, body), { auth: 'staff' });
P('POST', '/api/painel/crm/interactions/:id/open', ({ ctx, params, body }) => crm.openWhatsApp(ctx, params.id, body), { auth: 'staff' });
P('PATCH', '/api/painel/crm/interactions/:id', ({ ctx, params, body }) => crm.updateInteraction(ctx, params.id, body), { auth: 'staff' });
P('GET', '/api/painel/crm/interactions', ({ ctx, query }) => crm.listInteractions(ctx, query), { auth: 'staff' });
P('GET', '/api/painel/crm/templates', ({ ctx }) => crm.listTemplates(ctx), { auth: 'staff' });
P('POST', '/api/painel/crm/templates', ({ ctx, body }) => crm.saveTemplate(ctx, null, body), { auth: 'staff' });
P('PUT', '/api/painel/crm/templates/:id', ({ ctx, params, body }) => crm.saveTemplate(ctx, params.id, body), { auth: 'staff' });
P('DELETE', '/api/painel/crm/templates/:id', ({ ctx, params }) => crm.deleteTemplate(ctx, params.id), { auth: 'staff' });
P('PUT', '/api/painel/crm/rules', ({ ctx, body }) => crm.saveRules(ctx, body), { auth: 'staff' });
P('PUT', '/api/painel/crm/services/:id/recurrence', ({ ctx, params, body }) => crm.serviceRecurrence(ctx, params.id, body), { auth: 'staff' });

P('GET', '/api/painel/waitlist', ({ ctx }) => waitlist.listWaitlist(ctx), { auth: 'staff' });
P('POST', '/api/painel/waitlist', ({ ctx, body }) => waitlist.addToWaitlist(ctx, body), { auth: 'staff' });
P('DELETE', '/api/painel/waitlist/:id', ({ ctx, params }) => waitlist.removeFromWaitlist(ctx, params.id), { auth: 'staff' });
P('POST', '/api/painel/waitlist/offers/:id/dismiss', ({ ctx, params }) => waitlist.dismissOffer(ctx, params.id), { auth: 'staff' });

P('PUT', '/api/painel/settings', ({ ctx, body }) => admin.updateSettings(ctx, body), { auth: 'staff' });
P('POST', '/api/painel/services', ({ ctx, body }) => admin.createService(ctx, body), { auth: 'staff' });
P('PUT', '/api/painel/services/:id', ({ ctx, params, body }) => admin.updateService(ctx, params.id, body), { auth: 'staff' });
P('POST', '/api/painel/professionals', ({ ctx, body }) => admin.createPro(ctx, body), { auth: 'staff' });
P('PUT', '/api/painel/professionals/:id', ({ ctx, params, body }) => admin.updatePro(ctx, params.id, body), { auth: 'staff' });
P('PUT', '/api/painel/commissions', ({ ctx, body }) => admin.saveCommissions(ctx, body), { auth: 'staff' });

P('GET', '/api/painel/team', ({ ctx }) => team.teamData(ctx), { auth: 'staff' });
P('POST', '/api/painel/team/invites', ({ ctx, body }) => team.invite(ctx, body), { auth: 'staff' });
P('DELETE', '/api/painel/team/invites/:id', ({ ctx, params }) => team.revokeInvite(ctx, params.id), { auth: 'staff' });
P('PATCH', '/api/painel/team/members/:userId', ({ ctx, params, body }) => team.updateMember(ctx, params.userId, body), { auth: 'staff' });
P('DELETE', '/api/painel/team/members/:userId', ({ ctx, params }) => team.removeMember(ctx, params.userId), { auth: 'staff' });
P('POST', '/api/painel/team/members/:userId/revoke-sessions', ({ ctx, params }) => team.revokeMemberSessions(ctx, params.userId), { auth: 'staff' });
P('GET', '/api/painel/audit', ({ ctx, query }) => { requirePerm(ctx, 'audit.view'); return { items: listAudit(ctx.est.id, { before: Number(query.get('before')) || null }) }; }, { auth: 'staff' });

/* ═════════════ Plataforma ═════════════ */
X('GET', '/api/plataforma/auth/options', () => ({ google: config.googleEnabled, demo: config.demoMode }));
X('GET', '/api/plataforma/auth/google', ({ req, res }) => { platform.googleStart(req, res); });
X('GET', '/api/plataforma/auth/google/callback', ({ req, res, query }) => platform.googleCallback(req, res, query));
X('POST', '/api/plataforma/auth/demo', ({ req, res }) => platform.demoLogin(req, res));
X('POST', '/api/plataforma/auth/logout', ({ req, res }) => platform.logout(req, res));
X('GET', '/api/plataforma/me', ({ pctx }) => ({ user: { name: pctx.user.name, email: pctx.user.email } }), { auth: 'platform' });
X('GET', '/api/plataforma/establishments', () => ({ establishments: platform.listEstablishments() }), { auth: 'platform' });
X('POST', '/api/plataforma/establishments', ({ pctx, body }) => platform.createEstablishment(pctx, body), { auth: 'platform' });
X('PATCH', '/api/plataforma/establishments/:id', ({ pctx, params, body }) => platform.setStatus(pctx, params.id, body.status), { auth: 'platform' });
X('POST', '/api/plataforma/establishments/:id/owner-invite', ({ pctx, params, body }) => platform.inviteOwner(pctx, params.id, body.email), { auth: 'platform' });


/* ───────────── HTTP ───────────── */
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new HttpError(413, 'Requisição muito grande');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON inválido'); }
}

/** Mutação só da própria origem (proteção extra contra CSRF, além do SameSite). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']);
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  ...(config.https ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.googleusercontent.com", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "frame-ancestors 'none'", "base-uri 'none'",
  "form-action 'self' https://accounts.google.com", "object-src 'none'"].join('; ');

const send = (res, status, data) => {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY });
  res.end(JSON.stringify(data));
};

async function fileResponse(res, file, { status = 200, cache } = {}) {
  const body = await readFile(file);
  const ext = extname(file);
  res.writeHead(status, {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cache || (ext === '.html' || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=300'),
    ...SECURITY,
    ...(ext === '.html' ? { 'Content-Security-Policy': CSP } : {}),
    ...(file.endsWith('sw.js') ? { 'Service-Worker-Allowed': '/' } : {}),
  });
  res.end(body);
}

async function exists(file) { try { return (await stat(file)).isFile(); } catch { return false; } }

/* ── Manifesto e ícone por estabelecimento (instalação como app) ── */
function manifest(est, kind) {
  const s = getSettings(est.id);
  const dark = s.theme !== 'light';
  if (kind === 'painel') {
    return {
      name: 'Painel da equipe', short_name: 'Painel', id: '/painel/', start_url: '/painel/#inicio', scope: '/painel/', display: 'standalone',
      background_color: '#0c0b0a', theme_color: '#0c0b0a', lang: 'pt-BR',
      icons: [{ src: '/icons/painel-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/painel-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/painel-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
      shortcuts: [
        { name: 'Agenda de hoje', url: '/painel/#agenda', icons: [{ src: '/icons/painel-192.png', sizes: '192x192' }] },
        { name: 'Novo agendamento', url: '/painel/#agenda/novo', icons: [{ src: '/icons/painel-192.png', sizes: '192x192' }] },
        { name: 'CRM', url: '/painel/#crm', icons: [{ src: '/icons/painel-192.png', sizes: '192x192' }] },
      ],
    };
  }
  return {
    name: s.studioName, short_name: s.studioName.slice(0, 12), id: '/', start_url: '/#inicio', scope: '/', display: 'standalone',
    background_color: dark ? '#0c0b0a' : '#f7f3ee', theme_color: dark ? '#0c0b0a' : '#f7f3ee', lang: 'pt-BR',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }, { src: '/icons/site-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/site-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icons/site-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
    shortcuts: [
      { name: 'Agendar', url: '/#agendar', icons: [{ src: '/icons/site-192.png', sizes: '192x192' }] },
      { name: 'Meus horários', url: '/#meus', icons: [{ src: '/icons/site-192.png', sizes: '192x192' }] },
    ],
  };
}

function iconSvg(est) {
  const s = getSettings(est.id);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#0c0b0a"/>
<rect x="64" y="64" width="384" height="384" rx="88" fill="${esc(s.accentBarber)}"/>
<text x="256" y="300" font-family="Georgia,serif" font-weight="700" font-size="${s.monogram.length > 2 ? 120 : 150}" text-anchor="middle" fill="#1c1206">${esc(s.monogram)}</text></svg>`;
}

async function serveStatic(req, res, pathname, surface) {
  if (pathname.includes('\0')) { res.writeHead(400).end(); return; }
  const rel = (p) => normalize(join(PUBLIC, decodeURIComponent(p)));
  const inside = (f) => f.startsWith(PUBLIC);

  if (surface.surface === 'site') {
    if (!surface.est) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Estabelecimento não encontrado'); return; }
    if (surface.est.status !== 'active') { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Estabelecimento temporariamente indisponível'); return; }
    if (pathname === '/manifest.webmanifest') {
      res.writeHead(200, { 'Content-Type': TYPES['.webmanifest'], 'Cache-Control': 'no-cache', ...SECURITY }).end(JSON.stringify(manifest(surface.est, 'site')));
      return;
    }
    if (pathname === '/icon.svg') { res.writeHead(200, { 'Content-Type': TYPES['.svg'], 'Cache-Control': 'public, max-age=3600', ...SECURITY }).end(iconSvg(surface.est)); return; }
    // Em produção o painel não é servido nos hosts públicos
    if (config.rootDomain && /^\/(painel|plataforma)(\/|$)/.test(pathname)) { res.writeHead(302, { Location: `${painelOrigin()}/` }).end(); return; }
    if (/^\/(site|shared|icons)\//.test(pathname) || pathname === '/sw.js') {
      const f = rel(pathname);
      if (inside(f) && await exists(f)) return fileResponse(res, f);
      res.writeHead(404).end(); return;
    }
    return fileResponse(res, join(PUBLIC, 'index.html'));
  }

  // Painel e plataforma: arquivos sob /painel/ ou /plataforma/ (também na raiz do host próprio)
  const base = surface.surface === 'painel' ? 'painel' : 'plataforma';
  if (pathname === `/${base}`) { res.writeHead(302, { Location: `/${base}/` }).end(); return; }
  if (pathname === `/${base}/manifest.webmanifest`) {
    const est = db.prepare('SELECT * FROM establishments LIMIT 1').get();
    res.writeHead(200, { 'Content-Type': TYPES['.webmanifest'], 'Cache-Control': 'no-cache', ...SECURITY }).end(JSON.stringify(manifest(est || { id: '' }, 'painel')));
    return;
  }
  if (/^\/(shared|icons)\//.test(pathname) || pathname.startsWith(`/${base}/`)) {
    const f = rel(pathname);
    if (inside(f) && extname(f) && await exists(f)) return fileResponse(res, f);
    if (extname(pathname) && pathname !== `/${base}/`) { res.writeHead(404).end(); return; }
  }
  return fileResponse(res, join(PUBLIC, base, 'index.html'));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const surface = resolveSurface(req, url.pathname);
  if (!surface) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Host não reconhecido'); return; }
  const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');
  if (!isApi) return serveStatic(req, res, url.pathname, surface).catch((err) => { console.error(err); res.writeHead(500).end(); });

  try {
    // Callback central do login público (host próprio em produção; mesmo host no desenvolvimento)
    if (surface.auth && req.method === 'GET' && url.pathname === '/auth/google/callback') return await site.googleCallback(req, res, url.searchParams);

    const want = surface.surface === 'auth' ? null : surface.surface;
    const route = routes.find((r) => r.surface === want && r.method === req.method && r.re.test(url.pathname));
    if (!route) throw new HttpError(404, 'Rota não encontrada');
    if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Origem não permitida');
    limit(`api:${req.socket.remoteAddress}`, 600, 60_000);

    const c = { req, res, query: url.searchParams };
    if (route.surface === 'site') {
      if (!surface.est) throw new HttpError(404, 'Estabelecimento não encontrado');
      if (surface.est.status !== 'active') throw new HttpError(503, 'Estabelecimento temporariamente indisponível');
      c.est = surface.est;
      c.user = site.siteUser(req, surface.est);
      if (route.auth === 'site' && !c.user) throw new HttpError(401, 'Entre com sua conta para continuar', { code: 'login_required' });
    }
    if (route.auth === 'staff') c.ctx = staff.staffContext(req);
    if (route.auth === 'staff-pending') c.ctx = staff.staffContext(req, { allowPending: true });
    if (route.auth === 'platform') c.pctx = platform.platformContext(req);

    const m = route.re.exec(url.pathname);
    c.params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    c.body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readBody(req) : {};
    const result = await route.handler(c);
    if (result !== undefined) send(res, 200, result);
  } catch (err) {
    if (err instanceof HttpError) {
      const { status, ...extra } = err;
      return send(res, status, { error: err.message, ...extra });
    }
    console.error(err);
    send(res, 500, { error: 'Erro interno. Tente novamente.' });
  }
});

setInterval(booking.sweep, 15_000).unref();
booking.sweep();

server.listen(config.port, () => {
  console.log(`Agenda em ${config.baseUrl}  (painel: ${config.rootDomain ? painelOrigin() : `${config.baseUrl}/painel`})`);
  console.log(`  Google: ${config.googleEnabled ? 'configurado' : 'não configurado'} · demonstração: ${config.demoMode ? 'ligada' : 'desligada'} · fuso: ${config.timezone}`);
});
