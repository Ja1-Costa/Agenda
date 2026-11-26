// ─────────────────────────────────────────────────────────────
// Configuração da integração com o Google Agenda.
//
// Deixe em branco para rodar em MODO DEMO (dados salvos no navegador).
// Para conectar de verdade, siga o passo a passo do README.md e
// preencha o Client ID (OAuth) e a API Key do Google Cloud.
// ─────────────────────────────────────────────────────────────
export const CONFIG = {
  GOOGLE_CLIENT_ID: '',   // ex: 1234567890-abc123.apps.googleusercontent.com
  GOOGLE_API_KEY: '',     // ex: AIzaSy...

  // Escopo mínimo: ler/criar/remover eventos nas agendas do usuário.
  SCOPES: 'https://www.googleapis.com/auth/calendar.events',

  TIMEZONE: 'America/Sao_Paulo',

  // Envia convite por e-mail ao cliente quando ele informar o e-mail.
  SEND_INVITES: true,

  // Marca usada nos eventos para reconhecer o que foi criado pelo app.
  APP_TAG: 'navalha-tinta',

  // Antecedência mínima (minutos) para aceitar um agendamento.
  MIN_NOTICE_MIN: 30,

  // Quantos dias à frente o cliente pode agendar.
  BOOKING_WINDOW_DAYS: 21,
};
