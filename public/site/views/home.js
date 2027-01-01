// Início: identidade do estabelecimento, botão de agendar, serviços, profissionais, produtos e contato.
import { api, date, dayOf, duration, esc, maskPhone, priceLabel, money, timeOf, todayKey, waUrl, WEEK, WEEKDAYS, weekday } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { arcs } from '../../shared/logo.js';
import { $, avatar, themeToggle } from '../../shared/ui.js';
import { pro, S } from '../state.js';

const safe = (u) => (/^https:\/\//.test(u || '') ? esc(u) : '');

/** Serviços por categoria. As categorias são as que o estabelecimento criou. */
export function serviceMenu(selected = null) {
  const many = S.cat.categories.length > 1;
  return `${S.cat.categories.length > 2 ? `<div class="chips" role="group" aria-label="Categorias">${S.cat.categories.map((c) => `<button type="button" class="chip" data-jump="${esc(c.id)}">${esc(c.name)}</button>`).join('')}</div>` : ''}<div class="menu">${S.cat.categories.map((c) => `<section data-cat="${esc(c.id)}">${many ? `<h3>${esc(c.name)}</h3>` : ''}<ul class="list">${S.cat.services.filter((x) => x.categoryId === c.id).map((x) => `
    <li><button type="button" class="svc" data-service="${esc(x.id)}" ${selected === x.id ? 'aria-pressed="true"' : ''}><span class="grow"><span class="title">${esc(x.name)}</span><span class="small muted">${duration(x.duration)}${x.description ? ` · ${esc(x.description)}` : ''}</span></span><b class="num">${priceLabel(x.price)}</b>${icon('right')}</button></li>`).join('')}</ul></section>`).join('')}</div>`;
}

/** Toque em uma categoria: rola até ela. */
export const jump = (e) => { const b = e.target.closest('[data-jump]'); if (b) $(`[data-cat="${CSS.escape(b.dataset.jump)}"]`)?.scrollIntoView({ block: 'start' }); return Boolean(b); };

export function render(el) {
  const s = S.cat.settings, open = s.hours[weekday(todayKey())], place = [s.address, s.city].filter(Boolean).join(', ');
  const link = (href, ico, text, blank = true) => `<li><a href="${href}" ${blank ? 'target="_blank" rel="noopener"' : ''}>${icon(ico)}<span class="grow">${text}</span></a></li>`;
  const reach = [
    s.whatsapp && link(esc(waUrl(s.whatsapp)), 'whatsapp', esc(maskPhone(s.whatsapp.replace(/^\+55/, '')))),
    s.phone && link(`tel:${esc(s.phone.replace(/[^\d+]/g, ''))}`, 'phone', esc(s.phone), false),
    s.email && link(`mailto:${esc(s.email)}`, 'mail', esc(s.email), false),
    place && link(safe(s.mapUrl) || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`, 'pin', esc(place)),
    ...[['instagram', 'Instagram', 'instagram'], ['facebook', 'Facebook', 'external'], ['tiktok', 'TikTok', 'external'], ['website', 'Site', 'external']].map(([k, l, i]) => safe(s[k]) && link(safe(s[k]), i, l)),
  ].filter(Boolean).join('');
  const { services, pros, products } = S.cat;
  el.innerHTML = `<section class="hero ${s.cover ? 'with-cover' : ''}"><div class="art">${s.cover ? `<img src="/media/${esc(s.cover)}" alt="" />` : arcs()}</div><div class="in">
      <div class="id">${avatar({ name: s.name, photo: s.logo }, 'sq')}<span>${esc(s.name)}</span>${themeToggle()}</div><h1>${esc(s.headline)}</h1>${s.about ? `<p>${esc(s.about)}</p>` : ''}
      ${services.length ? '<a class="btn primary cta" href="#/agendar">Agendar horário</a>' : ''}</div></section>
    <div class="home"><div id="next" hidden></div>
    <section><h2>Serviços</h2>${services.length ? serviceMenu() : '<p class="soft">Os serviços ainda não foram publicados.</p>'}</section>
    ${pros.length ? `<section><h2>Profissionais</h2><ul class="team">${pros.map((p) => `<li>${avatar(p, 'lg')}<span class="title">${esc(p.name)}</span><span class="small muted">${esc(p.title)}</span></li>`).join('')}</ul></section>` : ''}
    ${products.length ? `<section><h2>Produtos e adicionais</h2><p class="small muted">${products.some((p) => p.withBooking) ? 'Disponíveis no local. Alguns você já pede ao marcar o horário.' : 'Disponíveis no local. Não é preciso agendar.'}</p><ul class="list goods">${products.map((p) => `<li>${p.photo ? `<img src="/media/${esc(p.photo)}" alt="" loading="lazy" />` : `<span class="ph">${icon('box')}</span>`}<span class="grow"><span class="title">${esc(p.name)}</span>${p.description ? `<span class="small muted">${esc(p.description)}</span>` : ''}</span><b class="num">${money(p.price)}</b></li>`).join('')}</ul></section>` : ''}
    <section><h2>Contato</h2><ul class="list reach">${reach}<li><details><summary>${icon('clock')}<span class="grow">${open ? `Hoje, das ${open[0]} às ${open[1]}` : 'Fechado hoje'}</span>${icon('down')}</summary><dl class="kv">${WEEK.map((d) => `<div><dt>${WEEKDAYS[d]}</dt><dd class="num">${s.hours[d] ? `${s.hours[d][0]} às ${s.hours[d][1]}` : 'Fechado'}</dd></div>`).join('')}</dl></details></li>${link('#/privacidade', 'shield', 'Privacidade', false)}</ul></section></div>`;
  el.onclick = (e) => { if (jump(e)) return; const b = e.target.closest('[data-service]'); if (b) location.hash = `#/agendar/${b.dataset.service}`; };
  if (S.me) next(el);
}

async function next(el) {
  const nav = S.nav;
  let list;
  try { list = (await api('/api/bookings')).bookings; } catch { return; }
  if (nav !== S.nav) return;
  const lost = list.filter((x) => x.byTeam && x.start > Date.now() && !list.some((y) => y.status === 'confirmed' && y.serviceId === x.serviceId && y.end > Date.now())).sort((a, c) => a.start - c.start)[0];
  if (lost) $('#next', el)?.insertAdjacentHTML('beforebegin', `<div class="notice warn" data-lost>${icon('info')}<div class="grow stack tight"><p class="strong">Seu horário foi cancelado pelo estabelecimento</p><p class="small">${esc(lost.serviceName)}, ${date.near(dayOf(lost.start)).toLowerCase()} às ${timeOf(lost.start)}.${lost.reason ? ` Motivo: ${esc(lost.reason)}` : ''}</p><a class="strong" href="#/agendar/${esc(lost.serviceId)}">Escolher outro horário</a></div></div>`);
  const b = list.filter((x) => x.status === 'confirmed' && x.end > Date.now()).sort((a, c) => a.start - c.start)[0], box = $('#next', el);
  if (!b || !box) return;
  const day = dayOf(b.start);
  box.hidden = false;
  box.innerHTML = `<a class="mine-next" href="#/horarios"><span class="grow"><span class="small">Seu próximo horário</span><span class="title">${date.near(day)}, ${timeOf(b.start)}</span><span class="small">${esc(b.serviceName)}${pro(b.proId) ? ` com ${esc(pro(b.proId).name)}` : ''}</span></span>${icon('right')}</a>`;
}
