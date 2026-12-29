// Monta a simulação para navegador em dist-demo/: servidor e frontend reais, sem mudar a lógica.
// Uso: node demo/build.mjs [pasta-do-sql.js]
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const here = fileURLToPath(new URL('.', import.meta.url));
const out = join(root, 'dist-demo');
const sqljs = process.argv[2] || join(root, 'node_modules/sql.js/dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'vendor'), { recursive: true });

cpSync(join(here, 'index.html'), join(out, 'index.html'));
cpSync(join(here, 'host.js'), join(out, 'host.js'));
cpSync(join(here, 'shims'), join(out, 'shims'), { recursive: true });
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) cpSync(join(sqljs, f), join(out, 'vendor', f));
cpSync(join(root, 'server'), join(out, 'server'), { recursive: true });

// Frontend: arquivos em app/, caminhos absolutos viram relativos
const app = join(out, 'app');
for (const d of ['shared', 'site', 'painel', 'plataforma']) cpSync(join(root, 'public', d), join(app, d), { recursive: true });
mkdirSync(join(app, 'icons'), { recursive: true });
for (const f of ['site-192.png', 'painel-192.png']) cpSync(join(root, 'public/icons', f), join(app, 'icons', f));
cpSync(join(here, 'child-shim.js'), join(app, 'child-shim.js'));

const html = (src, dest) => {
  let s = readFileSync(src, 'utf8');
  s = s.replace(/<link rel="manifest"[^>]*>\s*/g, '')
    .replace(/"\/(shared|site|painel|plataforma|icons)\//g, '"$1/')
    .replace('href="/icon.svg"', 'href="icons/site-192.png"')
    .replace('<script type="module"', '<script src="child-shim.js"></script>\n  <script type="module"');
  writeFileSync(dest, s);
};
html(join(root, 'public/index.html'), join(app, 'site.html'));
html(join(root, 'public/painel/index.html'), join(app, 'painel.html'));
html(join(root, 'public/plataforma/index.html'), join(app, 'plataforma.html'));

const patch = (file, pairs) => {
  const p = join(app, file);
  let s = readFileSync(p, 'utf8');
  for (const [a, b] of pairs) {
    if (!s.includes(a)) throw new Error(`trecho não encontrado em ${file}: ${a}`);
    s = s.split(a).join(b);
  }
  writeFileSync(p, s);
};
patch('painel/app.js', [
  ["const base = location.pathname.startsWith('/painel') ? '/painel' : '';", "const base = '';"],
  ['location.replace(`${base}/`);', 'location.reload();'],
  ["history.replaceState(null, '', `${base}/`);", "history.replaceState(null, '', location.pathname);"],
]);
patch('site/app.js', [["history.replaceState(null, '', '/#agendar');", "history.replaceState(null, '', `${location.pathname}#agendar`);"]]);
patch('shared/ui.js', [["if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;", 'return; // sem service worker na simulação']]);

const count = (d) => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(join(d, e.name)) : 1), 0);
console.log(`dist-demo/ pronto (${count(out)} arquivos)`);
