// Minha conta: Google Agenda, verificação em duas etapas, sessões e saída.
import { esc } from '../shared/core.js';
import { calendarCard, bindCalendar } from '../shared/calendar-card.js';
import { icon } from '../shared/icons.js';
import { $, appearance, avatar, busy, fail, field, invalid, onSubmit, sheet, toast } from '../shared/ui.js';
import { api, logout, T } from './session.js';

export async function render(el) {
  const me = T.me;
  el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Minha conta</h1></div>
    <div class="card pad" style="display:flex;gap:16px;align-items:center">${avatar(me, 'lg')}<div class="grow"><p class="strong">${esc(me.name)}</p><p class="small muted">${me.demo ? 'Conta de demonstração' : esc(me.email)}</p><span class="tag brand">${esc(me.roleLabel)}</span></div></div>
    ${me.proId ? calendarCard(me.calendar, 'Seus atendimentos aparecem no seu Google Agenda, e seus compromissos pessoais bloqueiam horários no site.') : ''}
    <div class="card pad stack"><div class="between"><h2>Verificação em duas etapas</h2><span class="tag ${me.mfa ? 'ok' : ''}">${me.mfa ? 'Ativa' : 'Desativada'}</span></div><p class="small soft">Além ${T.cat.localLogin ? 'da senha' : 'do Google'}, pede um código do aplicativo autenticador ao entrar.</p><div><button class="btn" id="mfa">${me.mfa ? 'Desativar' : 'Ativar'}</button></div></div>
    ${T.cat.localLogin ? '<div class="card pad stack"><h2>Senha</h2><p class="small soft">Ao trocar, os outros aparelhos são desconectados.</p><div><button class="btn" id="pass">Trocar senha</button></div></div>' : ''}
    ${appearance()}
    <div class="card pad stack"><h2>Aparelhos conectados</h2><div id="sess" class="small soft">Carregando…</div></div>
    <button class="btn" id="out">${icon('logout')} Sair</button></div>`;
  bindCalendar(el, '/api/staff/calendar', () => { me.calendar = { ...me.calendar, status: 'none', error: null }; render(el); });
  $('#out', el).onclick = (e) => busy(e.currentTarget, logout);
  if ($('#pass', el)) $('#pass', el).onclick = () => changePassword(el);
  $('#mfa', el).onclick = () => (me.mfa ? disable(el) : enable(el));
  const { sessions } = await api('sessions');
  const box = $('#sess', el);
  if (!box) return;
  const others = sessions.filter((s) => !s.current).length;
  box.innerHTML = others ? `<p>Este aparelho e mais ${others}.</p><button class="btn" style="margin-top:12px">Sair dos outros aparelhos</button>` : '<p>Só este aparelho.</p>';
  $('button', box)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { await api('sessions/revoke-others', { method: 'POST' }); toast('Os outros aparelhos foram desconectados.'); render(el); } catch (err) { fail(err); } }));
}
async function enable(el) {
  let m;
  try { m = await api('mfa/setup', { method: 'POST' }); } catch (err) { fail(err); return; }
  const s = sheet({ title: 'Ativar verificação', form: true, body: `<p>1. No aplicativo autenticador, adicione uma conta com esta chave:</p><div class="notice plain"><span class="strong" style="word-break:break-all">${esc(m.secret.replace(/(.{4})/g, '$1 '))}</span></div><p class="small"><a href="${esc(m.uri)}">Abrir no aplicativo deste aparelho</a></p><p>2. Digite o código que ele mostrar:</p>${field('code', 'Código de 6 dígitos', { attrs: 'inputmode="numeric" autocomplete="one-time-code" maxlength="6"' })}`, foot: '<button class="btn primary" type="submit">Ativar</button>' });
  onSubmit(s.el, async (f) => { await api('mfa/enable', { method: 'POST', body: { code: f.code.value.trim() } }); T.me.mfa = true; s.close(true); toast('Verificação ativada.'); render(el); });
}
function disable(el) {
  const s = sheet({ title: 'Desativar verificação', form: true, body: field('code', 'Código de 6 dígitos', { attrs: 'inputmode="numeric" autocomplete="one-time-code" maxlength="6"' }), foot: '<button class="btn danger solid" type="submit">Desativar</button>' });
  onSubmit(s.el, async (f) => { await api('mfa/disable', { method: 'POST', body: { code: f.code.value.trim() } }); T.me.mfa = false; s.close(true); toast('Verificação desativada.'); render(el); });
}
function changePassword(el) {
  const pw = (n, l, auto, hint) => field(n, l, { type: 'password', hint, attrs: `autocomplete="${auto}" maxlength="128"` });
  const s = sheet({ title: 'Trocar senha', form: true, body: `${pw('current', 'Senha atual', 'current-password')}${pw('password', 'Senha nova', 'new-password', 'Pelo menos 8 caracteres.')}${pw('again', 'Repita a senha nova', 'new-password')}`, foot: '<button class="btn primary" type="submit">Trocar senha</button>' });
  onSubmit(s.el, async (f) => { if (f.password.value !== f.again.value) throw invalid({ again: 'As senhas não são iguais' }); await api('password', { method: 'POST', body: { current: f.current.value, password: f.password.value } }); s.close(true); toast('Senha trocada.'); render(el); });
}
