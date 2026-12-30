// Componentes do design system usados pelos três ambientes.
import { api, esc, initials } from './core.js';
import { icon } from './icons.js';

export const $ = (s, el = document) => el?.querySelector(s) || null;
export const $$ = (s, el = document) => [...(el?.querySelectorAll(s) || [])];

/* ── Avisos ── */
export function toast(message, type = 'ok') {
  let box = $('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('popover', 'manual'); document.body.append(box); }
  // Reabre para ficar acima de uma janela (<dialog>) aberta depois dele
  try { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } catch { /* navegador sem popover */ }
  const el = document.createElement('div');
  el.className = `toast ${type === 'bad' ? 'bad' : ''}`;
  el.setAttribute('role', type === 'bad' ? 'alert' : 'status');
  el.innerHTML = `${icon(type === 'bad' ? 'info' : 'check')}<span>${esc(message)}</span>`;
  $$('.toast', box).forEach((t) => t.remove()); // um aviso por vez
  box.append(el);
  setTimeout(() => { el.remove(); if (!box.children.length) try { box.hidePopover(); } catch { /* idem */ } }, type === 'bad' ? 6000 : 3000);
}
export const fail = (err) => toast(err.message, 'bad');

/** Bloqueia o botão enquanto a ação roda: evita toque duplo e mostra andamento. */
export async function busy(btn, fn) {
  if (!btn || btn.dataset.busy) return undefined;
  const html = btn.innerHTML;
  btn.dataset.busy = '1'; btn.disabled = true; btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.innerHTML = '<span class="spin" aria-hidden="true"></span><span class="sr">Aguarde</span>';
  try { return await fn(); } finally { delete btn.dataset.busy; btn.disabled = false; btn.style.minWidth = ''; btn.innerHTML = html; }
}

/* ── Janela ── */
let current = null;
/** foot: HTML dos botões. form: envolve tudo num <form>. onClose só roda quando a pessoa fecha. */
export function sheet({ title, sub = '', body = '', foot = '', form = false, size = '', onClose }) {
  closeSheet(true);
  const el = document.createElement('dialog');
  el.className = `sheet ${size}`;
  el.setAttribute('aria-label', title);
  const inner = `<header class="sheet-head"><div class="grow"><h2>${esc(title)}</h2>${sub ? `<p class="small muted">${sub}</p>` : ''}</div>
      <button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('x')}</button></header>
    <div class="sheet-body">${body}</div>${foot ? `<footer class="sheet-foot">${foot}</footer>` : ''}`;
  el.innerHTML = form ? `<form novalidate>${inner}</form>` : inner;
  document.body.append(el);
  const me = { el, form: $('form', el), onClose, body: $('.sheet-body', el), close: (silent) => { if (current === me) closeSheet(silent); } };
  current = me;
  el.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
  let downOutside = false; // só fecha se o toque começou E terminou fora
  el.addEventListener('pointerdown', (e) => { downOutside = e.target === el; });
  el.addEventListener('click', (e) => { if ((e.target === el && downOutside && !form) || e.target.closest('[data-close]')) closeSheet(); });
  el.showModal();
  document.documentElement.style.overflow = 'hidden';
  if (!$('[autofocus]', el)) $('.sheet-head h2', el).parentElement.focus?.();
  return me;
}
export function closeSheet(silent = false) {
  if (!current) return;
  const { el, onClose } = current;
  current = null;
  el.close(); el.remove();
  document.documentElement.style.overflow = '';
  if (!silent) onClose?.();
}
export const sheetOpen = () => Boolean(current);

export function ask({ title, text = '', yes = 'Confirmar', no = 'Voltar', danger = false }) {
  return new Promise((resolve) => {
    const s = sheet({ title, body: text ? `<p class="soft">${esc(text)}</p>` : '', foot: `<button class="btn" data-close>${esc(no)}</button><button class="btn ${danger ? 'danger solid' : 'primary'}" data-yes>${esc(yes)}</button>`, onClose: () => resolve(false) });
    $('[data-yes]', s.el).onclick = () => { s.close(true); resolve(true); };
  });
}

/* ── Peças ── */
export const avatar = (p, cls = '') => (p?.photo || p?.picture
  ? `<img class="avatar ${cls}" src="${p.photo ? `/media/${esc(p.photo)}` : esc(p.picture)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
  : `<span class="avatar ${cls}" aria-hidden="true">${esc(initials(p?.name))}</span>`);
export const empty = (ico, text, action = '') => `<div class="empty">${icon(ico)}<p>${text}</p>${action}</div>`;
export const loading = (n = 3) => `<div class="stack tight" aria-busy="true">${'<span class="skeleton"></span>'.repeat(n)}<span class="sr" role="status">Carregando</span></div>`;
export const failed = (err) => `<div class="card">${empty('info', esc(err.message), '<button class="btn" data-retry>Tentar de novo</button>')}</div>`;
export const seg = (name, options, value, cls = '') => `<div class="seg ${cls}" role="group" data-seg="${name}">${options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${String(v) === String(value)}">${l}</button>`).join('')}</div>`;
export function onSeg(root, name, fn) {
  const box = $(`[data-seg="${name}"]`, root);
  box?.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $$('button', box).forEach((x) => x.setAttribute('aria-pressed', x === b)); fn(b.dataset.v); });
}

/* ── Formulários ── */
let ids = 0;
/** Campo com rótulo, dica e lugar para o erro. type: text, number, tel, email, date, time, textarea, select, url, color, money. */
export function field(name, label, { type = 'text', value = '', hint = '', options, attrs = '', optional = false, prefix = '', suffix = '' } = {}) {
  const id = `f${++ids}`;
  const base = `class="input" id="${id}" name="${name}" ${attrs}`;
  const val = esc(value ?? '');
  let input;
  if (type === 'textarea') input = `<textarea ${base}>${val}</textarea>`;
  else if (type === 'select') input = `<select ${base}>${options.map(([v, l]) => `<option value="${esc(v ?? '')}" ${String(v ?? '') === String(value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  else if (type === 'money') { input = `<input ${base} inputmode="decimal" autocomplete="off" value="${value === '' || value === null ? '' : String(value.toFixed(2)).replace('.', ',')}" />`; prefix = 'R$'; } else input = `<input type="${type}" ${base} value="${val}" />`;
  if (prefix || suffix) input = `<div class="with-prefix">${prefix ? `<span>${prefix}</span>` : ''}${input}${suffix ? `<span>${suffix}</span>` : ''}</div>`;
  return `<div class="field" data-field="${name}"><label for="${id}">${label}${optional ? ' <span class="muted">(opcional)</span>' : ''}</label>${input}${hint ? `<p class="hint">${hint}</p>` : ''}</div>`;
}
export const toggle = (name, label, on, hint = '') => `<label class="switch" data-field="${name}"><span class="grow"><span class="strong">${label}</span>${hint ? `<br /><span class="small muted">${hint}</span>` : ''}</span><input type="checkbox" role="switch" name="${name}" ${on ? 'checked' : ''} /></label>`;
export const checkbox = (name, label, on, { value = '1', hint = '' } = {}) => `<label class="check"><input type="checkbox" name="${name}" value="${esc(value)}" ${on ? 'checked' : ''} /><span class="grow"><span>${label}</span>${hint ? `<span class="small muted">${hint}</span>` : ''}</span></label>`;

/** "1.234,50" → 1234.5 · vazio ou texto → null (o servidor recusa null). */
export const parseMoney = (s) => { const t = String(s).trim().replace(/^R\$\s*/, ''); return /^\d{1,3}(\.\d{3})+(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(t) ? Number(/,/.test(t) || /\.\d{3}/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t) : null; };
export const parseNumber = (s) => (String(s).trim() === '' ? null : Number(String(s).replace(',', '.')));

export function showErrors(root, fields) {
  $$('.field .error', root).forEach((e) => e.remove());
  $$('[aria-invalid]', root).forEach((e) => e.removeAttribute('aria-invalid'));
  let firstBad = null;
  for (const [name, message] of Object.entries(fields || {})) {
    const box = $(`[data-field="${name}"]`, root);
    if (!box) continue;
    const input = $('.input', box), id = `e${++ids}`;
    box.insertAdjacentHTML('beforeend', `<p class="error" id="${id}">${icon('info')}<span>${esc(message)}</span></p>`);
    if (input) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id); }
    firstBad ||= input || box;
  }
  firstBad?.scrollIntoView({ block: 'center' });
  firstBad?.focus?.({ preventScroll: true });
  return Boolean(firstBad);
}
/** Envia o formulário: mostra erros junto dos campos e o resto em aviso. */
export function onSubmit(root, fn) {
  const form = root.matches?.('form') ? root : $('form', root);
  // Mexeu no campo, o erro dele some
  const clear = (e) => { const f = e.target.closest?.('[data-field]'); $('.error', f)?.remove(); $('[aria-invalid]', f)?.removeAttribute('aria-invalid'); };
  form.addEventListener('input', clear); form.addEventListener('change', clear);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(e.submitter || $('[type=submit]', form), async () => {
      showErrors(form, {});
      try { await fn(form.elements, form); } catch (err) {
        if (!err.status && !(err.fields) && err.name !== 'ApiError') console.error(err);
        if (!showErrors(form, err.fields)) fail(err);
      }
    });
  });
}
export const invalid = (fields) => Object.assign(new Error(Object.values(fields)[0]), { fields });

