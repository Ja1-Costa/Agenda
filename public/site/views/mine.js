// Meus horários: próximos (remarcar, cancelar) e histórico.
import { api, date, dayOf, esc, priceLabel, timeOf, waUrl } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { bindOrder, menuFor, orderBody, orderPicker, orderTag } from '../../shared/order.js';
import { $, ask, empty, fail, failed, loading, onSubmit, sheet, toast } from '../../shared/ui.js';
import { hooks, loadCatalog, pro, S, service } from '../state.js';
import { reschedule } from './booking.js';

let list = null;
export const reset = () => { list = null; };
const STATUS = { confirmed: ['ok', 'Confirmado'], completed: ['', 'Realizado'], cancelled: ['bad', 'Cancelado'], no_show: ['warn', 'Não compareceu'] };

const menu = () => S.cat.products.filter((p) => p.withBooking);
function order(b, onDone) {
  const all = menuFor(menu(), b.items); let items = b.items;
  const s = sheet({ title: 'Seu pedido', sub: 'A equipe deixa pronto para quando você chegar. Você paga no local.', form: true, body: orderPicker(all, items), foot: '<button class="btn primary" type="submit">Salvar pedido</button>' });
  bindOrder($('.order-list', s.el), all, items, (x) => { items = x; });
  onSubmit(s.el, async () => { try { await api(`/api/bookings/${b.id}/order`, { method: 'PUT', body: { items: orderBody(items) } }); } catch (err) { if (err.code === 'order_changed') { s.close(true); await loadCatalog().catch(() => {}); onDone(); } throw err; } s.close(true); toast('Pedido salvo.'); onDone(); });
}
export async function render(el) {
  if (!S.me) {
    el.innerHTML = `<div class="narrow"><h1>Meus horários</h1><div class="card" style="margin-top:16px">${empty('calendar', 'Entre para ver, remarcar ou cancelar seus horários.', '<button class="btn primary" data-login>Entrar</button>')}</div></div>`;
    return;
  }
  const team = (b) => (b.byTeam ? `<p class="small soft">Cancelado pelo estabelecimento.${b.reason ? ` Motivo: ${esc(b.reason)}` : ''}${service(b.serviceId) ? ` <a href="#/agendar/${esc(b.serviceId)}">Escolher outro horário</a>` : ''}</p>` : '');
  const page = (inner) => { el.innerHTML = `<div class="narrow stack" style="gap:var(--s4)"><h1>Meus horários</h1>${inner}</div>`; };
  page(loading(2));
  const nav = S.nav; // resposta que chega depois de trocar de tela é descartada
  try { list = (await api('/api/bookings')).bookings; } catch (err) { if (nav !== S.nav) return; if (err.code === 'login_required') { S.me = null; hooks.render(); return; } page(failed(err)); return; }
  if (nav !== S.nav) return;
  const now = Date.now(), next = list.filter((b) => b.status === 'confirmed' && b.end > now).reverse(), past = list.filter((b) => !next.includes(b));
  const card = (b, active) => {
    const day = dayOf(b.start), p = pro(b.proId), [cls, label] = STATUS[b.status];
    return `<li class="card pad stack"><div class="when"><div class="cal"><small>${date.wd(day)}</small><b>${date.num(day)}</b><small>${date.mon(day)}</small></div><div class="grow"><p class="strong">${timeOf(b.start)} · ${esc(b.serviceName)}</p><p class="small soft">${p ? `${esc(p.name)} · ` : ''}${priceLabel(b.price)}</p>${b.status === 'cancelled' ? '' : orderTag(b.items)}${active ? '' : `<span class="tag ${cls}">${label}</span>`}</div></div>
      ${active ? (b.canChange ? `<div class="cols" style="grid-template-columns:${service(b.serviceId) ? '1fr 1fr' : '1fr'}">${service(b.serviceId) ? `<button class="btn" data-move="${esc(b.id)}">Remarcar</button>` : ''}<button class="btn" data-cancel="${esc(b.id)}">Cancelar</button></div><a class="link small" href="/api/bookings/${esc(b.id)}/agenda.ics">${icon('bell')} Lembrar pelo celular</a>${b.items.length || menu().length ? `<button class="link small" data-order="${esc(b.id)}" style="justify-self:start">${icon('box')} ${b.items.length ? 'Alterar pedido' : 'Pedir algo para quando chegar'}</button>` : ''}`
        : `<p class="small muted">${b.start > now && S.cat.settings.cancelNoticeHours ? `Pelo aplicativo, dá para remarcar ou cancelar até ${S.cat.settings.cancelNoticeHours}h antes. Agora, fale com o estabelecimento.` : 'Para mudar este horário, fale com o estabelecimento.'}${S.cat.settings.whatsapp ? ` <a href="${esc(waUrl(S.cat.settings.whatsapp))}" target="_blank" rel="noopener">Abrir WhatsApp</a>` : ''}</p>`) : team(b)}</li>`;
  };
  page(`${next.length ? `<ul class="stack">${next.map((b) => card(b, true)).join('')}</ul>` : `<div class="card">${empty('calendar', 'Você não tem horários marcados.', '<a class="btn primary" href="#/agendar">Agendar horário</a>')}</div>`}
    ${past.length ? `<h2>Histórico</h2><ul class="stack tight">${past.slice(0, 30).map((b) => card(b, false)).join('')}</ul>` : ''}`);
  el.onclick = async (e) => {
    const o = e.target.closest('[data-order]');
    if (o) order(list.find((b) => b.id === o.dataset.order), () => { if (nav === S.nav) render(el); });
    const m = e.target.closest('[data-move]'), c = e.target.closest('[data-cancel]');
    if (m) reschedule(list.find((b) => b.id === m.dataset.move));
    if (!c) return;
    const b = list.find((x) => x.id === c.dataset.cancel);
    if (!await ask({ title: 'Cancelar este horário?', text: `${b.serviceName}, ${date.near(dayOf(b.start))} às ${timeOf(b.start)}.`, yes: 'Cancelar horário', danger: true })) return;
    try { await api(`/api/bookings/${b.id}`, { method: 'DELETE' }); toast('Horário cancelado.'); if (nav === S.nav) render(el); } catch (err) { fail(err); }
  };
}
