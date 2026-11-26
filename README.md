# Navalha & Tinta — agenda para barbeiros e tatuadores

Protótipo em **JavaScript puro** (sem build, sem dependências) de um app de agendamento
para barbearias e estúdios de tatuagem, integrado à **Google Calendar API**.

## Rodando

```bash
npm start          # ou: node server.js
# abra http://localhost:5173
```

Sem configuração, o app roda em **modo demo**: os agendamentos ficam no `localStorage`,
com dados fictícios para o painel não começar vazio. O link “Restaurar dados de demonstração”
no rodapé reseta tudo.

## Funcionalidades

**Cliente (aba “Agendar”)**
- Escolha entre *Barbearia* e *Tatuagem* — o tema inteiro muda de cor (âmbar / carmim)
- Fluxo em 4 passos: profissional → serviço → data & hora → dados
- Faixa de 21 dias com contagem de horários livres por dia (“3 livres”, “Lotado”, “Fechado”)
- Horários calculados a partir do expediente, intervalos, duração do serviço e eventos já existentes na agenda
- Campos extras para tatuagem (local do corpo, tamanho, ideia/referências)
- Revalidação de conflito antes de gravar (evita dois clientes no mesmo horário)
- Tela de confirmação com botão “Adicionar/Abrir no Google Agenda”

**Profissional (aba “Painel do profissional”)**
- Visão semanal com linha do horário atual, expediente, intervalos e dias fechados
- KPIs: atendimentos hoje / na semana, receita prevista, ticket médio, ocupação
- Lista de próximos atendimentos; detalhes com link de WhatsApp e cancelamento
- Eventos pessoais do Google Agenda aparecem como “bloqueados” e tiram o horário da oferta

## Conectando ao Google Agenda

1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto e ative a **Google Calendar API**.
2. Configure a **tela de consentimento OAuth** (tipo *Externo*, em modo de teste) e adicione seu e-mail como usuário de teste.
3. Em *Credenciais*, crie um **ID do cliente OAuth → Aplicativo da Web** com a origem JavaScript autorizada `http://localhost:5173`.
4. Crie uma **chave de API** (recomendado: restringir à Calendar API e ao referenciador `http://localhost:5173/*`).
5. Preencha `GOOGLE_CLIENT_ID` e `GOOGLE_API_KEY` em [`js/config.js`](js/config.js) e recarregue.
6. Clique em **Conectar Google Agenda** no topo.

Cada profissional tem um `calendarId` em [`js/data.js`](js/data.js). Por padrão todos usam `primary`
(a agenda principal da conta conectada). Para separar, crie uma agenda por profissional no Google
e cole o ID dela (Configurações da agenda → *Integrar agenda* → ID da agenda).

### Como a integração funciona

| Ação | Chamada |
|---|---|
| Login | Google Identity Services — `initTokenClient` (escopo `calendar.events`) |
| Disponibilidade / painel | `events.list` (com `singleEvents: true`) |
| Agendar | `events.insert` — com cor por categoria, lembretes, convite ao cliente e `extendedProperties.private` com os dados do atendimento |
| Cancelar | `events.delete` (notifica o convidado) |

Eventos criados pelo app são marcados com `extendedProperties.private.app = "navalha-tinta"`;
qualquer outro evento da agenda é tratado como bloqueio de horário.

## Estrutura

```
index.html               casca da página
css/styles.css           todo o visual (tema escuro, responsivo)
js/config.js             credenciais e parâmetros
js/data.js               profissionais, serviços, horários
js/google-calendar.js    adaptador OAuth + Calendar API v3
js/calendar-service.js   camada única: Google ou demo (localStorage)
js/app.js                interface (wizard, painel, modais)
js/utils.js, icons.js    utilitários e ícones SVG
server.js                servidor estático sem dependências
```

## Limitações do protótipo (próximos passos)

- O login OAuth é do **profissional/estúdio**, feito no navegador. Em produção, o cliente final
  não deve logar com a conta do estúdio: o ideal é um **backend** (Node/Express, Firebase Functions…)
  guardando o *refresh token* do estúdio (ou usando uma *service account* com a agenda compartilhada)
  e expondo endpoints `GET /disponibilidade` e `POST /agendamentos` para a página pública.
- Catálogo de serviços e profissionais está fixo em `data.js` — próximo passo é um CRUD no painel.
- Sinal/pagamento (Pix) para tatuagem e lembretes por WhatsApp.
