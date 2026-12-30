// Arquivos em memória; a página guarda tudo junto com o banco, no próprio aparelho.
import { Buffer } from './buffer.js';
export const files = (globalThis.__SIM_FILES ||= new Map());
const gone = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }), changed = () => globalThis.__SIM_DIRTY?.(), k = (p) => String(p?.pathname || p);
export const existsSync = (p) => files.has(k(p));
export const readFileSync = (p, e) => { if (!files.has(k(p))) throw gone(p); const d = Buffer.from(files.get(k(p))); return e ? d.toString(typeof e === 'string' ? e : e.encoding) : d; };
export const writeFileSync = (p, d) => { files.set(k(p), typeof d === 'string' ? Buffer.from(d) : d); changed(); };
export const appendFileSync = (p, d) => writeFileSync(p, Buffer.concat([files.has(k(p)) ? Buffer.from(files.get(k(p))) : Buffer.alloc(0), Buffer.from(d)]));
export const rmSync = (p) => { files.delete(k(p)); changed(); }, unlinkSync = rmSync;
export const renameSync = (a, b) => { if (!files.has(k(a))) throw gone(a); files.set(k(b), files.get(k(a))); files.delete(k(a)); changed(); };
export const copyFileSync = (a, b) => { if (!files.has(k(a))) throw gone(a); files.set(k(b), files.get(k(a))); }, linkSync = copyFileSync;
export const statSync = (p) => { if (!files.has(k(p))) throw gone(p); return { size: files.get(k(p)).length, mtimeMs: Date.now(), ino: 1, isFile: () => true }; };
export const readdirSync = () => [], mkdirSync = () => {}, chmodSync = () => {}, openSync = () => 1, closeSync = () => {}, fsyncSync = () => {}, readSync = () => 0;
export const readFile = async (p, e) => readFileSync(p, e), stat = async (p) => statSync(p);