/* ── Imagens: reduz no aparelho antes de enviar ── */
export function photoField(name, label, person, { shape = '', hint = 'JPG, PNG ou WebP, até 2 MB.' } = {}) {
  return `<div class="field" data-field="${name}" data-photo="${name}"><span class="label">${label}</span><div class="photo-field"><span data-preview>${avatar(person, shape)}</span>
    <div class="stack tight"><div class="cluster"><label class="btn">${icon('camera')} Escolher imagem<input class="sr" type="file" accept="image/jpeg,image/png,image/webp" /></label>
    <button type="button" class="btn quiet" data-clear ${person?.photo ? '' : 'hidden'}>Remover</button></div><p class="hint">${hint}</p></div></div><input type="hidden" name="${name}" value="${esc(person?.photo || '')}" /></div>`;
}
export function bindPhotos(root, name, { max = 800, onChange } = {}) {
  const box = $(`[data-photo="${name}"]`, root), hidden = $(`input[name="${name}"]`, box), preview = $('[data-preview]', box), blank = preview.innerHTML;
  const set = (id) => { hidden.value = id || ''; $('[data-clear]', box).hidden = !id; const cls = $('.avatar', preview)?.className || 'avatar'; preview.innerHTML = id ? `<img class="${cls}" src="/media/${esc(id)}" alt="" />` : blank.includes('<img') ? `<span class="${cls}">${icon('camera')}</span>` : blank; onChange?.(id || null); };
  $('[data-clear]', box).onclick = () => set(null);
  $('input[type=file]', box).onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const btn = $('label.btn', box);
    btn.style.opacity = .5;
    showErrors(root, {});
    try { set((await api('/api/staff/media', { method: 'POST', raw: await shrink(f, max) })).id); toast('Imagem enviada. Salve para aplicar.'); } catch (err) { showErrors(root, { [name]: err.message }); }
    btn.style.opacity = '';
  };
}
async function shrink(file, max) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Formato não aceito. Envie uma imagem JPG, PNG ou WebP.');
  if (file.size > 20 * 1048576) throw new Error('Arquivo grande demais. Escolha uma imagem de até 20 MB.');
  const bmp = await createImageBitmap(file).catch(() => { throw new Error('Não foi possível ler esta imagem.'); });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'; // PNG mantém a transparência do logotipo
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Não foi possível preparar esta imagem.'))), type, 0.86));
}

