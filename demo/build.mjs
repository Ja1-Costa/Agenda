// Monta a demonstração: node build.mjs <pasta do projeto> <saída>. Telas e servidor são os do produto; só a base muda (shims/).
import { build } from 'esbuild'; import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'; import { join, resolve } from 'node:path';
const [root, out] = process.argv.slice(2).map((p) => resolve(p)), linkAdm = '/gestao/', linkCli = '/cliente/', here = import.meta.dirname, shim = (n) => join(here, 'shims', n);
const MAP = { crypto: 'crypto.js', fs: 'fs.js', 'fs/promises': 'fs.js', sqlite: 'sqlite.js', path: 'misc.js', url: 'misc.js', http: 'misc.js', async_hooks: 'misc.js', child_process: 'misc.js' };
const server = (await build({ stdin: { contents: `import { Buffer } from './shims/buffer.js'; import ${JSON.stringify(join(root, 'server/index.js'))}; globalThis.__SIM_BUFFER = Buffer;`, resolveDir: here }, bundle: true, minify: true, format: 'esm', target: 'es2022', write: false, legalComments: 'none', inject: [shim('globals.js')], define: { global: 'globalThis' }, nodePaths: [join(here, 'node_modules')], logLevel: 'warning',
  plugins: [{ name: 'node', setup(b) { b.onResolve({ filter: /^node:/ }, (a) => ({ path: shim(MAP[a.path.slice(5)]) })); } }] })).outputFiles[0].text;
