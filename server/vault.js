// Cofre: cifra os segredos guardados no banco — tokens do Google e chaves da verificação em duas etapas.
// Formato: enc2:<kid>:<dados>. O enc1 (sem identificação de chave) ainda é lido e é convertido ao iniciar.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';
import { decrypt, encrypt, makeKey } from './keys.js';
import { log } from './log.js';

const PURPOSE = 'agenda-vault';
export const SEALED_COLUMNS = ['refresh_token', 'access_token', 'totp_secret']; // tabela users
let cached = null;

/** A primeira é a atual (cifra tudo o que é novo); as demais só abrem o que foi cifrado antes da troca. */
function keys() {
  if (cached) return cached;
  let secret = config.tokenKey;
  if (!secret) {
    // Desenvolvimento: chave gerada uma vez e guardada fora do banco, legível só pelo dono do processo
    const file = `${config.dbFile}.key`;
    if (existsSync(file)) secret = readFileSync(file, 'utf8').trim();
    else {
      secret = randomBytes(32).toString('hex');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${secret}\n`, { mode: 0o600 });
    }
  }
  cached = [secret, ...config.oldTokenKeys].map((s) => makeKey(s, PURPOSE));
  return cached;
}

export const isSealed = (s) => typeof s === 'string' && /^enc[12]:/.test(s);

export function seal(plain) {
  if (plain === null || plain === undefined || plain === '') return null;
  const [k] = keys(), tag = `enc2:${k.kid}:`;
  return tag + encrypt(k, Buffer.from(String(plain)), tag).toString('base64url');
}

/** Devolve null se o segredo não puder ser aberto (chave perdida ou dado adulterado). */
export function open(sealed) {
  if (!isSealed(sealed)) return null;
  const [, version, rest] = /^enc([12]):(.*)$/s.exec(sealed), kid = version === '2' ? rest.slice(0, 8) : null;
  const tag = kid ? `enc2:${kid}:` : '', raw = Buffer.from(kid ? rest.slice(9) : rest, 'base64url');
  for (const k of keys()) {
    if (kid && k.kid !== kid) continue;
    try { return decrypt(k, raw, tag).toString('utf8'); } catch { /* outra chave, ou adulterado */ }
  }
  return null;
}

/** Ao iniciar: passa para a chave atual o que estava em formato ou chave antigos, e recusa seguir em silêncio com a chave errada. */
export function checkVault(db, tx) {
  const current = `enc2:${keys()[0].kid}:`;
  let moved = 0, lost = 0;
  tx(() => {
    for (const col of SEALED_COLUMNS) for (const { id, value } of db.prepare(`SELECT id, ${col} AS value FROM users WHERE ${col} IS NOT NULL`).all()) {
      const plain = open(value);
      if (plain === null) lost++;
      else if (!value.startsWith(current)) { db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(seal(plain), id); moved++; }
    }
  });
  if (moved) log.info('vault.rotated', { values: moved, kid: keys()[0].kid });
  if (!lost) return;
  log[config.production ? 'error' : 'warn']('vault.unreadable', { values: lost });
  if (config.production && !config.acceptLostKey) {
    throw new Error(`${lost} segredo(s) do banco não abrem com a TOKEN_ENCRYPTION_KEY atual. Confira se a chave é a deste banco ou, depois de uma troca, inclua a anterior em TOKEN_ENCRYPTION_KEYS_OLD. Se ela foi mesmo perdida, inicie uma vez com ACCEPT_LOST_KEY=true: cada pessoa terá de reconectar o Google Agenda e refazer a verificação em duas etapas.`);
  }
  if (!config.acceptLostKey) return;
  // Aceite explícito: apaga o que não abre, para a próxima subida ser normal e uma chave errada voltar a ser recusada
  tx(() => {
    for (const u of db.prepare('SELECT * FROM users').all()) {
      const bad = SEALED_COLUMNS.filter((c) => u[c] && open(u[c]) === null);
      for (const c of bad) db.prepare(`UPDATE users SET ${c} = NULL WHERE id = ?`).run(u.id);
      if (bad.includes('refresh_token')) db.prepare("UPDATE users SET calendar_status = 'error', calendar_error = 'Reconecte o Google Agenda.' WHERE id = ?").run(u.id);
      if (bad.includes('totp_secret')) db.prepare('UPDATE users SET totp_enabled = 0, totp_last_step = NULL WHERE id = ?').run(u.id); // sem isto a pessoa nunca mais entraria
    }
  });
  log.warn('vault.lost_accepted', { values: lost });
}
