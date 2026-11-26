// Catálogo do estúdio. Em produção isso viria de um backend/CMS.
// hours: índice do dia da semana (0 = domingo) → [abertura, fechamento] ou null.
// calendarId: ID da agenda do Google do profissional ('primary' = agenda principal da conta conectada).

export const CATEGORIES = {
  barber: {
    id: 'barber',
    label: 'Barbearia',
    tagline: 'Corte, barba e acabamento na régua.',
    gcalColorId: '5', // amarelo-banana no Google Agenda
  },
  tattoo: {
    id: 'tattoo',
    label: 'Tatuagem',
    tagline: 'Do flash ao fechamento, com hora marcada.',
    gcalColorId: '11', // tomate
  },
};

const barberHours = { 0: null, 1: null, 2: ['09:00', '20:00'], 3: ['09:00', '20:00'], 4: ['09:00', '20:00'], 5: ['09:00', '21:00'], 6: ['08:00', '18:00'] };
const tattooHours = { 0: null, 1: null, 2: ['11:00', '20:00'], 3: ['11:00', '20:00'], 4: ['11:00', '20:00'], 5: ['11:00', '20:00'], 6: ['10:00', '17:00'] };

export const PROFESSIONALS = [
  {
    id: 'rafael', name: 'Rafael Duarte', category: 'barber', role: 'Barbeiro master',
    specialties: ['Degradê', 'Navalhado', 'Barba terapia'],
    rating: 4.9, reviews: 312, calendarId: 'primary',
    hours: barberHours, breaks: [['12:30', '13:30']], slotStep: 30,
    hue: 38,
  },
  {
    id: 'leo', name: 'Léo Nogueira', category: 'barber', role: 'Barbeiro',
    specialties: ['Social', 'Pigmentação', 'Freestyle'],
    rating: 4.8, reviews: 187, calendarId: 'primary',
    hours: { ...barberHours, 2: ['10:00', '21:00'], 3: ['10:00', '21:00'] }, breaks: [['14:00', '15:00']], slotStep: 30,
    hue: 22,
  },
  {
    id: 'bia', name: 'Bia Kuroda', category: 'tattoo', role: 'Tatuadora',
    specialties: ['Fineline', 'Blackwork', 'Botânico'],
    rating: 5.0, reviews: 241, calendarId: 'primary',
    hours: tattooHours, breaks: [], slotStep: 60,
    hue: 338,
  },
  {
    id: 'caio', name: 'Caio Ventura', category: 'tattoo', role: 'Tatuador',
    specialties: ['Realismo', 'Old school', 'Cover-up'],
    rating: 4.9, reviews: 158, calendarId: 'primary',
    hours: { ...tattooHours, 6: null, 1: ['12:00', '20:00'] }, breaks: [], slotStep: 60,
    hue: 352,
  },
];

export const SERVICES = [
  // Barbearia
  { id: 'corte', category: 'barber', name: 'Corte de cabelo', duration: 45, price: 60, desc: 'Lavagem, corte na máquina ou tesoura e finalização.' },
  { id: 'barba', category: 'barber', name: 'Barba completa', duration: 30, price: 45, desc: 'Toalha quente, navalha e hidratação.' },
  { id: 'combo', category: 'barber', name: 'Corte + Barba', duration: 75, price: 95, desc: 'O combo da casa, com desconto.', badge: 'Mais pedido' },
  { id: 'pigmentacao', category: 'barber', name: 'Pigmentação', duration: 30, price: 40, desc: 'Correção de falhas em barba ou cabelo.' },
  { id: 'sobrancelha', category: 'barber', name: 'Sobrancelha', duration: 15, price: 20, desc: 'Limpeza na navalha ou pinça.' },
  // Tatuagem
  { id: 'consulta', category: 'tattoo', name: 'Consulta & orçamento', duration: 30, price: 0, desc: 'Conversa sobre a ideia, local e tamanho. Sem custo.', badge: 'Grátis' },
  { id: 'flash', category: 'tattoo', name: 'Flash tattoo', duration: 90, price: 280, desc: 'Escolha um desenho pronto do catálogo do artista.' },
  { id: 'pequena', category: 'tattoo', name: 'Tattoo pequena', duration: 120, price: 450, desc: 'Até 10 cm. Desenho autoral ou adaptado.' },
  { id: 'media', category: 'tattoo', name: 'Tattoo média', duration: 180, price: 900, desc: 'De 10 a 20 cm. Inclui sessão de ajuste do desenho.' },
  { id: 'sessao', category: 'tattoo', name: 'Sessão fechamento', duration: 300, price: 1600, desc: 'Sessão longa para projetos grandes (braço, costas).' },
];

export const BODY_PLACEMENTS = ['Antebraço', 'Braço', 'Ombro', 'Costas', 'Peito', 'Costela', 'Perna', 'Panturrilha', 'Tornozelo', 'Mão', 'Pescoço', 'Outro'];

export const proById = (id) => PROFESSIONALS.find((p) => p.id === id);
export const serviceById = (id) => SERVICES.find((s) => s.id === id);