const patch = (f, pairs) => { let s = readFileSync(f, 'utf8'); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`${f}: ${a}`); s = s.split(a).join(b); } writeFileSync(f, s); };
const APPS = {
  gestao: { title: 'TeuRitmo Gestão, demonstração', src: 'app/admin/index.html', other: ['Página de agendamento', 'Este botão abre o aplicativo do cliente. Aqui ele é uma simulação à parte, com os próprios dados: o que você muda em uma não aparece na outra.', 'Abrir a simulação do cliente', linkCli], about: 'Simulação da gestão de um estabelecimento com hora marcada: início do dia, agenda, CRM de retorno, financeiro, comissões e cadastros, com dados fictícios. A pessoa entra como proprietária, recepção ou colaborador e usa tudo como no aplicativo. Interface em preto e rubi, para celular e computador.' },
  cliente: { title: 'TeuRitmo Cliente, demonstração', src: 'app/index.html', other: ['Página inicial', 'Você já está no aplicativo do cliente.', 'Abrir a simulação da gestão', linkAdm], about: 'Simulação do aplicativo de agendamento do cliente: escolher serviço, profissional, dia e horário, confirmar, remarcar e cancelar, com dados fictícios. Tela de aplicativo para celular, com navegação inferior, em tema claro ou escuro.' },
};
for (const [id, a] of Object.entries(APPS)) {
  const d = join(out, id), app = join(d, 'app'); rmSync(d, { recursive: true, force: true }); mkdirSync(app, { recursive: true });
  writeFileSync(join(d, 'server.js'), server); cpSync(join(here, 'host.js'), join(d, 'host.js'));
  for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) cpSync(join(here, 'node_modules/sql.js/dist', f), join(d, f));
  cpSync(join(root, 'public/shared'), join(app, 'shared'), { recursive: true }); cpSync(join(here, 'bridge.js'), join(app, 'bridge.js'));
  const part = id === 'gestao' ? 'admin' : 'site'; cpSync(join(root, 'public', part), join(app, part), { recursive: true });
  rmSync(join(app, 'shared/fonts-LICENSE.txt')); cpSync(join(root, 'public/shared/fonts-LICENSE.txt'), join(app, 'shared/fonts-LICENSE.txt'));
  const up = id === 'gestao' ? '../' : '';
  let h = readFileSync(join(root, 'public', id === 'gestao' ? 'admin/index.html' : 'index.html'), 'utf8');
  h = h.replace(/\s*<link rel="(manifest|icon|alternate icon|apple-touch-icon)"[^>]*>/g, '').replace(/\s*<link rel="stylesheet" href="\/brand\.css" \/>/, '').replace(/"\/(shared|site|admin)\//g, `"${up}$1/`).replace(/<script src="/, `<script src="${up}bridge.js"></script>\n  <script src="`);
  writeFileSync(join(d, a.src), h);
  patch(join(app, 'shared/tokens.css'), [['url(/shared/', 'url(']]);
  patch(join(app, 'shared/theme.js'), [["location.pathname.startsWith('/admin')", String(id === 'gestao')]]);
  patch(join(app, 'shared/ui.js'), [["export const registerSW = () => {", 'export const registerSW = () => { return; // sem instalação na simulação\n']]);
  if (id === 'gestao') patch(join(app, 'admin/session.js'), [['location.replace(location.pathname);', "location.hash = ''; location.reload();"]]); else patch(join(app, 'site/app.js'), [["location.replace('/');", "location.hash = ''; location.reload();"]]);
  const link = a.other[3] ? `<a class="btn" href="${a.other[3]}" target="_blank" rel="noopener">${a.other[2]}</a>` : '';
  writeFileSync(join(d, 'index.html'), `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<title>${a.title}</title>
<meta name="description" content="${a.about}">
<meta name="robots" content="noindex">
<link rel="icon" type="image/svg+xml" href="/teuritmo.svg">
<style>
@font-face{font-family:Sora;src:url(app/shared/sora.woff2) format('woff2');font-weight:100 800}
@font-face{font-family:Inter;src:url(app/shared/inter.woff2) format('woff2');font-weight:100 900}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;height:100dvh;overflow:hidden;background:#141012;color:#fff;font:16px/1.5 Inter,system-ui,sans-serif}
.bar{flex:none;display:flex;align-items:center;gap:8px;min-height:44px;padding:0 6px 0 16px;border-bottom:1px solid #352e33;font-size:14px;color:#cfc6ca}
.bar b{color:#fff;font-weight:600}.bar span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button,.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 14px;border:0;border-radius:8px;background:none;color:#fff;font:600 14px Inter,system-ui,sans-serif;text-decoration:none;cursor:pointer}
button:focus-visible,.btn:focus-visible{outline:2px solid #e33c58;outline-offset:-2px}
iframe{flex:1;width:100%;min-height:0;border:0}[hidden]{display:none}
#boot{flex:1;display:grid;place-content:center;justify-items:center;gap:20px;padding:24px;text-align:center}
#boot h1{margin:0;font:600 33px/1.12 Sora,Inter,sans-serif;letter-spacing:-.045em}#boot p{margin:0;color:#cfc6ca}
.spin{width:24px;height:24px;border-radius:50%;border:2px solid #e33c58;border-right-color:transparent;animation:s .8s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.spin{animation:none}}
dialog{width:min(440px,calc(100vw - 32px));max-height:85dvh;overflow:auto;padding:24px;border:1px solid #352e33;border-radius:21px;background:#211c20;color:#fff}dialog::backdrop{background:rgba(0,0,0,.6)}
dialog h2{margin:0 0 8px;font:600 20px/1.3 Sora,Inter,sans-serif;letter-spacing:-.02em}dialog p{margin:0 0 16px;color:#cfc6ca}
#text{padding:12px 14px;border-radius:13px;background:#2d272b;color:#fff;white-space:pre-wrap;overflow-wrap:anywhere}
.acts{display:flex;flex-wrap:wrap;gap:8px}.acts>*{flex:1 1 160px;background:#b91c3c}.acts .quiet{background:#352e33}
</style>
</head>
<body data-store="teuritmo-${id}">
<div class="bar"><span><b>${id === 'gestao' ? 'Gestão' : 'Cliente'}</b> · dados fictícios</span><button id="again">Recomeçar</button></div>
<main id="boot"><svg width="77" viewBox="0 0 77 63" aria-hidden="true"><path fill="#b91c3c" d="M0 63A39.5 43.5 0 0 1 39.5 19.5V39A19.7 24 0 0 0 19.8 63ZM39.5 38H58.8A19.3 19.5 0 0 1 39.5 57.5Z"/><path fill="#e33c58" d="M39.5 0A37.5 38 0 0 1 77 38H58.8A19.3 18.7 0 0 0 39.5 19.3Z"/></svg><h1>${id === 'gestao' ? 'Teu negócio.<br>Teu ritmo.' : 'Teu horário,<br>em poucos toques.'}</h1><p id="say" role="status">Iniciando</p><div class="spin"></div></main>
<iframe id="app" hidden data-src="${a.src}" title="${id === 'gestao' ? 'Aplicativo de gestão' : 'Aplicativo do cliente'}"></iframe>
<dialog id="wa"><h2>Aqui o WhatsApp abriria</h2><p>Para <span id="to"></span>. Os números são fictícios, então nada é enviado.</p><p id="text"></p><div class="acts"><button data-close>Voltar</button></div></dialog>
<dialog id="other"><h2>${a.other[0]}</h2><p>${a.other[1]}</p><div class="acts">${link}<button class="quiet" data-close>Voltar</button></div></dialog>
<script src="sql-wasm.js"></script>
<script type="module" src="host.js"></script>
</body>
</html>
`);
}
cpSync(join(root, 'public/icons/teuritmo.svg'), join(out, 'teuritmo.svg'));
writeFileSync(join(out, '_redirects'), '/ /cliente/ 302\n/admin/* /gestao/ 302\n');
writeFileSync(join(out, '_headers'), `/*
  X-Robots-Tag: noindex
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'
`);
writeFileSync(join(out, '404.html'), '<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Página não encontrada</title><body style="margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:8px;padding:24px;background:#141012;color:#fff;font:16px/1.5 system-ui;text-align:center"><h1 style="margin:0;font-size:26px">Página não encontrada</h1><p style="margin:0 0 16px;color:#cfc6ca">O endereço pode ter sido digitado errado.</p><a href="/cliente/" style="display:inline-flex;align-items:center;min-height:48px;padding:0 24px;border-radius:8px;background:#b91c3c;color:#fff;font-weight:600;text-decoration:none">Abrir a demonstração</a>');
console.log('pronto', (server.length / 1024).toFixed(0), 'KB de servidor');
