// Servidor HTTP: um único backend para os dois aplicativos: Agendamento (cliente) e Gestão (administradores e colaboradores).
import * as alerts from './alerts.js';
import { config } from './config.js';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAudit } from './audit.js';
import * as local from './local-auth.js';
import * as site from './auth.js';
import * as booking from './booking.js';
import * as catalog from './catalog.js';
import * as clients from './clients.js';
import * as crm from './crm.js';
import { db, EST, getCategories, getPros, getServices, getSettings } from './db.js';
import { stream } from './events.js';
import { disconnectCalendar } from './google.js';
import { HttpError } from './http-error.js';
import { destroySession } from './sessions.js';
import { eraseClient, eraseOwn } from './erase.js';
import { exportFile, exportNotice, exportNow, exportStatus, runScheduled, savePlan } from './exports.js';
import { backupNotice, backupStatus, createBackup } from './manual-backup.js';
import { reconcilePending, reconcileSoon } from './reconcile.js';
import { acknowledgeRestore, restoreGap, restoreNotice, sessionEndedByRestore } from './restored.js';
import { log, request } from './log.js';
import * as media from './media.js';
import * as oauth from './oauth.js';
import { requirePerm } from './permissions.js';
import { clientIp, limit } from './ratelimit.js';
import { brokenCalendars, setupStatus } from './setup.js';
import * as staff from './staff-auth.js';
import * as stats from './stats.js';
import { financeByHour } from './stats-hours.js';
import * as sync from './sync.js';
import * as waitlist from './waitlist.js';
import { brandCss } from '../public/shared/brand.js';

/* ───────────── Rotas da API ─────────────
 * site: sessão do consumidor (auth: exige login) · staff: sessão da equipe (auth padrão; 'pending' aceita MFA por concluir; 'none' é pública) */
const routes = [];
const on = (area, method, path, handler, auth) => {
  const keys = [];
  const re = new RegExp(`^/api/${area === 'staff' ? 'staff/' : ''}${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([A-Za-z0-9_-]{1,64})'; })}$`);
  routes.push({ area, method, re, keys, handler, auth });
};
const S = (m, p, h, auth) => on('site', m, p, h, auth);
const T = (m, p, h, auth) => on('staff', m, p, h, auth);

/** Diz uma vez por que a pessoa precisa entrar de novo, e descarta o cookie que já não vale. */
function endedNotice(req, res, kind) {
  const text = sessionEndedByRestore(req, kind);
  if (text) destroySession(req, res, kind);
  return text;
}

