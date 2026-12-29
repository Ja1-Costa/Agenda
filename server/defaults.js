// Conteúdo inicial de cada estabelecimento novo (sem acesso ao banco, para evitar ciclos de import).
export const DEFAULT_TEMPLATES = [
  {
    reason: 'recovery', name: 'Retorno de cliente',
    body: 'Olá, [primeiro_nome]! Tudo bem? Já faz um tempinho desde seu último atendimento aqui na [empresa]. Caso queira renovar o visual, você pode conferir nossos horários disponíveis: [link_agendamento]',
  },
  {
    reason: 'reschedule', name: 'Reagendamento',
    body: 'Olá, [primeiro_nome]! Estamos com novos horários disponíveis para o seu próximo atendimento. Se quiser agendar, basta acessar [link_agendamento].',
  },
  {
    reason: 'slot_freed', name: 'Horário liberado',
    body: 'Olá, [primeiro_nome]! Surgiu uma disponibilidade na agenda de [profissional]. Caso tenha interesse, você pode reservar pelo nosso link: [link_agendamento].',
  },
  {
    reason: 'confirmation', name: 'Confirmação de atendimento',
    body: 'Olá, [primeiro_nome]! Passando para confirmar seu próximo atendimento na [empresa], no dia [data], às [hora].',
  },
];

export const BARBER_HOURS = { 0: null, 1: null, 2: ['09:00', '20:00'], 3: ['09:00', '20:00'], 4: ['09:00', '20:00'], 5: ['09:00', '21:00'], 6: ['08:00', '18:00'] };
export const TATTOO_HOURS = { 0: null, 1: null, 2: ['11:00', '20:00'], 3: ['11:00', '20:00'], 4: ['11:00', '20:00'], 5: ['11:00', '20:00'], 6: ['10:00', '17:00'] };
