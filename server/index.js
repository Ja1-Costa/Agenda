// Servidor HTTP do Navalha & Tinta — API + arquivos estáticos, sem dependências.
import { config } from './config.js';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminData, createService, requireAdmin, saveCommissions, setUserRole, updatePro, updateService, updateSettings } from './admin.js';
import { currentUser, demoLogin, demoUsers, googleCallback, googleStart, logout, publicUser } from './auth.js';
import { availability, cancelBooking, confirmHold, createHold, myBookings, releaseHold, sweepHolds } from './booking.js';
import { db, getPros, getServices, getSettings } from './db.js';
import { stream } from './events.js';
import { HttpError } from './http-error.js';
import { dashboard } from './stats.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.json': 'application/json',
};

/* ───────────── Rotas ───────────── */
const routes = [];
const on = (method, path, handler, { auth } = {}) => {
  const keys = [];
  const re = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
  routes.push({ method, re, keys, handler, auth });
};

const requireUser = (u) => { if (!u) throw new HttpError(401, 'Entre com sua conta para continuar', { code: 'login_required' }); };

// Público (navegação anônima: catálogo, preços e disponibilidade)
on('GET', '/api/catalog', ({ user }) => {
  const settings = getSettings();
  const cats = settings.categories;
  return {
    settings,
    professionals: getPros().filter((p) => cats[p.category]).map(({ email, ...p }) => p),
    services: getServices().filter((s) => cats[s.category]),
    me: publicUser(user),
    auth: { google: config.googleEnabled, demo: config.demoLogin, demoUsers: demoUsers() },
    timezone: config.timezone,
    holdMinutes: config.holdMinutes,
    bookingWindowDays: config.bookingWindowDays,
  };
});
on('GET', '/api/availability', ({ query, user }) => availability({
  proId: query.get('pro'), serviceId: query.get('service'), from: query.get('from'), days: query.get('days'),
}, user));
on('GET', '/api/stream', ({ req, res }) => { stream(req, res); return undefined; });

// Login / sessão
on('GET', '/auth/google', ({ req, res, query }) => { googleStart(req, res, query); });
on('GET', '/auth/google/callback', ({ req, res, query }) => googleCallback(req, res, query));
on('POST', '/api/auth/demo', ({ res, body }) => demoLogin(res, body));
on('POST', '/api/auth/logout', ({ req, res }) => logout(req, res));
on('GET', '/api/me', ({ user }) => ({ me: publicUser(user) }));
on('PUT', '/api/me/prefs', ({ user, body }) => {
  const prefs = JSON.stringify(body?.prefs ?? {});
  if (prefs.length > 4000) throw new HttpError(400, 'Preferências muito grandes');
  db.prepare('UPDATE users SET prefs = ? WHERE id = ?').run(prefs, user.id);
  return { ok: true };
}, { auth: 'user' });

// Agendamento (exige login)
on('POST', '/api/holds', ({ user, body }) => createHold(user, body), { auth: 'user' });
on('DELETE', '/api/holds/:id', ({ user, params }) => releaseHold(user, params.id), { auth: 'user' });
on('POST', '/api/holds/:id/release', ({ user, params }) => releaseHold(user, params.id), { auth: 'user' }); // sendBeacon ao fechar a aba
on('POST', '/api/bookings', ({ user, body }) => confirmHold(user, body), { auth: 'user' });
on('GET', '/api/bookings/mine', ({ user }) => ({ bookings: myBookings(user) }), { auth: 'user' });
on('DELETE', '/api/bookings/:id', ({ user, params }) => cancelBooking(user, params.id), { auth: 'user' });

// Equipe
on('GET', '/api/dashboard', ({ user, query }) => dashboard(user, query), { auth: 'user' });

// Admin
on('GET', '/api/admin', () => adminData(), { auth: 'admin' });
on('PUT', '/api/admin/settings', ({ body }) => updateSettings(body), { auth: 'admin' });
on('POST', '/api/admin/services', ({ body }) => createService(body), { auth: 'admin' });
on('PUT', '/api/admin/services/:id', ({ params, body }) => updateService(params.id, body), { auth: 'admin' });
on('PUT', '/api/admin/professionals/:id', ({ params, body }) => updatePro(params.id, body), { auth: 'admin' });
on('PUT', '/api/admin/commissions', ({ body }) => saveCommissions(body), { auth: 'admin' });
on('PUT', '/api/admin/users/:id/role', ({ user, params, body }) => setUserRole(user, params.id, body), { auth: 'admin' });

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

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

const send = (res, status, data) => {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

async function serveStatic(req, res, pathname) {
  let file = normalize(join(PUBLIC, decodeURIComponent(pathname)));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403).end(); return; }
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch {
    file = join(PUBLIC, 'index.html'); // SPA: rotas do front caem no index
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Cache-Control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=60',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/');
  if (!isApi) return serveStatic(req, res, url.pathname);

  try {
    const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
    if (!route) throw new HttpError(404, 'Rota não encontrada');
    if (req.method !== 'GET' && !sameOrigin(req)) throw new HttpError(403, 'Origem não permitida');

    const user = currentUser(req);
    if (route.auth) requireUser(user);
    if (route.auth === 'admin') requireAdmin(user);

    const m = route.re.exec(url.pathname);
    const params = Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
    const result = await route.handler({ req, res, user, params, query: url.searchParams, body });
    if (result !== undefined) send(res, 200, result);
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, code: err.code });
    console.error(err);
    send(res, 500, { error: 'Erro interno. Tente novamente.' });
  }
});

setInterval(sweepHolds, 15_000).unref();

server.listen(config.port, () => {
  console.log(`Navalha & Tinta em ${config.baseUrl}`);
  console.log(`  Google: ${config.googleEnabled ? 'configurado' : 'não configurado'} · login demo: ${config.demoLogin ? 'ligado' : 'desligado'} · fuso: ${config.timezone}`);
});