/* ── Site ── */
S('GET', 'catalog', ({ user, req, res }) => {
  const notice = user ? null : endedNotice(req, res, 'site');
  const s = getSettings(EST);
  const offer = catalog.publicOffer();
  const { crm: _crm, defaultCommission: _d, ...pub } = s;
  return {
    settings: pub, categories: offer.categories,
    services: offer.services.map((x) => ({ id: x.id, categoryId: x.category_id, name: x.name, description: x.description, duration: x.duration, price: x.price })),
    pros: offer.pros.map((p) => ({ id: p.id, name: p.name, title: p.title, bio: p.bio, photo: p.photo, services: p.services })),
    products: catalog.publicProducts(), productCategories: getCategories(EST, 'product').filter((c) => c.active), me: site.publicMe(user),
    auth: { google: config.googleEnabled, local: config.localLogin, demo: config.demoMode, demoUsers: site.demoUsers() },
    timezone: config.timezone, bookingWindowDays: config.bookingWindowDays, ...(notice ? { notice } : {}),
  };
});
S('GET', 'availability', ({ query, user }) => booking.availability(query, user));
S('GET', 'ref', ({ query }) => crm.publicRef(query.get('r')));
S('GET', 'stream', ({ req, res }) => { stream(req, res, 'site'); });
S('POST', 'auth/demo', ({ req, res, body }) => site.demoLogin(req, res, body));
S('POST', 'auth/login', ({ req, res, body }) => local.siteLogin(req, res, body));
S('POST', 'auth/register', ({ req, res, body }) => local.siteRegister(req, res, body));
S('POST', 'auth/logout', ({ req, res }) => site.logout(req, res));
S('PUT', 'me/consent', ({ user, body }) => clients.setOwnConsent(user, body), true);
S('POST', 'me/calendar/connect', ({ req, res, user, body }) => ({ url: oauth.begin(req, res, { purpose: 'calendar', area: 'site', user, next: body.next }) }), true);
S('POST', 'me/calendar/disconnect', async ({ user }) => { await disconnectCalendar(user); return { ok: true }; }, true);
S('POST', 'holds', ({ req, user, body }) => booking.createHold(user, body, clientIp(req)), true);
S('DELETE', 'holds/:id', ({ user, params }) => booking.releaseHold(user, params.id), true);
S('POST', 'bookings', ({ req, user, body }) => booking.confirmHold(user, body, clientIp(req)), true);
S('GET', 'bookings', ({ user }) => ({ bookings: booking.myBookings(user) }), true);
S('DELETE', 'bookings/:id', ({ user, params }) => booking.cancelOwnBooking(user, params.id), true);
S('GET', 'bookings/:id/agenda.ics', ({ res, user, params }) => { const ics = booking.ownIcs(user, params.id); res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="horario.ics"', 'Cache-Control': 'no-store', ...SECURITY }).end(ics); }, true);
S('PUT', 'bookings/:id/order', ({ user, params, body }) => booking.ownOrder(user, params.id, body), true);
S('POST', 'auth/guest', ({ req, res, body }) => local.siteGuest(req, res, body));
S('POST', 'auth/reset', ({ req, res, body }) => local.siteReset(req, res, body));
S('DELETE', 'me', ({ req, res, user }) => eraseOwn(req, res, user), true);
S('POST', 'waitlist', ({ user, body }) => waitlist.publicJoin(user, body), true);

/* ── Equipe ── */
T('GET', 'auth/options', ({ req, res }) => ({ notice: endedNotice(req, res, 'staff'), google: config.googleEnabled, local: config.localLogin, demo: config.demoMode, demoUsers: staff.demoUsers(), name: getSettings(EST).name, logo: getSettings(EST).logo, brandColor: getSettings(EST).brandColor }), 'none');
T('POST', 'auth/demo', ({ req, res, body }) => staff.demoLogin(req, res, body), 'none');
T('POST', 'auth/login', ({ req, res, body }) => local.staffLogin(req, res, body), 'none');
T('POST', 'auth/first', ({ req, body }) => local.firstAccessInfo(req, body), 'none');
T('POST', 'auth/password', ({ req, res, body }) => local.firstAccess(req, res, body), 'none');
T('POST', 'auth/logout', ({ req, res }) => staff.logout(req, res), 'none');
// Sem sessão responde 200 { pending: 'login' }: é a pergunta "quem sou eu?", não um erro
T('GET', 'me', ({ req }) => { try { return staff.me(staff.staffContext(req, { allowPending: true })); } catch (err) { if (err.status === 401) return { pending: 'login' }; throw err; } }, 'none');
T('POST', 'mfa/verify', ({ ctx, body }) => staff.mfaVerify(ctx, body), 'pending');
T('POST', 'mfa/setup', ({ ctx }) => staff.mfaSetup(ctx));
T('POST', 'mfa/enable', ({ ctx, body }) => staff.mfaEnable(ctx, body));
T('POST', 'mfa/disable', ({ ctx, body }) => staff.mfaDisable(ctx, body));
T('GET', 'sessions', ({ ctx }) => ({ sessions: staff.listSessions(ctx) }));
T('POST', 'password', ({ ctx, body }) => local.changePassword(ctx, body));
T('POST', 'sessions/revoke-others', ({ ctx }) => staff.revokeOtherSessions(ctx));
T('POST', 'calendar/connect', ({ req, res, ctx, body }) => ({ url: oauth.begin(req, res, { purpose: 'calendar', area: 'staff', user: ctx.user, next: body.next }) }));
T('POST', 'calendar/disconnect', async ({ ctx }) => { await disconnectCalendar(ctx.user); return { ok: true }; });
T('GET', 'stream', ({ req, res }) => { stream(req, res, 'staff', () => { try { staff.staffContext(req); return true; } catch { return false; } }); });
T('GET', 'catalog', ({ ctx }) => ({ ...catalog.staffCatalog(ctx), orderMenu: catalog.publicProducts().filter((p) => p.withBooking).map(({ id, name, price }) => ({ id, name, price })), timezone: config.timezone, siteUrl: config.publicOrigin, localLogin: config.localLogin }));

T('GET', 'dashboard', ({ ctx }) => ({ ...stats.dashboard(ctx), setup: setupStatus(ctx), calendarBroken: brokenCalendars(ctx), backup: backupNotice(ctx), copy: exportNotice(ctx), restored: restoreNotice(ctx) }));
T('GET', 'backup', ({ ctx }) => backupStatus(ctx));
T('POST', 'backup', ({ ctx }) => createBackup(ctx));
const download = (res, { name, bytes }) => { res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', ...SECURITY }).end(bytes); };
T('GET', 'exports', ({ ctx }) => exportStatus(ctx));
T('PUT', 'exports/plan', ({ ctx, body }) => savePlan(ctx, body));
T('POST', 'exports/now', ({ ctx, res }) => { limit(`export:${ctx.user.id}`, 20, 10 * 60_000); download(res, exportNow(ctx)); });
T('GET', 'exports/:id/file', ({ ctx, params, res }) => download(res, exportFile(ctx, params.id)));
T('POST', 'restore/ack', ({ ctx }) => acknowledgeRestore(ctx));
T('POST', 'alerts/restore', ({ ctx, body }) => alerts.resolveRestoreItem(ctx, body, { reconcile: reconcileSoon, upsert: sync.pushNow }));
T('GET', 'finance', ({ ctx, query }) => stats.finance(ctx, query, restoreGap));
T('GET', 'finance/hours', ({ ctx, query }) => financeByHour(ctx, query, restoreGap));
T('GET', 'my/day', ({ ctx }) => stats.myDay(ctx));
T('GET', 'my/history', ({ ctx, query }) => stats.myHistory(ctx, query));
T('GET', 'my/commissions', ({ ctx, query }) => stats.myCommissions(ctx, query));

T('GET', 'agenda', ({ ctx, query }) => booking.staffAgenda(ctx, query));
T('GET', 'slots', ({ ctx, query }) => booking.staffSlots(ctx, query));
T('POST', 'bookings', ({ ctx, body }) => booking.staffCreateBooking(ctx, body));
T('GET', 'bookings/pending', ({ ctx }) => { requirePerm(ctx, 'agenda.all'); return { items: booking.pendingClose().map((b) => booking.toPublicBooking(b, true)) }; });
T('POST', 'bookings/close-all', ({ ctx }) => booking.closeAllPending(ctx));
T('PATCH', 'bookings/:id', ({ ctx, params, body }) => booking.staffSetStatus(ctx, params.id, body));
T('GET', 'bookings/:id/sync', ({ ctx, params }) => booking.staffSync(ctx, params.id));
T('POST', 'bookings/:id/sync', ({ ctx, params }) => booking.staffSync(ctx, params.id, { retry: true }));
T('GET', 'alerts', ({ ctx }) => booking.staffAlerts(ctx));
T('POST', 'alerts/ack', ({ ctx, body }) => alerts.acknowledge(ctx, body));
T('POST', 'bookings/:id/reschedule', ({ ctx, params, body }) => booking.staffReschedule(ctx, params.id, body));
T('PUT', 'bookings/:id/order', ({ ctx, params, body }) => booking.staffOrder(ctx, params.id, body));
T('POST', 'bookings/:id/cancel', ({ ctx, params, body }) => booking.staffCancel(ctx, params.id, body));
T('POST', 'blocks', ({ ctx, body }) => booking.staffCreateBlock(ctx, body));
T('DELETE', 'blocks/:id', ({ ctx, params }) => booking.staffDeleteBlock(ctx, params.id));

T('GET', 'clients', ({ ctx, query }) => clients.listClients(ctx, query));
T('POST', 'clients', ({ ctx, body }) => clients.createClient(ctx, body));
T('GET', 'clients/duplicates', ({ ctx }) => clients.listDuplicates(ctx));
T('POST', 'clients/:id/merge', ({ ctx, params, body }) => clients.mergeClients(ctx, params.id, body));
T('POST', 'clients/:id/distinct', ({ ctx, params, body }) => clients.markDistinct(ctx, params.id, body));
T('GET', 'clients/:id', ({ ctx, params }) => clients.getClient(ctx, params.id));
T('POST', 'clients/:id/block', ({ ctx, params, body }) => booking.blockClient(ctx, params.id, body));
T('POST', 'clients/:id/reset', ({ ctx, params }) => local.createSiteReset(ctx, params.id));
T('POST', 'clients/:id/erase', ({ ctx, params }) => eraseClient(ctx, params.id));
T('PATCH', 'clients/:id', ({ ctx, params, body }) => clients.updateClient(ctx, params.id, body));

T('GET', 'crm/returns', ({ ctx, query }) => crm.returns(ctx, query));
T('POST', 'crm/contacts', ({ ctx, body }) => crm.prepareContact(ctx, body));
T('POST', 'crm/contacts/register', ({ ctx, body }) => crm.registerContact(ctx, body));
T('POST', 'crm/contacts/:id/open', ({ ctx, params, body }) => crm.openWhatsApp(ctx, params.id, body));
T('PATCH', 'crm/contacts/:id', ({ ctx, params, body }) => crm.saveResult(ctx, params.id, body));
T('GET', 'crm/templates', ({ ctx }) => crm.listTemplates(ctx));
T('PUT', 'crm/templates/:id', ({ ctx, params, body }) => crm.saveTemplate(ctx, params.id, body));
T('PUT', 'crm/rules', ({ ctx, body }) => crm.saveRules(ctx, body));
T('GET', 'waitlist', ({ ctx }) => waitlist.listWaitlist(ctx));
T('POST', 'waitlist', ({ ctx, body }) => waitlist.addToWaitlist(ctx, body));
T('DELETE', 'waitlist/:id', ({ ctx, params }) => waitlist.removeFromWaitlist(ctx, params.id));

T('GET', 'categories', ({ ctx, query }) => ({ categories: catalog.listCategories(ctx, query.get('kind')) }));
T('POST', 'categories', ({ ctx, body }) => catalog.saveCategory(ctx, null, body));
T('PATCH', 'categories/:id', ({ ctx, params, body }) => catalog.saveCategory(ctx, params.id, body));
T('POST', 'services', ({ ctx, body }) => catalog.saveService(ctx, null, body));
T('PATCH', 'services/:id', ({ ctx, params, body }) => catalog.saveService(ctx, params.id, body));
T('GET', 'products', ({ ctx }) => catalog.listProducts(ctx));
T('POST', 'products', ({ ctx, body }) => catalog.saveProduct(ctx, null, body));
T('PATCH', 'products/:id', ({ ctx, params, body }) => catalog.saveProduct(ctx, params.id, body));
T('GET', 'pros', ({ ctx }) => ({ pros: catalog.listPros(ctx) }));
T('POST', 'pros', ({ ctx, body }) => catalog.savePro(ctx, null, body));
T('PATCH', 'pros/:id', ({ ctx, params, body }) => catalog.savePro(ctx, params.id, body));
T('GET', 'access', ({ ctx }) => ({ access: catalog.listAccess(ctx) }));
T('POST', 'access', ({ ctx, body }) => catalog.saveAccess(ctx, null, body));
T('POST', 'access/:id/invite', ({ ctx, params }) => local.createInvite(ctx, { staffId: params.id }));
T('POST', 'pros/:id/invite', ({ ctx, params }) => local.createInvite(ctx, { proId: params.id }));
T('PATCH', 'access/:id', ({ ctx, params, body }) => catalog.saveAccess(ctx, params.id, body));
T('GET', 'integrations', ({ ctx }) => { requirePerm(ctx, 'settings.manage'); return { google: { enabled: config.googleEnabled, local: config.localLogin, cloudflare: config.cloudflareHosted, demo: config.demoMode, callbacks: [...new Set([oauth.callbackUrl('site'), oauth.callbackUrl('staff')])] } }; });
T('PUT', 'settings', ({ ctx, body }) => catalog.updateSettings(ctx, body));
T('POST', 'media', ({ ctx, raw }) => media.saveImage(ctx, raw));
T('GET', 'audit', ({ ctx, query }) => { requirePerm(ctx, 'audit.view'); return { items: listAudit(EST, { before: Number(query.get('before')) || null, limit: 60 }) }; });

/* ───────────── HTTP ───────────── */
const PRIVATE_HOST = /^(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
/** Host → o que ele serve. Desconhecido = null (404). Sem HTTPS (desenvolvimento) aceita localhost e a rede local. */
function resolveHost(req) {
  const host = String(req.headers.host || '').toLowerCase();
  const isPublic = host === config.publicHost, isAdmin = host === config.adminHost;
  if (isPublic || isAdmin) return { site: isPublic, staff: isAdmin, alias: false };
  if (!config.https && !config.production && PRIVATE_HOST.test(host)) return { site: true, staff: true, alias: true };
  return null;
}

async function readRaw(req, max) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new HttpError(413, max > 100_000 ? 'Imagem muito grande (máximo 2 MB)' : 'Requisição muito grande', { code: 'too_large' });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/** Mutação só da própria origem (além do SameSite). */
function sameOrigin(req) {
  const { origin } = req.headers;
  if (!origin) return !req.headers['sec-fetch-site'] || ['same-origin', 'none'].includes(req.headers['sec-fetch-site']);
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()', 'Cross-Origin-Opener-Policy': 'same-origin',
  ...(config.https ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data: blob: https://*.googleusercontent.com",
  "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'"].join('; ');

function send(res, status, data, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY, ...headers }).end(JSON.stringify(data));
}
const text = (res, status, message) => { if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY }).end(message); };
const redirect = (res, to) => { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }).end(); };

