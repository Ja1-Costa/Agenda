// Cartão "Google Agenda": conectar, reconectar e desconectar. Igual para cliente e equipe.
import { api, esc } from './core.js';
import { googleLogo, icon } from './icons.js';
import { $, ask, busy, fail, toast } from './ui.js';

export function calendarCard(c, text) {
  if (!c.available) return '';
  const on = c.status === 'linked', broken = c.status === 'error';
  return `<div class="card pad stack" id="gcal"><div class="between"><h2 style="display:flex;gap:10px;align-items:center">${googleLogo} Google Agenda</h2><span class="tag ${on ? 'ok' : broken ? 'bad' : ''}">${on ? 'Conectada' : broken ? 'Com problema' : 'Não conectada'}</span></div>
    ${broken ? `<div class="notice bad">${icon('info')}<span>${esc(c.error || 'Reconecte a agenda.')}</span></div>` : `<p class="small soft">${text}${on ? '' : ' É opcional.'}</p>`}
    <div class="cluster">${on ? '' : `<button class="btn" data-connect>${broken ? 'Reconectar' : 'Conectar Google Agenda'}</button>`}${on || broken ? '<button class="btn quiet" data-disconnect>Desconectar</button>' : ''}</div></div>`;
}
export function bindCalendar(root, base, onOff) {
  const box = $('#gcal', root);
  $('[data-connect]', box || root)?.addEventListener('click', (e) => busy(e.currentTarget, async () => { try { location.href = (await api(`${base}/connect`, { method: 'POST', body: { next: location.hash } })).url; } catch (err) { fail(err); } }));
  $('[data-disconnect]', box || root)?.addEventListener('click', async () => {
    if (!await ask({ title: 'Desconectar o Google Agenda?', text: 'Os próximos horários deixam de ser enviados. Os que já estão lá continuam.', yes: 'Desconectar' })) return;
    try { await api(`${base}/disconnect`, { method: 'POST' }); toast('Agenda desconectada.'); onOff(); } catch (err) { fail(err); }
  });
}
