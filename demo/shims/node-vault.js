// Substitui server/vault.js na simulação: não há segredo real aqui (sem Google), então só codifica.
const PREFIX = 'enc1:';
export const isSealed = (s) => typeof s === 'string' && s.startsWith(PREFIX);
export const seal = (s) => (s === null || s === undefined || s === '' ? null : PREFIX + Buffer.from(String(s)).toString('base64url'));
export const open = (s) => (isSealed(s) ? Buffer.from(s.slice(PREFIX.length), 'base64url').toString('utf8') : null);