/* ── Arquivos ── */
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

async function file(req, res, rel) {
  const path = normalize(join(PUBLIC, rel));
  const info = path.startsWith(PUBLIC) && await stat(path).catch(() => null);
  if (!info || !info.isFile()) return text(res, 404, 'Não encontrado');
  const ext = extname(path), etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
  const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream', ETag: etag, 'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache', ...SECURITY, ...(ext === '.html' ? { 'Content-Security-Policy': CSP } : {}) };
  if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
  res.writeHead(200, headers).end(await readFile(path));
}

function manifest(app) {
  const s = getSettings(EST);
  const base = { site: ['/', s.name, 'site', [['Agendar', '/#/agendar'], ['Meus horários', '/#/horarios']]], admin: ['/admin/', `${s.name} · Gestão`, 'gestao', [['Agenda', '/admin/#/agenda'], ['CRM', '/admin/#/crm']]] }[app];
  const icons = (size, purpose) => ({ src: `/icons/${base[2]}${purpose ? '-maskable' : ''}-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', ...(purpose ? { purpose } : {}) });
  return {
    id: base[0], start_url: base[0], scope: base[0], name: base[1], short_name: app === 'admin' ? 'TeuRitmo' : s.name.slice(0, 12), lang: 'pt-BR', display: 'standalone', ...(app === 'admin' ? { background_color: '#141012', theme_color: '#141012' } : { background_color: '#ffffff', theme_color: '#ffffff' }),
    icons: [icons(192), icons(512), icons(512, 'maskable')], shortcuts: base[3].map(([name, url]) => ({ name, url })),
  };
}

function serveStatic(req, res, path, host) {
  if (path.startsWith('/media/')) {
    const img = media.getImage(path.slice(7));
    if (!img) return text(res, 404, 'Não encontrado');
    return res.writeHead(200, { 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ...SECURITY, 'Content-Security-Policy': "default-src 'none'" }).end(img.bytes);
  }
  if (/^\/(shared|icons)\/[\w./-]+$/.test(path) || path === '/sw.js') return file(req, res, path);
  if (path === '/brand.css') return res.writeHead(200, { 'Content-Type': TYPES['.css'], 'Cache-Control': 'no-cache', ...SECURITY }).end(brandCss(getSettings(EST).brandColor));
  const m = /^\/manifest-(site|admin)\.webmanifest$/.exec(path);
  if (m) return res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache', ...SECURITY }).end(JSON.stringify(manifest(m[1])));

  if (/^\/admin(\/|$)/.test(path)) {
    if (!host.staff) return redirect(res, `${config.adminOrigin}/admin/`);
    if (path === '/admin') return redirect(res, '/admin/');
    return file(req, res, extname(path) ? path : '/admin/index.html');
  }
  if (/^\/(painel|equipe)(\/|$)/.test(path)) return redirect(res, `${host.staff ? '' : config.adminOrigin}/admin/`); // endereços de versões anteriores
  if (!host.site) return path === '/' ? redirect(res, '/admin/') : text(res, 404, 'Não encontrado');
  if (path.startsWith('/site/')) return file(req, res, path);
  return extname(path) ? text(res, 404, 'Não encontrado') : file(req, res, '/index.html');
}

async function handle(req, res) {
  let url;
  try {
    if (req.url.startsWith('/')) url = new URL(`http://agenda.local${req.url}`); else throw new Error();
    url.path = decodeURIComponent(url.pathname);
    if (url.path.includes('\0')) throw new Error();
  } catch { throw new HttpError(400, 'Endereço inválido', { code: 'bad_request' }); }
  const { path } = url;
  // Só diz se atende: nada de versão, caminho ou contagem. 503 quando o banco não responde ou não aceita escrita.
  if (path === '/healthz') {
    try { db.exec('BEGIN IMMEDIATE; ROLLBACK'); return send(res, 200, { ok: true }); } catch (err) { log.error('health.failed', { message: err.message }); return send(res, 503, { ok: false }); }
  }
  const host = resolveHost(req);
  if (!host) log.warn('security.unknown_host', { ip: clientIp(req) });
  if (!host) return text(res, 404, 'Endereço não reconhecido. Confira PUBLIC_URL e ADMIN_URL.');

  if (path === '/auth/google' && req.method === 'GET') {
    const area = url.searchParams.get('area') === 'staff' || !host.site ? 'staff' : 'site';
    const origin = area === 'staff' ? config.adminOrigin : config.publicOrigin;
    // Abriu por 127.0.0.1, IP ou outro domínio: o login começa e termina no endereço oficial, senão o cookie se perde
    if (host.alias || !host[area]) return redirect(res, `${origin}/auth/google?area=${area}&next=${encodeURIComponent(oauth.safeNext(url.searchParams.get('next')))}`);
    return redirect(res, oauth.begin(req, res, { purpose: 'login', area, next: url.searchParams.get('next') }));
  }
  if (path === '/auth/google/callback' && req.method === 'GET') return oauth.callback(req, res, url.searchParams, host.site ? 'site' : 'staff');
  if (!path.startsWith('/api/')) {
    if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, 'Método não permitido');
    return serveStatic(req, res, path, host);
  }

  const route = routes.find((r) => host[r.area] && r.method === req.method && r.re.test(path));
  if (!route) throw new HttpError(404, 'Rota não encontrada');
  if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Origem não permitida', { code: 'origin' });
  const ip = clientIp(req);
  limit(`api:${ip}`, 900, 60_000);
  if (req.method !== 'GET') limit(`write:${ip}`, 240, 60_000);

  const c = { req, res, query: url.searchParams, params: Object.fromEntries(route.keys.map((k, i) => [k, route.re.exec(path)[i + 1]])) };
  if (route.area === 'site') {
    c.user = site.siteUser(req);
    if (route.auth && !c.user) throw new HttpError(401, 'Entre para continuar', { code: 'login_required' });
  } else if (route.auth !== 'none') c.ctx = staff.staffContext(req, { allowPending: route.auth === 'pending' });

  if (req.method !== 'GET') {
    if (path === '/api/staff/media') c.raw = await readRaw(req, media.MAX_BYTES);
    else {
      const raw = await readRaw(req, 64 * 1024);
      try { c.body = raw.length ? JSON.parse(raw.toString('utf8')) : {}; } catch { throw new HttpError(400, 'JSON inválido', { code: 'invalid_body' }); }
      if (c.body === null || typeof c.body !== 'object' || Array.isArray(c.body)) throw new HttpError(400, 'Envie um objeto JSON', { code: 'invalid_body' });
    }
  }
  const result = await route.handler(c);
  if (result !== undefined) send(res, 200, result);
}

