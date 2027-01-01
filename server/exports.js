// Backup dos dados em planilha: na hora ou programado. É do estabelecimento: serve para guardar fora daqui e para levar os dados
// se um dia ele deixar o sistema. Senhas, sessões e autorizações do Google nunca entram. Só o proprietário gera e baixa.
import { audit } from './audit.js';
import { REASONS } from './crm.js';
import { db, EST, getSettings, tx, uid } from './db.js';
import { broadcast } from './events.js';
import { HttpError } from './http-error.js';
import { log } from './log.js';
import { orderOf, orderText } from './orders.js';
import { requirePerm } from './permissions.js';
import { formatPhone } from './phone.js';
import { addDays, dayKey, startOfDay } from './time.js';
import { parse, v } from './validate.js';
import { workbook } from './xlsx.js';

const KEEP = 5, CHUNK = 1024 * 1024, WEEK = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const all = (sql, ...a) => db.prepare(sql).all(...a), yes = (x) => (x ? 'Sim' : 'Não');
const br = (key) => (key ? key.split('-').reverse().join('/') : '');
const hoursText = (week) => WEEK.map((name, d) => `${name}: ${week?.[d] ? `${week[d][0]} às ${week[d][1]}` : 'fechado'}`).join('\n');
const STATUS = { confirmed: 'Confirmado', completed: 'Realizado', no_show: 'Não compareceu', cancelled: 'Cancelado' };
const CONTACT = { pending: 'Não enviada', not_sent: 'Não enviada', whatsapp_opened: 'WhatsApp aberto', contacted: 'Mensagem enviada', awaiting: 'Aguardando resposta', interested: 'Interessado', booked: 'Agendou', no_interest: 'Não quis voltar', do_not_contact: 'Pediu para não receber' };
const FROM = { site: 'Aplicativo do cliente', telefone: 'Telefone', presencial: 'Presencial', painel: 'Gestão', importacao: 'Importação' };

