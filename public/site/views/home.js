// Início: chamada principal para agendar, próximo horário do cliente, profissionais e preços.
import { api } from '../../shared/api.js';
import { icon } from '../../shared/icons.js';
import { avatar } from '../../shared/ui.js';
import { duration, esc, longDate, money, timeOf, zdate } from '../../shared/utils.js';
import { proById, state } from '../state.js';

let next = null;

export async function render(el) {
  const s = state.catalog.settings;
  const cats = Object.entries(s.categories).filter(([, on]) => on).map(([k]) => k);
  const title = esc(s.heroTitle).replace(esc(s.heroHighlight), `<em>${esc(s.heroHighlight)}</em>`);
  const pros = state.catalog.professionals;
  el.innerHTML = `
    <section class="hero home-hero">
      <div class="hero-copy">
        <span class="eyebrow">${icon('sparkle')} ${state.me ? `Olá, ${esc(state.me.name.split(' ')[0])}` : 'Agenda online, sem fila'}</span>
        <h1>${title}</h1>
        <p class="lead">${esc(s.heroSubtitle)}</p>
        <div class="hero-cta">
          <a class="btn btn--primary btn--lg" href="#agendar">${icon('calendar')} Agendar agora</a>
          <a class="btn btn--ghost btn--lg hide-sm" href="#precos">Ver preços</a>
        </div>
      </div>
      <div id="next-slot">${next ? nextCard(next) : ''}</div>
    </section>

    ${cats.length > 1 ? `<section class="cat-cards">
      ${[['barber', 'Barbearia', 'Corte, barba e acabamento.', 'scissors'], ['tattoo', 'Tatuagem', 'Do flash ao fechamento.', 'needle']].filter(([id]) => cats.includes(id)).map(([id, label, tag, ico]) => `
        <button class="mode-card" data-action="start-cat" data-mode="${id}">
          <span class="mode-ico">${icon(ico)}</span>
          <span class="mode-txt"><b>${label}</b><small>${tag}</small></span>
          ${icon('right')}
        </button>`).join('')}
    </section>` : ''}

    <section class="card home-pros">
      <header class="card-head"><h2>Profissionais</h2></header>
      <div class="pro-strip no-swipe">
        ${pros.map((p) => `<button class="pro-mini" data-action="start-pro" data-id="${esc(p.id)}">
          ${avatar(p, 'lg')}<b>${esc(p.name.split(' ')[0])}</b><small>${esc(p.title)}</small>
          <span class="rating">${icon('star')} ${p.rating.toFixed(1)}</span></button>`).join('')}
      </div>
    </section>

    <section class="card prices" id="precos">
      <header><h2>Tabela de preços</h2><p class="muted">Sem cadastro, sem compromisso.</p></header>
      <div class="price-cols">
        ${cats.map((cat) => `<div class="price-col" data-cat="${cat}">
          <h3>${icon(cat === 'barber' ? 'scissors' : 'needle')} ${cat === 'barber' ? 'Barbearia' : 'Tatuagem'}</h3>
          <ul>${state.catalog.services.filter((x) => x.category === cat).map((x) => `<li>
            <button class="price-row" data-action="start-svc" data-id="${esc(x.id)}"><span>${esc(x.name)}<small>${duration(x.duration)}</small></span><b>${money(x.price)}</b></button>
          </li>`).join('')}</ul>
        </div>`).join('')}
      </div>
    </section>`;

  if (state.me) {
    try {
      const { bookings } = await api('/api/bookings/mine');
      next = bookings.filter((b) => b.status === 'confirmed' && b.end > Date.now()).sort((a, b) => a.start - b.start)[0] || null;
      const box = el.querySelector('#next-slot');
      if (box) box.innerHTML = next ? nextCard(next) : '';
    } catch { /* sem bloqueio */ }
  } else next = null;
}

function nextCard(b) {
  const pro = proById(b.proId);
  const s = zdate(b.start);
  return `<div class="card next-card">
    <small class="muted">Seu próximo horário</small>
    <b>${esc(b.serviceName)}</b>
    <span>${icon('calendar')} ${longDate(s)} · ${timeOf(s)}</span>
    ${pro ? `<span class="t-pro">${avatar(pro, 'xs')} ${esc(pro.name)}</span>` : ''}
    <a class="btn btn--ghost sm" href="#meus">Ver ou remarcar</a>
  </div>`;
}