const server = createServer((req, res) => {
  const started = Date.now();
  // Todo erro termina aqui: nenhuma requisição derruba o processo.
  const id = randomBytes(6).toString('hex');
  res.setHeader('X-Request-Id', id);
  request.run({ id }, () => Promise.resolve().then(() => handle(req, res)).catch((err) => {
    const api = !req.url.startsWith('/auth/');
    if (err instanceof HttpError) {
      const { status, ...extra } = err;
      const where = { method: req.method, path: req.url.split('?')[0], ip: clientIp(req) };
      if (status === 429) log.warn('security.rate_limited', where);
      else if (status === 403) log.warn('security.forbidden', { ...where, code: extra.code });
      else if (status === 401 && req.url.startsWith('/api/staff/')) log.info('security.no_session', where);
      const headers = extra.retryAfter ? { 'Retry-After': String(extra.retryAfter) } : {};
      return api ? send(res, status, { error: err.message, ...extra }, headers) : text(res, status, err.message);
    }
    if (err.code === 'ECONNRESET' && !req.complete) return res.destroy(); // o cliente desistiu no meio do envio
    log.error('http.error', { method: req.method, path: req.url.split('?')[0], message: err.message, stack: err.stack?.split('\n').slice(1, 4).join(' | ') });
    return api ? send(res, 500, { error: `Algo deu errado do nosso lado. Tente de novo. (código ${id})`, code: 'internal' }) : text(res, 500, `Algo deu errado. Tente de novo. (código ${id})`);
  }).catch((err) => { log.error('http.unhandled', { message: err.message }); res.destroy(); }));
  res.on('finish', () => log.debug('http', { method: req.method, path: req.url.split('?')[0], status: res.statusCode, ms: Date.now() - started }));
});
server.on('error', (err) => { log.error('server.listen_failed', { code: err.code, port: config.port }); process.exit(1); });
server.on('clientError', (err, socket) => { if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'); });
process.on('unhandledRejection', (err) => log.error('process.unhandled_rejection', { message: err?.message || String(err) }));

const safely = (name, fn) => () => Promise.resolve().then(fn).catch((err) => log.error(name, { message: err.message }));
setInterval(safely('job.sweep', booking.sweep), 15_000).unref();
setInterval(safely('job.google', sync.processQueue), 30_000).unref();
setInterval(safely('job.reconcile', reconcilePending), 30_000).unref();
reconcilePending().catch((err) => log.error('restore.reconcile', { message: err.message }));
setInterval(safely('job.conflicts', alerts.sweepConflicts), config.conflictCheckMs).unref();
setInterval(safely('job.export', () => runScheduled()), config.exportCheckMs).unref();
setInterval(safely('job.images', () => { const s = getSettings(EST); media.sweepImages([s.logo, s.cover]); }), 3600_000).unref();
booking.sweep();
clients.joinOnce();
sync.kick();

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    log.info('server.stop', { signal });
    const close = () => { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* já fechado */ } process.exit(0); };
    server.close(close);
    server.closeAllConnections?.();
    setTimeout(close, 3000).unref();
  });
}

server.listen(config.port, () => {
  log.info('server.start', { mode: config.demoMode ? 'demo' : config.production ? 'production' : 'development', node: process.version, schema: db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v });
  console.log(`Agenda no ar\n  Agendamento: ${config.publicOrigin}/\n  Gestão:      ${config.adminOrigin}/admin/`);
  console.log(`  Modo: ${config.demoMode ? 'DEMONSTRAÇÃO (dados fictícios, login sem senha)' : config.production ? 'produção' : 'desenvolvimento'} · Google: ${config.googleEnabled ? 'configurado' : 'não configurado'} · banco: ${config.dbFile}`);
  if (config.googleEnabled) console.log(`  URIs de redirecionamento no Google Cloud: ${[...new Set([oauth.callbackUrl('site'), oauth.callbackUrl('staff')])].join('  e  ')}`);
  if (!config.demoMode && !config.googleEnabled) console.log('  Ninguém consegue entrar ainda: configure o Google (README) ou use "npm run demo".');
  if (!config.demoMode && !db.prepare("SELECT 1 FROM staff WHERE role = 'owner' AND active = 1").get()) console.log('  Nenhum administrador: defina OWNER_EMAILS com o e-mail Google do proprietário e reinicie.');
});
