// Backup dos dados em planilha: baixar agora ou programar.
import { ApiError, date, dayOf, esc, timeOf } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, busy, fail, field, loading, onSubmit, toast } from '../../shared/ui.js';
import { api } from '../session.js';

const DAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const size = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1).replace('.', ',')} MB`);
const stamp = (ms) => `${date.full(dayOf(ms))}, ${timeOf(ms)}`;

export async function render(el) {
  el.innerHTML = `<div class="narrow page"><div class="page-head"><h1>Backup</h1></div><div id="sec">${loading(3)}</div></div>`;
  draw(await api('exports'));
}
/** Uma cópia nova chegou: atualiza só a lista, sem mexer no que a pessoa está escolhendo. */
export const refresh = async () => { const box = $('#copies'); if (!box) return; try { const d = await api('exports'); if ($('#copies')) { $('#copies').innerHTML = copies(d); $('#next').innerHTML = next(d.plan); } } catch { /* no próximo aviso */ } };

const copies = ({ files, keep }) => (files.length ? `<ul class="card">${files.map((f) => `<li class="row"><span class="grow"><span class="title">${stamp(f.createdAt)}</span><span class="small muted">${size(f.bytes)}${f.downloadedAt ? ' · já baixado' : ''}</span></span><button class="btn" data-file="${esc(f.id)}" aria-label="Baixar o backup de ${stamp(f.createdAt)}">${icon('download')} Baixar</button></li>`).join('')}</ul><p class="small muted">Ficam guardados os ${keep} mais recentes.</p>` : '<p class="small muted">Nenhum backup programado foi gerado ainda.</p>');
const next = (p) => (p.every === 'off' ? '' : p.failedAt ? '<span style="color:var(--bad)">O último backup falhou. O sistema tenta de novo em até uma hora.</span>' : p.nextAt <= Date.now() ? 'O primeiro backup sai em instantes.' : `Próximo backup: ${stamp(p.nextAt)}.`);

function draw(d) {
  const sec = $('#sec'), p = d.plan;
  if (!sec) return;
  sec.innerHTML = `<div class="page">
    <section class="card pad stack"><h2>Baixar agora</h2><p class="small soft">Uma planilha com clientes, agendamentos, serviços, produtos e adicionais, colaboradores, comissões e configurações. Abre no Excel, no Google Planilhas e no LibreOffice.</p><div><button class="btn primary" id="now">${icon('download')} Baixar planilha</button></div>
      <p class="small muted">O arquivo tem dados pessoais dos clientes. Guarde em um lugar seguro.</p></section>
    <form class="card pad stack" id="plan" novalidate><h2>Programar</h2>
      ${field('every', 'Gerar backup', { type: 'select', value: p.every, options: [['off', 'Não programar'], ['daily', 'Todo dia'], ['weekly', 'Toda semana'], ['monthly', 'Todo mês']] })}
      <div class="cols" id="when"><div data-for="weekly">${field('weekday', 'Dia da semana', { type: 'select', value: p.weekday, options: DAYS.map((x, i) => [i, x]) })}</div><div data-for="monthly">${field('monthday', 'Dia do mês', { type: 'select', value: p.monthday, options: Array.from({ length: 28 }, (_, i) => [i + 1, String(i + 1)]) })}</div>
        <div>${field('hour', 'A partir de', { type: 'select', value: p.hour, options: Array.from({ length: 24 }, (_, i) => [i, `${String(i).padStart(2, '0')}:00`]) })}</div></div>
      <p class="small soft" id="next" role="status">${next(p)}</p>
      <div><button class="btn" type="submit">Salvar programação</button></div></form>
    <section class="stack"><h2>Backups programados</h2><p class="small soft">A planilha fica aqui até você baixar, e o Início avisa quando houver uma nova. Para ter os dados fora do sistema, baixe e guarde no seu computador.</p><div id="copies" class="stack tight">${copies(d)}</div></section></div>`;
  const form = $('#plan', sec), show = () => { const v = form.elements.every.value; $('#when', form).hidden = v === 'off'; form.querySelectorAll('[data-for]').forEach((x) => { x.hidden = x.dataset.for !== v; }); };
  show(); form.elements.every.addEventListener('change', show);
  onSubmit(form, async (f) => {
    draw(await api('exports/plan', { method: 'PUT', body: { every: f.every.value, weekday: Number(f.weekday.value), monthday: Number(f.monthday.value), hour: Number(f.hour.value) } }));
    toast('Programação salva.');
  });
  $('#now', sec).onclick = (e) => busy(e.currentTarget, () => download('exports/now', 'POST'));
  $('#copies', sec).onclick = (e) => { const b = e.target.closest('[data-file]'); if (b) busy(b, async () => { await download(`exports/${b.dataset.file}/file`); await refresh(); }); };
}
async function download(path, method = 'GET') {
  try {
    const r = await fetch(`/api/staff/${path}`, { method, credentials: 'same-origin' }).catch(() => { throw new ApiError(0); });
    if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null));
    const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
    a.href = url; a.download = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || 'backup.xlsx';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast('Planilha baixada.');
  } catch (err) { fail(err); }
}