export function buildSheets() {
  const s = getSettings(EST), q = (sql) => all(sql, EST);
  const clients = q(`SELECT c.*, (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = c.id AND b.status = 'completed') AS done,
    (SELECT MAX(start) FROM bookings b WHERE b.customer_id = c.id AND b.status = 'completed') AS last FROM clients c WHERE c.establishment_id = ? ORDER BY c.name COLLATE NOCASE, c.created_at`);
  const bookings = q('SELECT b.*, p.name AS pro FROM bookings b LEFT JOIN professionals p ON p.id = b.pro_id WHERE b.establishment_id = ? ORDER BY b.start, b.id');
  const pros = q('SELECT p.*, (SELECT email FROM staff s WHERE s.pro_id = p.id ORDER BY s.active DESC LIMIT 1) AS access FROM professionals p WHERE p.establishment_id = ? ORDER BY p.sort, p.name');
  const services = q("SELECT s.*, c.name AS category, (SELECT GROUP_CONCAT(p.name, ', ') FROM professional_services x JOIN professionals p ON p.id = x.pro_id WHERE x.service_id = s.id) AS pros FROM services s LEFT JOIN categories c ON c.id = s.category_id WHERE s.establishment_id = ? ORDER BY s.sort, s.name");
  const sheets = [
    { name: 'Clientes', columns: [['Código', '', 20], ['Nome', '', 28], ['WhatsApp', '', 18], ['E-mail', '', 28], ['Aceita mensagens', '', 17], ['Não contatar', '', 13], ['Preferências', '', 28], ['Anotações', '', 36], ['Atendimentos realizados', '', 23], ['Último atendimento', 'datetime'], ['Origem', '', 20], ['Cliente desde', 'datetime']],
      rows: clients.map((c) => [c.id, c.name, formatPhone(c.phone_e164) || c.phone_raw, c.email, { granted: 'Sim', denied: 'Não' }[c.consent] || 'Não informado', yes(c.do_not_contact), c.preferences, c.notes, c.done, c.last, FROM[c.source] || c.source, c.created_at]) },
    { name: 'Agendamentos', columns: [['Código', '', 20], ['Início', 'datetime'], ['Fim', 'datetime'], ['Código do cliente', '', 20], ['Cliente', '', 28], ['WhatsApp', '', 18], ['Serviço', '', 26], ['Profissional', '', 22], ['Valor', 'money', 13], ['Situação', '', 16], ['Comissão (%)', '', 13], ['Comissão', 'money', 13], ['Pedido', '', 28], ['Valor do pedido', 'money', 15], ['Observações', '', 32], ['Marcado por', '', 20], ['Marcado em', 'datetime'], ['Cancelado em', 'datetime']],
      rows: bookings.map((b) => [b.id, b.start, b.end, b.customer_id, b.client_name, b.client_phone, b.service_name, b.pro, b.price, STATUS[b.status] || b.status, b.commission_pct, b.commission_value, orderText(orderOf(b.id)), orderOf(b.id).reduce((t, i) => t + Math.round(i.price * 100) * i.qty, 0) / 100 || null, b.notes, FROM[b.channel] || b.channel, b.created_at, b.cancelled_at]) },
    { name: 'Serviços', columns: [['Nome', '', 28], ['Categoria', '', 22], ['Preço', 'money', 13], ['Duração (min)', '', 14], ['Retorno esperado (dias)', '', 22], ['Descrição', '', 40], ['Quem realiza', '', 36], ['Ativo', '', 9]], rows: services.map((x) => [x.name, x.category, x.price, x.duration, x.expected_days, x.description, x.pros, yes(x.active)]) },
    { name: 'Produtos e adicionais', columns: [['Nome', '', 28], ['Categoria', '', 22], ['Preço', 'money', 13], ['Descrição', '', 40], ['Pedido com o horário', '', 20], ['Ativo', '', 9]], rows: q('SELECT p.*, c.name AS category FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.establishment_id = ? ORDER BY p.sort, p.name').map((x) => [x.name, x.category, x.price, x.description, yes(x.with_booking), yes(x.active)]) },
    { name: 'Categorias', columns: [['Nome', '', 28], ['Tipo', '', 22], ['Ativa', '', 9]], rows: q('SELECT * FROM categories WHERE establishment_id = ? ORDER BY kind DESC, sort, name').map((x) => [x.name, x.kind === 'product' ? 'Produtos e adicionais' : 'Serviços', yes(x.active)]) },
    { name: 'Colaboradores', columns: [['Nome', '', 24], ['Função', '', 22], ['Acesso à Gestão', '', 28], ['Apresentação', '', 36], ['Expediente', '', 28], ['Pausas', '', 24], ['Ativo', '', 9]], rows: pros.map((p) => [p.name, p.title, p.access, p.bio, hoursText(JSON.parse(p.hours || '{}')), breaksText(p.breaks), yes(p.active)]) },
    { name: 'Comissões', columns: [['Profissional', '', 24], ['Serviço', '', 28], ['Percentual', '', 12]], rows: [['Padrão do estabelecimento', 'Todos', s.defaultCommission], ...q('SELECT p.name AS pro, r.service_id, s.name AS service, r.percent FROM commission_rules r JOIN professionals p ON p.id = r.pro_id LEFT JOIN services s ON s.id = r.service_id WHERE p.establishment_id = ? ORDER BY p.name, r.service_id').map((r) => [r.pro, r.service_id === '*' ? 'Todos' : r.service, r.percent])] },
    { name: 'Folgas e bloqueios', columns: [['Profissional', '', 24], ['Tipo', '', 12], ['De', '', 18], ['Até', '', 18], ['Motivo', '', 32]], rows: [
      ...q('SELECT t.*, p.name AS pro FROM time_off t JOIN professionals p ON p.id = t.pro_id WHERE t.establishment_id = ? ORDER BY t.date_from').map((t) => [t.pro, 'Folga', br(t.date_from), br(t.date_to), t.reason]),
      ...q('SELECT b.*, p.name AS pro FROM blocks b JOIN professionals p ON p.id = b.pro_id WHERE b.establishment_id = ? ORDER BY b.start').map((b) => [b.pro, 'Bloqueio', when(b.start), when(b.end), b.reason])] },
    { name: 'Lista de espera', columns: [['Cliente', '', 28], ['Serviço', '', 26], ['Profissional', '', 22], ['De', '', 13], ['Até', '', 13], ['Horário', '', 18], ['Situação', '', 14], ['Anotações', '', 32], ['Pedido em', 'datetime']], rows: q('SELECT w.*, c.name AS client, s.name AS service, p.name AS pro FROM waitlist w JOIN clients c ON c.id = w.client_id LEFT JOIN services s ON s.id = w.service_id LEFT JOIN professionals p ON p.id = w.pro_id WHERE w.establishment_id = ? ORDER BY w.created_at').map((w) => [w.client, w.service, w.pro || 'Qualquer', br(w.date_from), br(w.date_to), `${w.time_from} às ${w.time_to}`, { active: 'Esperando', booked: 'Agendou', cancelled: 'Saiu da lista' }[w.status] || w.status, w.notes, w.created_at]) },
    { name: 'Contatos feitos', columns: [['Cliente', '', 28], ['Motivo', '', 22], ['Situação', '', 22], ['Mensagem', '', 50], ['Anotação', '', 36], ['Data', 'datetime']], rows: q('SELECT i.*, c.name AS client FROM crm_interactions i JOIN clients c ON c.id = i.client_id WHERE i.establishment_id = ? ORDER BY i.created_at').map((i) => [i.client, REASONS[i.reason] || i.reason, CONTACT[i.status] || i.status, i.message, i.result_note, i.contacted_at || i.opened_at || i.created_at]) },
    { name: 'Mensagens', columns: [['Nome', '', 26], ['Motivo', '', 22], ['Texto', '', 70]], rows: q('SELECT * FROM message_templates WHERE establishment_id = ? ORDER BY sort').map((m) => [m.name, REASONS[m.reason] || m.reason, m.body]) },
    { name: 'Estabelecimento', columns: [['Campo', '', 30], ['Valor', '', 70]], rows: Object.entries({ Nome: s.name, Chamada: s.headline, Sobre: s.about, WhatsApp: s.whatsapp, Telefone: s.phone, 'E-mail': s.email, Endereço: s.address, Cidade: s.city, Mapa: s.mapUrl, Instagram: s.instagram, Facebook: s.facebook, TikTok: s.tiktok, Site: s.website, 'Cor da marca': s.brandColor, 'Horário de funcionamento': hoursText(s.hours), 'Antecedência para cancelar (horas)': s.cancelNoticeHours }).filter(([, x]) => x !== '' && x !== null && x !== undefined) },
  ];
  return [{ name: 'Resumo', columns: [['Conteúdo', '', 34], ['Registros', '', 26]], rows: [['Estabelecimento', s.name], ['Gerado em', when(Date.now())], ...sheets.map((x) => [x.name, x.rows.length]), ['Fotos e senhas', 'Não fazem parte da planilha']] }, ...sheets];
}
function when(ms) { const d = new Date(ms); return `${br(dayKey(d))} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
function breaksText(json) { return JSON.parse(json || '[]').map(([a, b]) => `${a} às ${b}`).join('\n'); }

/* ── Programação ── */
const readPlan = () => { const r = db.prepare("SELECT value FROM settings WHERE establishment_id = ? AND key = 'export'").get(EST); return { every: 'off', weekday: 1, monthday: 1, hour: 6, nextAt: null, failedAt: null, ...(r ? JSON.parse(r.value) : {}) }; };
const writePlan = (p) => db.prepare("INSERT INTO settings (establishment_id, key, value) VALUES (?, 'export', ?) ON CONFLICT(establishment_id, key) DO UPDATE SET value = excluded.value").run(EST, JSON.stringify(p));
/** Próxima data da programação depois de `from`, no fuso do estabelecimento. */
export function nextRun(p, from = Date.now()) {
  if (p.every === 'off') return null;
  for (let i = 0; i <= 62; i++) {
    const d = addDays(startOfDay(new Date(from)), i);
    if ((p.every === 'weekly' && d.getDay() !== p.weekday) || (p.every === 'monthly' && d.getDate() !== p.monthday)) continue;
    d.setHours(p.hour);
    if (d.getTime() > from) return d.getTime();
  }
  return null;
}
const saved = () => all('SELECT id, created_at, bytes, downloaded_at FROM exports WHERE establishment_id = ? ORDER BY created_at DESC, rowid DESC', EST).map((x) => ({ id: x.id, createdAt: x.created_at, bytes: x.bytes, downloadedAt: x.downloaded_at }));

function store(bytes) {
  const id = uid('e_');
  tx(() => {
    db.prepare('INSERT INTO exports (id, establishment_id, created_at, bytes) VALUES (?,?,?,?)').run(id, EST, Date.now(), bytes.length);
    for (let n = 0; n * CHUNK < bytes.length; n++) db.prepare('INSERT INTO export_parts (export_id, n, data) VALUES (?,?,?)').run(id, n, bytes.subarray(n * CHUNK, (n + 1) * CHUNK));
    for (const old of saved().slice(KEEP)) db.prepare('DELETE FROM exports WHERE id = ?').run(old.id); // as partes saem junto
  });
  return id;
}
/** Tarefa periódica. Atrasou (servidor parado)? Gera uma só, e segue a programação. Se falhar, guarda o aviso e tenta de novo em uma hora. */
export function runScheduled(now = Date.now()) {
  const p = readPlan();
  if (p.every === 'off' || !p.nextAt || p.nextAt > now) return false;
  try {
    store(workbook(buildSheets()));
    writePlan({ ...p, nextAt: nextRun(p, now), failedAt: null });
    audit(null, 'export.scheduled');
  } catch (err) {
    log.error('export.failed', { message: err.message });
    writePlan({ ...p, nextAt: now + 3600_000, failedAt: now });
  }
  broadcast({ type: 'exports' });
  return true;
}

/* ── Rotas ── */
export function exportStatus(ctx) {
  requirePerm(ctx, 'staff.manage');
  return { plan: readPlan(), files: saved(), keep: KEEP };
}
export function savePlan(ctx, body) {
  requirePerm(ctx, 'staff.manage');
  const f = parse(body, { every: v.oneOf(['off', 'daily', 'weekly', 'monthly']), weekday: v.int(0, 6), monthday: v.int(1, 28), hour: v.int(0, 23) }, { required: ['every'] });
  const before = readPlan(), p = { ...before, ...f, failedAt: null };
  // Ao ligar pela primeira vez, a primeira cópia sai em seguida: a pessoa vê funcionando, sem esperar o dia
  p.nextAt = p.every !== 'off' && before.every === 'off' && !saved().length ? Date.now() : nextRun(p);
  writePlan(p);
  audit(ctx, 'export.plan', null, f);
  return exportStatus(ctx);
}
const fileName = (at) => `backup-${getSettings(EST).name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'dados'}-${dayKey(new Date(at))}.xlsx`;
export function exportNow(ctx) {
  requirePerm(ctx, 'staff.manage');
  const bytes = workbook(buildSheets());
  audit(ctx, 'export.downloaded');
  return { name: fileName(Date.now()), bytes };
}
export function exportFile(ctx, id) {
  requirePerm(ctx, 'staff.manage');
  const e = db.prepare('SELECT * FROM exports WHERE id = ? AND establishment_id = ?').get(id, EST);
  if (!e) throw new HttpError(404, 'Esta cópia não existe mais. Gere uma nova.');
  const bytes = Buffer.concat(all('SELECT data FROM export_parts WHERE export_id = ? ORDER BY n', id).map((x) => x.data));
  db.prepare('UPDATE exports SET downloaded_at = ? WHERE id = ?').run(Date.now(), id);
  audit(ctx, 'export.downloaded', id);
  return { name: fileName(e.created_at), bytes };
}
/** Para o Início: cópia programada que ninguém baixou ainda, ou que falhou. Só para quem pode baixar. */
export function exportNotice(ctx) {
  if (!ctx.perms.has('staff.manage')) return null;
  const p = readPlan(), [last] = saved();
  if (p.every !== 'off' && p.failedAt) return { failed: true };
  return last && !last.downloadedAt ? { id: last.id, createdAt: last.createdAt } : null;
}
