// Um backup só vale se der para trabalhar com ele. Confere o arquivo, a estrutura e o SENTIDO dos dados.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { applyMigrations, SCHEMA_VERSION } from './migrate.js';

export class Problem extends Error {}
export const TABLES = { clients: 'clientes', bookings: 'agendamentos', services: 'serviços', products: 'produtos', professionals: 'colaboradores', crm_interactions: 'contatos do CRM', media: 'imagens' };
const UNIT = 900_000;

/** A estrutura esperada em cada versão sai das próprias migrações, em um banco vazio na memória. */
const references = new Map();
function reference(version) {
  if (!references.has(version)) { const db = new DatabaseSync(':memory:'); try { applyMigrations(db, { upTo: version }); references.set(version, shape(db)); } finally { db.close(); } }
  return references.get(version);
}
function shape(db) {
  const tables = new Map();
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    tables.set(name, {
      columns: new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map((c) => c.name)),
      unique: new Set(db.prepare('SELECT name FROM pragma_index_list(?) WHERE "unique" = 1').all(name).map((i) => db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(i.name).map((c) => c.name).join(','))),
    });
  }
  return tables;
}

/* Cada regra: [o que a pessoa entende, consulta que lista as violações]. Só entra o que impediria o uso ou quebraria uma garantia. */
const int = (t, ...cols) => cols.map((c) => `SELECT '${t}' FROM ${t} WHERE typeof(${c}) <> 'integer'`).join(' UNION ALL ');
const blank = (t, c) => `SELECT 1 FROM ${t} WHERE ${c} IS NULL OR trim(${c}) = ''`;
const inside = (t) => `u.pro_id = ${t}.pro_id AND u.unit * ${UNIT} < ${t}.end AND (u.unit + 1) * ${UNIT} > ${t}.start`;
const missing = (t, kind) => `(SELECT COUNT(*) FROM slot_units u WHERE u.ref = ${t}.id AND u.kind = '${kind}' AND ${inside(t)}) <> (${t}.end + ${UNIT - 1}) / ${UNIT} - ${t}.start / ${UNIT}`;
const RULES = [
  ['datas ausentes ou inválidas', [int('bookings', 'start', 'end', 'created_at'), int('blocks', 'start', 'end'), int('clients', 'created_at')].join(' UNION ALL ')],
  ['atendimentos que terminam antes de começar', 'SELECT 1 FROM bookings WHERE end <= start UNION ALL SELECT 1 FROM blocks WHERE end <= start'],
  ['valores financeiros inválidos', "SELECT 1 FROM bookings WHERE typeof(price) NOT IN ('integer','real') OR price < 0 OR commission_value < 0 OR commission_pct < 0 OR commission_pct > 100 OR typeof(commission_value) NOT IN ('integer','real','null') OR typeof(commission_pct) NOT IN ('integer','real','null') UNION ALL SELECT 1 FROM services WHERE price < 0"],
  ['nomes obrigatórios em branco', [blank('clients', 'name'), blank('services', 'name'), blank('professionals', 'name'), blank('bookings', 'client_name'), blank('bookings', 'service_name'), blank('establishments', 'name')].join(' UNION ALL ')],
  ['atendimentos ligados a cadastros que não existem', `SELECT 1 FROM bookings b WHERE NOT EXISTS (SELECT 1 FROM professionals p WHERE p.id = b.pro_id AND p.establishment_id = b.establishment_id)
    OR NOT EXISTS (SELECT 1 FROM services s WHERE s.id = b.service_id AND s.establishment_id = b.establishment_id) OR (b.customer_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = b.customer_id AND c.establishment_id = b.establishment_id))`],
  ['registros de um estabelecimento que não está no arquivo', ['bookings', 'clients', 'professionals', 'services', 'staff', 'settings', 'crm_interactions', 'blocks', 'media'].map((t) => `SELECT 1 FROM ${t} x WHERE NOT EXISTS (SELECT 1 FROM establishments e WHERE e.id = x.establishment_id)`).join(' UNION ALL ')],
  ['contatos do CRM sem cliente', 'SELECT 1 FROM crm_interactions i WHERE NOT EXISTS (SELECT 1 FROM clients c WHERE c.id = i.client_id)'],
  ['atendimentos sobrepostos do mesmo profissional', "SELECT 1 FROM (SELECT start, MAX(end) OVER (PARTITION BY pro_id ORDER BY start, end ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS before FROM bookings WHERE status = 'confirmed') WHERE before > start"],
  ['atendimentos confirmados sem o horário reservado', `SELECT 1 FROM bookings b WHERE b.status = 'confirmed' AND ${missing('b', 'booking')}`],
  ['bloqueios sem o horário reservado', `SELECT 1 FROM blocks b WHERE ${missing('b', 'block')}`],
  ['horários reservados sem motivo', `SELECT 1 FROM slot_units u WHERE (u.kind = 'booking' AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = u.ref AND b.status <> 'cancelled' AND ${inside('b')}))
    OR (u.kind = 'block' AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.id = u.ref AND ${inside('b')})) OR (u.kind = 'hold' AND NOT EXISTS (SELECT 1 FROM holds h WHERE h.id = u.ref))`],
  ['lista de espera de um serviço que não existe', 'SELECT 1 FROM waitlist w WHERE NOT EXISTS (SELECT 1 FROM services s WHERE s.id = w.service_id)'],
  ['cadastros com informações ilegíveis', "SELECT 1 FROM settings WHERE NOT json_valid(value) UNION ALL SELECT 1 FROM settings WHERE key = 'app' AND json_valid(value) AND json_type(value) <> 'object' UNION ALL SELECT 1 FROM professionals WHERE NOT json_valid(hours) OR NOT json_valid(breaks) OR CASE WHEN json_valid(hours) THEN json_type(hours) <> 'object' END OR CASE WHEN json_valid(breaks) THEN json_type(breaks) <> 'array' END UNION ALL SELECT 1 FROM waitlist WHERE NOT json_valid(weekdays) UNION ALL SELECT 1 FROM staff WHERE NOT json_valid(perms_add) OR NOT json_valid(perms_remove)"],
  ['segredos sem proteção', "SELECT 1 FROM users WHERE refresh_token NOT LIKE 'enc_:%' OR access_token NOT LIKE 'enc_:%' OR totp_secret NOT LIKE 'enc_:%'"],
];

