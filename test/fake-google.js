// Google de mentira para os testes: OAuth (código, PKCE, refresh, revogação), certificados e Calendar.
// O servidor da agenda fala com ele quando NODE_ENV=test e GOOGLE_FAKE_URL apontam para cá.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';

export const CLIENT_ID = 'cliente-teste.apps.googleusercontent.com', CLIENT_SECRET = 'segredo-de-teste';
export const CALENDAR = 'https://www.googleapis.com/auth/calendar.events';
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const newKey = (kid) => { const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }); return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } }; };

export async function startFakeGoogle() {
  const key = newKey('k1'), impostor = newKey('k1'); // mesmo kid, outra chave: assinatura não confere
  const g = {
    codes: new Map(), refresh: new Map(), access: new Map(), calendars: new Map(), requests: [], issued: [],
    /** Falhas simuladas. token/refresh: código de erro OAuth · calendar: status HTTP em tudo · write: status só ao gravar (a consulta funciona) · slowWrite: ms só ao gravar · delay: ms · lose: grava e responde erro · claims: troca campos do id_token */
    fail: {},
    reset() { g.fail = {}; },

    /** A pessoa escolhe a conta e aceita (ou não) na tela do Google. Devolve o caminho de volta para o servidor. */
    approve(authUrl, { email, name = email.split('@')[0], sub = `sub-${email}`, verified = true, calendar = true, cancel = false, noRefresh = false }) {
      const q = new URL(authUrl).searchParams, back = new URL(q.get('redirect_uri'));
      back.searchParams.set('state', q.get('state'));
      if (cancel) back.searchParams.set('error', 'access_denied');
      else {
        const code = `code-${randomBytes(12).toString('hex')}`;
        const scope = q.get('scope').split(' ').filter((s) => s !== CALENDAR || calendar).join(' ');
        g.codes.set(code, { q, scope, user: { email, name, sub, verified }, noRefresh });
        back.searchParams.set('code', code);
      }
      return { origin: back.origin, path: back.pathname + back.search };
    },
    /** A pessoa remove o acesso do aplicativo na conta Google dela. */
    revoke(email) { for (const m of [g.refresh, g.access]) for (const [t, v] of m) if (v.user.email === email) m.delete(t); },
    expireAccess() { g.access.clear(); },
    events: (email) => [...(g.calendars.get(`sub-${email}`)?.values() || [])].filter((e) => e.status !== 'cancelled'),
    addEvent(email, event) { const sub = `sub-${email}`; if (!g.calendars.has(sub)) g.calendars.set(sub, new Map()); const id = `ext${randomBytes(6).toString('hex')}`; g.calendars.get(sub).set(id, { id, status: 'confirmed', ...event }); return id; },
    count: (method, re) => g.requests.filter((r) => r.method === method && re.test(r.path)).length,
    stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
  const issue = (map, prefix, value) => { const t = `${prefix}${randomBytes(18).toString('hex')}`; map.set(t, value); g.issued.push(t); return t; };
  const idToken = ({ user, q }) => {
    const now = Math.floor((Date.now() + (g.shift || 0)) / 1000), { signature, alg = 'RS256', ...claims } = g.fail.claims || {};
    const body = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: user.sub, email: user.email, email_verified: user.verified, name: user.name, picture: 'https://lh3.googleusercontent.com/a/foto', iat: now, exp: now + 3600, nonce: q.get('nonce'), ...claims };
    const head = `${b64({ alg, kid: 'k1', typ: 'JWT' })}.${b64(body)}`;
    return `${head}.${sign('RSA-SHA256', Buffer.from(head), (signature === 'errada' ? impostor : key).privateKey).toString('base64url')}`;
  };

  function token(p) {
    if (g.fail.token) return [g.fail.token === 'invalid_client' ? 401 : 400, { error: g.fail.token, error_description: 'simulado' }];
    if (p.get('client_id') !== CLIENT_ID || p.get('client_secret') !== CLIENT_SECRET) return [401, { error: 'invalid_client' }];
    if (p.get('grant_type') === 'refresh_token') {
      if (g.fail.refresh) return [g.fail.refresh === 'invalid_grant' ? 400 : 503, { error: g.fail.refresh }];
      const grant = g.refresh.get(p.get('refresh_token'));
      return grant ? [200, { access_token: issue(g.access, 'ya29.', grant), expires_in: 3599, scope: grant.scope, token_type: 'Bearer' }] : [400, { error: 'invalid_grant' }];
    }
    const c = g.codes.get(p.get('code'));
    g.codes.delete(p.get('code'));
    if (!c) return [400, { error: 'invalid_grant' }];
    if (p.get('redirect_uri') !== c.q.get('redirect_uri')) return [400, { error: 'redirect_uri_mismatch' }];
    if (createHash('sha256').update(p.get('code_verifier') || '').digest('base64url') !== c.q.get('code_challenge')) return [400, { error: 'invalid_grant', error_description: 'PKCE' }];
    const grant = { user: c.user, scope: c.scope };
    return [200, {
      access_token: issue(g.access, 'ya29.', grant), expires_in: 3599, scope: c.scope, token_type: 'Bearer', id_token: idToken(c),
      ...(c.q.get('access_type') === 'offline' && !c.noRefresh ? { refresh_token: issue(g.refresh, '1//', grant) } : {}),
    }];
  }

  function calendar(req, path, body) {
    if (g.fail.write && req.method !== 'GET') return [g.fail.write, { error: { code: g.fail.write, errors: [{ reason: 'backendError' }] } }];
    if (g.fail.calendar) return [g.fail.calendar, { error: { code: g.fail.calendar, errors: [{ reason: g.fail.reason || 'backendError' }] } }];
    const grant = g.access.get(String(req.headers.authorization || '').replace('Bearer ', ''));
    if (!grant) return [401, { error: { code: 401, errors: [{ reason: 'authError' }] } }];
    if (!grant.scope.split(' ').includes(CALENDAR)) return [403, { error: { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'insufficientPermissions' }] } }];
    if (!g.calendars.has(grant.user.sub)) g.calendars.set(grant.user.sub, new Map());
    const cal = g.calendars.get(grant.user.sub), id = decodeURIComponent(path.split('/')[5] || '');
    if (req.method === 'GET' && id) return cal.has(id) ? [200, { id, ...cal.get(id) }] : [404, { error: { errors: [{ reason: 'notFound' }] } }];
    if (req.method === 'GET') return [200, { items: [...cal.values()] }];
    if (req.method === 'POST') {
      if (!/^[a-v0-9]{5,1024}$/.test(body.id)) return [400, { error: { errors: [{ reason: 'invalid' }] } }];
      if (cal.has(body.id)) return [409, { error: { errors: [{ reason: 'duplicate' }] } }];
      cal.set(body.id, { status: 'confirmed', ...body });
      return [200, cal.get(body.id)];
    }
    if (!cal.has(id)) return [404, { error: { errors: [{ reason: 'notFound' }] } }];
    if (req.method === 'PUT') { cal.set(id, { ...body, id }); return [200, cal.get(id)]; }
    if (cal.get(id).status === 'cancelled') return [410, { error: { errors: [{ reason: 'deleted' }] } }];
    cal.get(id).status = 'cancelled';
    return [204, null];
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8'), { pathname: path } = new URL(req.url, 'http://fake');
    g.requests.push({ method: req.method, path, text });
    if (g.fail.slowWrite && path.startsWith('/calendar') && req.method !== 'GET') await new Promise((r) => { setTimeout(r, g.fail.slowWrite); });
    if (g.fail.delay) await new Promise((r) => { setTimeout(r, g.fail.delay); });
    // Navegador de verdade (test/ui): a pessoa responde na hora o que estiver em g.answer
    if (path === '/auth' && g.answer) { const b = g.approve(`${g.url}${req.url}`, g.answer); return res.writeHead(302, { Location: b.origin + b.path }).end(); }
    let out = [404, {}];
    if (path === '/token') out = token(new URLSearchParams(text));
    else if (path === '/certs') out = [200, { keys: [key.jwk] }];
    else if (path === '/revoke') { const t = new URLSearchParams(text).get('token'), known = g.refresh.get(t); if (known) g.revoke(known.user.email); out = [known ? 200 : 400, {}]; }
    else if (path.startsWith('/calendar/calendars/primary/events')) {
      out = calendar(req, path, text ? JSON.parse(text) : null);
      if (g.fail.lose && req.method !== 'GET') out = [500, {}]; // gravou, mas a resposta se perdeu no caminho
    }
    res.writeHead(out[0], { 'Content-Type': 'application/json' }).end(out[1] === null ? undefined : JSON.stringify(out[1]));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  g.url = `http://127.0.0.1:${server.address().port}`;
  g.env = { DEMO_MODE: 'false', GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, GOOGLE_FAKE_URL: g.url };
  return g;
}
