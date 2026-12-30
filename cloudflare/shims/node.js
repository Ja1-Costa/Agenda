// node:fs, node:http, node:child_process e o process, só no que o servidor usa. Os poucos arquivos que ele grava (como o contador
// de sessões) ficam no próprio objeto durável.
import { env, storage } from './state.js';

const DB = '/dados/teuritmo.db', key = (p) => `arquivo:${p?.pathname || p}`;
const read = (p) => storage().kv.get(key(p)), gone = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
export const existsSync = (p) => (p === DB ? storage().sql.databaseSize > 8192 : read(p) !== undefined);
export function readFileSync(p) { const v = read(p); if (v === undefined) throw gone(p); return v; }
export function writeFileSync(p, v) { storage().kv.put(key(p), String(v)); }
export function rmSync(p) { storage().kv.delete(key(p)); }
export function renameSync(a, b) { writeFileSync(b, readFileSync(a)); rmSync(a); }
export function copyFileSync(a, b) { writeFileSync(b, readFileSync(a)); }
export const linkSync = copyFileSync;
export const mkdirSync = () => {}, fsyncSync = () => {}, closeSync = () => {}, openSync = () => 0;
export function statSync(p) { if (!existsSync(p)) throw gone(p); return { ino: 1, size: 1, mtimeMs: Date.now(), isFile: () => true }; }
/** As telas são servidas pelo Cloudflare, antes de chegar aqui. */
export const readFile = async (p) => { throw gone(p); };
export const stat = readFile;

export const execFile = (_file, _args, _options, done) => done(new Error('sem processos no Cloudflare'), '', '');

let handler = null;
export const listening = () => handler;
export const createServer = (fn) => ({ on() { return this; }, close() {}, listen(_port, ready) { handler = fn; ready?.(); return this; } });

export const process = {
  env, pid: 1, version: 'Cloudflare Workers', argv: ['node', 'worker'], execPath: '', exitCode: 0,
  on() { return this; }, once() { return this; }, exit() {}, cwd: () => '/',
};