/**
 * Abre só para leitura. Lança `Problem` com o primeiro motivo; devolve quem é o dono e as contagens.
 * `full: false` só identifica: serve para o banco que está saindo, que pode estar com problemas.
 */
export function inspect(file, { full = true } = {}) {
  if (!existsSync(file)) throw new Problem(`Arquivo não encontrado: ${file}`);
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const all = (sql) => db.prepare(sql).all();
    const bad = !full ? [] : all('PRAGMA integrity_check').map((r) => r.integrity_check).filter((x) => x !== 'ok');
    if (bad.length) throw new Problem(`Banco danificado: ${bad.slice(0, 3).join('; ')}`);

    const versions = all('SELECT version FROM schema_migrations ORDER BY version').map((r) => r.version), version = versions.at(-1);
    if (!version || full && versions.some((v, i) => v !== i + 1)) throw new Problem('Histórico de versões do banco incompleto');
    if (version > SCHEMA_VERSION) throw new Problem(`Este arquivo é de uma versão mais nova do sistema (${version}; este programa conhece até a ${SCHEMA_VERSION}). Atualize o programa.`);
    const now = shape(db);
    if (full) for (const [name, t] of reference(version)) {
      const has = now.get(name);
      if (!has) throw new Problem(`Estrutura incompleta: falta a tabela ${name}`);
      for (const c of t.columns) if (!has.columns.has(c)) throw new Problem(`Estrutura incompleta: falta o campo ${name}.${c}`);
      for (const u of t.unique) if (!has.unique.has(u)) throw new Problem(`Estrutura incompleta: falta a proteção contra repetição em ${name} (${u})`);
    }
    const fk = full ? all('PRAGMA foreign_key_check') : [];
    if (fk.length) throw new Problem(`${fk.length} referências a registros que não existem (${[...new Set(fk.map((f) => f.table))].slice(0, 3).join(', ')})`);

    const owners = all("SELECT id, slug, name, created_at FROM establishments WHERE status = 'active' ORDER BY created_at, rowid");
    if (!owners.length) throw new Problem('O arquivo não diz a qual empresa pertence');
    // As regras valem para a estrutura atual; a de versões antigas é conferida depois do ensaio de atualização
    if (full && version === SCHEMA_VERSION) {
      for (const [what, sql] of RULES) { const n = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get().n; if (n) throw new Problem(`Dados inconsistentes: ${what} (${n})`); }
      for (const o of owners) if (!db.prepare("SELECT 1 FROM settings WHERE establishment_id = ? AND key = 'app' AND json_extract(value, '$.name') <> ''").get(o.id)) throw new Problem('Faltam as configurações da empresa');
      if (!db.prepare("SELECT 1 FROM staff WHERE role = 'owner' AND active = 1").get()) throw new Problem('Não há proprietário ativo: ninguém poderia autorizar a restauração nem entrar para administrar');
      if (!db.prepare("SELECT 1 FROM instance WHERE key = 'id' AND value <> ''").get()) throw new Problem('O arquivo não diz a qual empresa pertence');
    }
    const kv = (k) => (now.has('instance') ? db.prepare('SELECT value FROM instance WHERE key = ?').get(k)?.value : null) || null;
    const app = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'app' AND establishment_id = ?").get(owners[0].id)?.value || '{}');
    return {
      version, name: app.name || owners[0].name, kind: kv('kind'), instance: kv('id'), backupAt: Number(kv('backup_at')) || null, origin: owners.map((o) => `${o.id}|${o.created_at}`).join(),
      kids: version >= 3 ? [...new Set(['refresh_token', 'access_token', 'totp_secret'].flatMap((c) => all(`SELECT substr(${c}, 6, 8) AS k FROM users WHERE ${c} LIKE 'enc2:%'`).map((r) => r.k)))] : [],
      ...Object.fromEntries(Object.keys(TABLES).map((t) => [t, now.has(t) ? db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n : 0])),
    };
  } catch (err) {
    throw err instanceof Problem ? err : new Problem(`${file} não é um banco válido da Agenda (${err.message})`);
  } finally { try { db?.close(); } catch { /* não chegou a abrir */ } }
}
