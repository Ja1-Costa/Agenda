// Início: apresentação, próximo horário, serviços e preços, equipe, produtos, contato.
import { api, date, dayOf, duration, esc, maskPhone, priceLabel, money, timeOf, todayKey, waUrl, WEEK, WEEKDAYS, weekday } from '../../shared/core.js';
import { icon } from '../../shared/icons.js';
import { $, avatar } from '../../shared/ui.js';
import { pro, S } from '../state.js';

const safe = (u) => (/^https:\/\//.test(u || '') ? esc(u) : '');

export function serviceMenu(selected = null) {
  return `<div class="menu">${S.cat.categories.map((c) => `<div class="card">${S.cat.categories.length > 1 ? `<h3>${esc(c.name)}</h3>` : ''}<ul>${S.cat.services.filter((x) => x.categoryId === c.id).map((x) => `
    <li><button type="button" class="row svc" data-service="${esc(x.id)}" ${selected === x.id ? 'aria-pressed="true"' : ''}><span class="grow"><span class="title">${esc(x.name)}</span>${x.description ? `<span class="small soft">${esc(x.description)}</span>` : ''}</span>
      <span class="price">${priceLabel(x.price)}<small>${duration(x.duration)}</small></span></button></li>`).join('')}</ul></div>`).join('')}</div>`;
}

export function render(el) {
  const s = S.cat.settings, open = s.hours[weekday(todayKey())];
  const socials = [['instagram', 'Instagram', 'instagram'], ['facebook', 'Facebook', 'external'], ['tiktok', 'TikTok', 'external'], ['website', 'Site', 'external']].filter(([k]) => safe(s[k]));
  const place = [s.address, s.city].filter(Boolean).join(', ');
  const reach = place || s.whatsapp || s.phone || s.email || socials.length;
  el.innerHTML = `<div class="stack">
    <section class="hero ${s.cover ? 'with-cover' : ''}"><div class="stack"><h1>${esc(s.headline)}</h1><p>${esc(s.about)}</p>${S.cat.services.length ? `<div><a class="btn primary" href="#/agendar">${icon('calendar')} Agendar horário</a></div>` : ''}</div>
      ${s.cover ? `<img src="/media/${esc(s.cover)}" alt="" />` : ''}</section>
    <div id="next" hidden></div>
    <section><h2>Serviços e preços</h2>${S.cat.services.length ? serviceMenu() : '<p class="soft">Os serviços ainda não foram publicados.</p>'}</section>
    ${S.cat.pros.length ? `<section><h2>Equipe</h2><div class="people">${S.cat.pros.map((p) => `<article class="card person">${avatar(p, 'lg')}<div class="grow"><h3>${esc(p.name)}</h3><p class="small muted">${esc(p.title)}</p>${p.bio ? `<p class="small soft" style="margin-top:6px">${esc(p.bio)}</p>` : ''}</div></article>`).join('')}</div></section>` : ''}
    ${S.cat.products.length ? `<section><h2>Produtos</h2><p class="small muted" style="margin:-8px 0 12px">À venda no local.</p><div class="goods">${S.cat.products.map((p) => `<article class="card good">${p.photo ? `<img class="pic" src="/media/${esc(p.photo)}" alt="" loading="lazy" />` : `<span class="pic">${icon('box')}</span>`}<div class="in"><h3>${esc(p.name)}</h3>${p.description ? `<p class="small soft">${esc(p.description)}</p>` : ''}<p class="strong num">${money(p.price)}</p></div></article>`).join('')}</div></section>` : ''}
    <section><h2>${reach ? 'Contato e horários' : 'Horário de funcionamento'}</h2><div class="contact">
      ${reach ? `<div class="card pad stack tight">
        ${place ? `<p>${icon('pin')} ${esc(place)}</p><a class="link" target="_blank" rel="noopener" href="${safe(s.mapUrl) || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`}">Ver no mapa ${icon('external')}</a>` : ''}
        ${s.whatsapp ? `<a class="link" target="_blank" rel="noopener" href="${esc(waUrl(s.whatsapp))}">${icon('whatsapp')} WhatsApp ${esc(maskPhone(s.whatsapp.replace(/^\+55/, '')))}</a>` : ''}
        ${s.phone ? `<a class="link" href="tel:${esc(s.phone.replace(/[^\d+]/g, ''))}">${icon('phone')} ${esc(s.phone)}</a>` : ''}
        ${s.email ? `<a class="link" href="mailto:${esc(s.email)}">${icon('mail')} ${esc(s.email)}</a>` : ''}
        ${socials.map(([k, l, i]) => `<a class="link" target="_blank" rel="noopener" href="${safe(s[k])}">${icon(i)} ${l}</a>`).join('')}
      </div>` : ''}
      <div class="card pad"><p class="strong">${open ? `Hoje: das ${open[0]} às ${open[1]}` : 'Hoje: fechado'}</p>
        <dl class="kv">${WEEK.map((d) => `<div><dt>${WEEKDAYS[d]}</dt><dd class="num">${s.hours[d] ? `${s.hours[d][0]} – ${s.hours[d][1]}` : 'Fechado'}</dd></div>`).join('')}</dl></div>
    </div></section></div>`;
  el.onclick = (e) => { const b = e.target.closest('[data-service]'); if (b) location.hash = `#/agendar/${b.dataset.service}`; };
  if (S.me) next(el);
}

async function next(el) {
  const nav = S.nav;
  let list;
  try { list = (await api('/api/bookings')).bookings; } catch { return; }
  if (nav !== S.nav) return;
  const b = list.filter((x) => x.status === 'confirmed' && x.end > Date.now()).sort((a, c) => a.start - c.start)[0], box = $('#next', el);
  if (!b || !box) return;
  const day = dayOf(b.start);
  box.hidden = false;
  box.innerHTML = `<a class="card row" href="#/agendamentos">${icon('calendar')}<span class="grow"><span class="small muted">Seu próximo horário</span><span class="title">${date.near(day)}, ${timeOf(b.start)}</span><span class="small soft">${esc(b.serviceName)}${pro(b.proId) ? ` com ${esc(pro(b.proId).name)}` : ''}</span></span>${icon('right')}</a>`;
}