/** Escolha de aparência. Quem aplica e guarda é /shared/theme.js. */
/** Troca rápida entre claro e escuro, sempre à mão. "Automático" fica no cartão Aparência. */
export const themeToggle = (cls = '') => `<button type="button" class="icon-btn ${cls}" data-toggle-theme aria-label="Trocar entre tema claro e escuro" title="Trocar entre claro e escuro">${icon('sun', 'to-light')}${icon('moon', 'to-dark')}</button>`;
/** Medidor do ciclo de retorno. Os números estão sempre escritos ao lado: aqui é só a leitura rápida. */
export function cycle(days, interval, off = false) {
  if (days === null || days === undefined || !interval) return '';
  const d = Math.min(days, interval * 2.5), scale = Math.max(d, interval), w = (n) => `width:${((n / scale) * 100).toFixed(1)}%`;
  return `<span class="cycle ${off ? 'off' : ''}" aria-hidden="true"><i class="in" style="${w(Math.min(d, interval))}"></i>${d > interval ? `<i class="over" style="${w(d - interval)}"></i>` : d < interval ? '<i class="left"></i>' : ''}</span>`;
}
export const appearance = () => { const cur = window.agendaTheme?.get() || 'auto'; return `<div class="card pad stack tight"><h2>Aparência</h2><div class="seg fill" role="group" aria-label="Aparência">${[['light', 'Claro', 'sun'], ['dark', 'Escuro', 'moon'], ['auto', 'Automático', 'device']].map(([v, l, i]) => `<button type="button" data-set-theme="${v}" aria-pressed="${v === cur}">${icon(i)}${l}</button>`).join('')}</div><p class="small muted">Vale só para você, neste aparelho.</p></div>`; };

