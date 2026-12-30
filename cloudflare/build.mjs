// Monta dist/: server.js (o servidor do produto, com o que é do Node trocado pelos equivalentes de shims/) e public/ (as telas).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname, root = join(here, '..'), dist = join(here, 'dist'), shim = (n) => join(here, 'shims', n);
const NODE = { 'node:sqlite': 'sqlite.js', 'node:fs': 'node.js', 'node:fs/promises': 'node.js', 'node:http': 'node.js', 'node:child_process': 'node.js' };
mkdirSync(join(dist, 'public'), { recursive: true });

const adapt = {
  name: 'cloudflare',
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (a) => (NODE[a.path] ? { path: shim(NODE[a.path]) } : { path: a.path, external: true }));
    b.onResolve({ filter: /\/manual-backup\.js$/ }, () => ({ path: shim('manual-backup.js') }));
    // Os dados de demonstração não vão para cá, e sem este import o servidor pode ser carregado de uma vez, dentro do objeto
    b.onLoad({ filter: /server\/db\.js$/ }, ({ path }) => {
      const text = readFileSync(path, 'utf8'), seed = "const { seedDemo } = await import('./seed.js');";
      if (!text.includes(seed)) throw new Error('server/db.js mudou: confira a carga da demonstração');
      return { contents: text.replace(seed, "throw new Error('A demonstração não roda no Cloudflare'); const seedDemo = null;"), loader: 'js' };
    });
  },
};
await build({
  stdin: { contents: "import { started } from './shims/state.js'; export { due, use } from './shims/state.js'; import { listening } from './shims/node.js'; export function boot() { require('../server/index.js'); started(); return listening(); }", resolveDir: here },
  outfile: join(dist, 'server.js'), bundle: true, format: 'esm', target: 'es2022', legalComments: 'none', logLevel: 'warning', charset: 'utf8',
  inject: [shim('globals.js')], define: { 'import.meta.url': '"file:///app/server/index.js"' }, external: ['node:*'], plugins: [adapt],
});

cpSync(join(root, 'public'), join(dist, 'public'), { recursive: true });
// Os mesmos cabeçalhos de segurança que o servidor manda com as telas
const index = readFileSync(join(root, 'server/index.js'), 'utf8'), csp = new Function(`return ${/const CSP = (\[[\s\S]*?\]\.join\('; '\));/.exec(index)[1]}`)();
writeFileSync(join(dist, 'public/_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
  Content-Security-Policy: ${csp}
  X-Robots-Tag: noindex
/shared/*.woff2
  Cache-Control: public, max-age=31536000, immutable
`);
console.log(`servidor: ${(readFileSync(join(dist, 'server.js')).length / 1024).toFixed(0)} KB`);
