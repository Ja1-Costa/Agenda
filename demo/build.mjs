// Monta a simulação para navegador em dist-demo/: servidor e frontend reais, sem mudar a lógica.
// Uso: node demo/build.mjs <pasta-do-sql.js> <pasta-de-saída nova>   (não apaga nada: escolha uma pasta nova)
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.argv[3] || join(root, 'dist-demo');
const sqljs = process.argv[2] || join(root, 'node_modules/sql.js/dist');
if (existsSync(out)) throw new Error(`${out} já existe. Escolha uma pasta nova.`);
mkdirSync(join(out, 'vendor'), { recursive: true });

cpSync(join(here, 'index.html'), join(out, 'index.html'));
cpSync(join(here, 'host.js'), join(out, 'host.js'));
cpSync(join(here, 'shims'), join(out, 'shims'), { recursive: true });
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) cpSync(join(sqljs, f), join(out, 'vendor', f));
cpSync(join(root, 'server'), join(out, 'server'), { recursive: true });
cpSync(join(here, 'shims/node-vault.js'), join(out, 'server/vault.js'));
mkdirSync(join(out, 'public/shared'), { recursive: true });
cpSync(join(root, 'public/shared/brand.js'), join(out, 'public/shared/brand.js')); // o servidor também usa

// Frontend: arquivos em app/, caminhos absolutos viram relativos
const app = join(out, 'app');
for (const d of ['shared', 'site', 'admin', 'equipe']) cpSync(join(root, 'public', d), join(app, d), { recursive: true });
mkdirSync(join(app, 'icons'), { recursive: true });
for (const f of ['site-192.png', 'equipe-192.png']) cpSync(join(root, 'public/icons', f), join(app, 'icons', f));
cpSync(join(here, 'child-shim.js'), join(app, 'child-shim.js'));

const html = (src, dest) => {
  let s = readFileSync(src, 'utf8');
  s = s.replace(/<link rel="manifest"[^>]*>\s*/g, '')
    .replace(/<link rel="stylesheet" href="\/brand.css"[^>]*>\s*/, '') // a cor é aplicada pelo próprio app
    .replace(/"\/(shared|site|admin|equipe|icons)\//g, '"$1/')
    .replace('<script type="module"', '<script src="child-shim.js"></script>\n  <script type="module"');
  writeFileSync(dest, s);
};
html(join(root, 'public/index.html'), join(app, 'site.html'));
html(join(root, 'public/admin/index.html'), join(app, 'admin.html'));
html(join(root, 'public/equipe/index.html'), join(app, 'equipe.html'));

const patch = (file, pairs) => {
  const p = join(app, file);
  let s = readFileSync(p, 'utf8');
  for (const [a, b] of pairs) {
    if (!s.includes(a)) throw new Error(`trecho não encontrado em ${file}: ${a}`);
    s = s.split(a).join(b);
  }
  writeFileSync(p, s);
};
// Trocar de área = trocar de aba na página-mãe (window.__area vem de child-shim.js)
patch('shared/staff/session.js', [['location.replace(`/${r.area}/`)', 'window.__area(r.area)'], ['location.replace(`/${me.area}/${location.search}`)', 'window.__area(me.area)'], ['location.replace(location.pathname)', 'location.reload()']]);
patch('site/app.js', [["location.replace('/');", 'location.reload();'], ["history.replaceState(null, '', '/');", "history.replaceState(null, '', location.pathname);"]]);
patch('shared/ui.js', [["export const registerSW = () => {", 'export const registerSW = () => { return; // sem service worker na simulação\n ']]);
for (const f of ['shared/ui.js', 'admin/views/products.js', 'site/views/home.js']) patch(f, [['src="/media/', 'data-photo="/media/']]);
patch('shared/ui.js', [['src="${p.photo ?', 'data-photo="${p.photo ?']]);
patch('shared/tokens.css', [['url(/shared/figtree.woff2)', 'url(figtree.woff2)']]);

const count = (d) => readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(join(d, e.name)) : 1), 0);
console.log(`${out} pronto (${count(out)} arquivos)`);
