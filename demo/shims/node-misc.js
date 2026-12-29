// node:fs, node:fs/promises, node:path, node:url — o servidor não lê arquivos na simulação.
export const existsSync = () => false;
export const readFileSync = () => '';
export const mkdirSync = () => {};
export const writeFileSync = () => {};
export const readFile = async () => { throw new Error('ENOENT'); };
export const stat = async () => { throw new Error('ENOENT'); };
export const join = (...p) => p.join('/').replace(/\/+/g, '/');
export const normalize = (p) => p;
export const dirname = (p) => p.replace(/\/[^/]*$/, '') || '/';
export const extname = (p) => (p.match(/\.[^./]+$/) || [''])[0];
export const fileURLToPath = (u) => String(u.pathname || u);