/** Pergunta dentro do formulário aberto. Escolher uma opção chama pick(valor) e envia de novo; mexer em qualquer coisa desfaz. */
export function decide(form, text, options, pick) {
  $('[data-decide]', form)?.remove();
  const el = document.createElement('div');
  el.className = 'notice warn'; el.dataset.decide = ''; el.setAttribute('role', 'alert');
  el.innerHTML = `${icon('info')}<div class="stack tight grow"><p>${esc(text)}</p><div class="cluster">${options.map(([l], i) => `<button type="button" class="btn" data-i="${i}">${esc(l)}</button>`).join('')}</div></div>`;
  const drop = () => { el.remove(); form.removeEventListener('input', drop); form.removeEventListener('click', other); };
  const other = (e) => { if (!el.contains(e.target) && e.target.closest('button')) drop(); };
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) { drop(); pick(options[b.dataset.i][1]); form.requestSubmit(); } });
  ($('.sheet-body', form) || form).append(el);
  setTimeout(() => { form.addEventListener('input', drop); form.addEventListener('click', other); });
  el.scrollIntoView({ block: 'nearest' }); $('button', el).focus();
}

/* ── Rotas por hash: #/rota/param ── */
const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
export const route = () => { const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/'); return { name, param: rest[0] ? decode(rest[0]) : null, rest }; };
export const go = (path) => { const h = `#/${path}`; if (location.hash === h) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = h; };

/** Fotos trocadas de conta, volta pelo histórico: nunca mostrar a página guardada de outra sessão. */
export const guardBfcache = () => window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

export function swipe(el, { left, right }) {
  let x = null, y = 0;
  el.addEventListener('touchstart', (e) => { x = e.touches.length === 1 && !e.target.closest('.days, .chips, input, select, textarea') ? e.touches[0].clientX : null; y = e.touches[0].clientY; }, { passive: true });
  el.addEventListener('touchend', (e) => { if (x === null) return; const dx = e.changedTouches[0].clientX - x, dy = Math.abs(e.changedTouches[0].clientY - y); x = null; if (Math.abs(dx) > 70 && dy < Math.abs(dx) * 0.5) (dx < 0 ? left : right)(); }, { passive: true });
}

/** ?google=código no retorno do login → mensagem clara. */
export const GOOGLE_MESSAGES = {
  ok: null,
  agenda_ok: ['Google Agenda conectado.', 'ok'],
  cancelado: ['Login cancelado. Nada foi alterado.', 'bad'],
  expirado: ['O login demorou demais ou foi aberto em outra janela. Tente de novo.', 'bad'],
  recusado: ['O Google não autorizou o login. Tente de novo.', 'bad'],
  sem_acesso: ['Esta conta Google não tem acesso à área da equipe. Peça ao administrador para cadastrar o seu e-mail.', 'bad'],
  config: ['O login com Google está mal configurado neste endereço. Avise o responsável pelo sistema.', 'bad'],
  sem_resposta: ['O Google não respondeu. Verifique a conexão e tente de novo.', 'bad'],
  email_nao_verificado: ['O e-mail desta conta Google não é verificado. Use outra conta.', 'bad'],
  conflito: ['Este e-mail está ligado a outra conta Google. Fale com o estabelecimento.', 'bad'],
  agenda_negada: ['Você continua conectado, mas a agenda não foi autorizada. Dá para conectar depois, quando quiser.', 'bad'],
  outra_conta: ['Escolha a mesma conta Google com que você entrou para conectar a agenda.', 'bad'],
  agenda_erro: ['Não foi possível conectar a agenda. Tente de novo.', 'bad'],
  falhou: ['Não foi possível entrar com o Google. Tente de novo.', 'bad'],
};
export function takeGoogleResult() {
  const q = new URLSearchParams(location.search), code = q.get('google');
  if (!code) return null;
  q.delete('google');
  history.replaceState(null, '', `${location.pathname}${q.size ? `?${q}` : ''}${location.hash}`);
  return { code, message: GOOGLE_MESSAGES[code] === undefined ? GOOGLE_MESSAGES.falhou : GOOGLE_MESSAGES[code] };
}
export const registerSW = () => { return; // sem instalação na simulação
 if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('/sw.js').catch(() => {}); };
