// Conteúdo inicial de um estabelecimento novo (sem acesso ao banco, para evitar ciclos de import).
export const DEFAULT_TEMPLATES = [
  { reason: 'recovery', name: 'Convite para voltar',
    body: 'Olá, [primeiro_nome]! Tudo bem? Faz um tempinho desde seu último atendimento ([ultimo_servico]). Gostaria de agendar um novo horário? [link_agendamento]' },
  { reason: 'confirmation', name: 'Lembrete de horário',
    body: 'Olá, [primeiro_nome]! Passando para lembrar do seu horário na [empresa]: [data], às [hora]. Até lá!' },
  { reason: 'slot_freed', name: 'Horário liberado',
    body: 'Olá, [primeiro_nome]! Abriu um horário com [profissional]: [data], às [hora]. Quer reservar? [link_agendamento]' },
];
export const DEFAULT_HOURS = { 0: null, 1: ['09:00', '19:00'], 2: ['09:00', '19:00'], 3: ['09:00', '19:00'], 4: ['09:00', '19:00'], 5: ['09:00', '19:00'], 6: ['09:00', '17:00'] };
