# Navalha & Tinta: agenda para barbearias e estúdios de tatuagem

Agenda online com login Google (que já vincula o Google Agenda), trava de horários contra
agendamento duplo, painel com projeção e tabela de comissões. Node.js puro + SQLite embutido:
**nenhuma dependência para instalar**.

## Rodando

Requer **Node 22.13+** (usa o `node:sqlite` nativo).

```bash
npm start         # http://localhost:5173
npm test          # testes de ponta a ponta (inclui disputa simultânea por horário)
```

Sem credenciais do Google, o app sobe com **contas de demonstração** (clientes, profissionais e gerente)
no botão "Entrar". O banco fica em `data/agenda.db` e é criado com dados fictícios, incluindo semanas
anteriores, para a projeção ter base. Apague a pasta `data/` para recomeçar.

## Como funciona

### Login e vínculo com a agenda
- **Visitante** navega à vontade: profissionais, serviços, preços e horários livres. Não precisa de conta.
- Ao clicar em **Reservar este horário**, o site pede login com Google. O mesmo consentimento OAuth
  pede o escopo `calendar.events`, então **a agenda é vinculada no login**. Depois de entrar, a pessoa volta
  com o horário ainda escolhido e o site reserva para ela.
- O login é feito no servidor (fluxo *authorization code*) e o *refresh token* fica no banco. Os eventos
  continuam sendo criados e removidos mesmo com o profissional offline.
- Papéis: e-mails em `ADMIN_EMAILS` entram como **administrador**. O e-mail Google cadastrado em
  *Administração → Equipe* transforma a conta em **profissional**, e a agenda dela passa a receber os
  atendimentos. Os demais são **clientes**.
- Ao confirmar, o servidor cria um evento na agenda do profissional (com os dados do cliente) e outro na
  agenda do cliente. Ao cancelar, remove os dois.
- Compromissos pessoais na agenda Google do profissional bloqueiam os horários do site.

### Horário nunca é agendado duas vezes
- Cada profissional tem a agenda dividida em blocos de 15 min na tabela `slot_units`, com **chave primária
  `(pro_id, unit)`**. Reservas temporárias e agendamentos confirmados ocupam os mesmos blocos.
- Quando o cliente avança para a confirmação, o servidor tenta gravar todos os blocos do serviço numa
  transação `BEGIN IMMEDIATE`. Se outra pessoa chegou antes, mesmo por milissegundos, a chave primária
  recusa a gravação e a segunda pessoa recebe "Alguém acabou de reservar esse horário". Isso vale também
  para serviços de durações diferentes que se sobrepõem.
- O horário fica **travado por `HOLD_MINUTES` (padrão 5)**, com contagem regressiva na tela. Na
  confirmação, o lock vira agendamento dentro da mesma transação. Se o tempo acabar, os blocos são liberados.
- Quem está olhando a mesma agenda vê o horário mudar na hora para "sendo reservado" e depois "ocupado",
  por Server-Sent Events.
- `npm test` dispara 7 usuários pedindo o mesmo horário ao mesmo tempo e verifica que exatamente 1 consegue.

### Painel
- Indicadores da semana comparados com a semana anterior: receita, atendimentos, ocupação, ticket médio
  e comissões.
- **Projeção da semana:** dias que já passaram contam o realizado; nos dias seguintes vale o maior entre o
  já agendado e o mesmo dia da semana anterior. O gráfico mostra agendado, projeção e semana anterior.
- Tudo é recalculado pelo servidor, e a tela atualiza sozinha quando entra um agendamento, cancelamento,
  mudança de preço ou de comissão.
- **Personalizar:** cada usuário escolhe quais blocos aparecem e em que ordem; a escolha fica salva na conta.
- O administrador vê o estúdio todo (com a semana por profissional) ou um profissional específico.
  O profissional vê só a própria agenda e a própria comissão.

### Administração
- **Aparência:** nome, monograma, textos da página inicial, tema claro ou escuro, cor de cada categoria,
  cantos e tipografia, com prévia ao vivo. Também liga ou desliga as categorias no site.
- **Serviços e preços:** nome, descrição, duração e preço, salvos ao sair do campo. Agendamentos antigos
  mantêm o preço da época.
- **Equipe:** e-mail Google de cada profissional (o vínculo), status da agenda e promoção de administradores.
- **Comissões:** percentual padrão do estúdio, percentual por profissional e exceções por serviço.
  Campo em branco herda o valor da esquerda. A tabela mostra quanto o profissional recebe em cada serviço.

## Conectando ao Google

1. No [Google Cloud Console](https://console.cloud.google.com/), crie um projeto e ative a **Google Calendar API**.
2. Configure a **tela de consentimento OAuth** e adicione o escopo `.../auth/calendar.events`. Em modo de
   teste, cadastre os e-mails que vão entrar.
3. Crie um **ID do cliente OAuth → Aplicativo da Web** com o URI de redirecionamento
   `http://localhost:5173/auth/google/callback` (ou o do seu domínio).
4. Copie `.env.example` para `.env` e preencha `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
   `ADMIN_EMAILS` e `BASE_URL`.
5. `npm start`. As contas de demonstração somem automaticamente (force com `DEMO_LOGIN=true`).

## Estrutura

```
server/
  index.js       rotas HTTP, arquivos estáticos
  config.js      variáveis de ambiente / .env
  db.js          esquema SQLite e dados iniciais
  auth.js        sessões, login Google, papéis, contas demo
  google.js      OAuth (troca e renovação de token) e Calendar API
  booking.js     disponibilidade, lock (hold), confirmação, cancelamento
  stats.js       painel: métricas, projeção, comissões
  admin.js       aparência, serviços, equipe, comissões
  events.js      Server-Sent Events
public/
  index.html, css/styles.css
  js/app.js      sessão, rotas, cabeçalho, login, tempo real
  js/views/      booking, mine, dashboard, admin
test/            testes de ponta a ponta (node --test)
```

## Antes de ir para produção
- Rodar atrás de HTTPS (o cookie de sessão vira `Secure` quando `BASE_URL` começa com `https://`).
- Criptografar os *refresh tokens* no banco e fazer backup de `data/agenda.db`.
- Publicar o app OAuth no Google (sai do modo de teste) e revisar a política de privacidade.
- Sinal ou pagamento (Pix) para tatuagem e lembretes por WhatsApp são os próximos passos naturais.
