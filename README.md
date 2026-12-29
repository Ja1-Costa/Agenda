# Agenda: agendamento, painel da equipe e CRM de recorrência

Plataforma para barbearias e estúdios de tatuagem. Tem três interfaces sobre o mesmo backend:

| Interface | Produção | Desenvolvimento local |
|---|---|---|
| **Site público** (consumidores) | `<estabelecimento>.SEU-DOMINIO` | `http://localhost:5173` ou `http://<slug>.localhost:5173` |
| **Painel da equipe** | `painel.SEU-DOMINIO` | `http://localhost:5173/painel` |
| **Plataforma SaaS** | `plataforma.SEU-DOMINIO` | `http://localhost:5173/plataforma` |

Node.js puro + SQLite embutido (`node:sqlite`): **nenhuma dependência para rodar**. O Playwright é
usado só na validação visual (`npm run test:ui`), como dependência de desenvolvimento.

## Rodando

Requer **Node 22.13+**.

```bash
npm start          # servidor em http://localhost:5173
npm test           # 40 testes: trava de horários, segurança, isolamento, recorrência, CRM, migrations
npm run test:ui    # Playwright em 6 resoluções, com capturas em test-results/ui/
```

O `npm run test:ui` precisa do Playwright, que é a única dependência de desenvolvimento: rode
`npm install` e `npx playwright install chromium` antes. Ele cobre:
- 320×568, 360×800, 390×844, 430×932, 768×1024 e 1440×900;
- os fluxos de agendar, remarcar e cancelar no site;
- no painel: login, agenda, novo atendimento, ficha do cliente, CRM com WhatsApp e resultado,
  financeiro, comissões, administração e conta;
- checagem automática de rolagem horizontal, alvos de toque menores que 44 px, erros de JS, formato
  do link `wa.me` e contraste WCAG AA nos temas claro e escuro.

Algumas capturas estão em `docs/screens/`.

Sem Google configurado e fora de produção, o app sobe em **modo demonstração**, com dois
estabelecimentos fictícios e contas de teste (proprietário, gerente, recepção, profissionais,
clientes e plataforma). O banco fica em `data/agenda.db`; apague a pasta para recomeçar.
**Em produção (`NODE_ENV=production`), dados e contas fictícias são proibidos:** o servidor não sobe com `DEMO_MODE`.

## O que há em cada interface

### Site público (mobile-first)
- Navegação inferior: **Início, Agendar, Meus horários, Perfil**.
- Qualquer pessoa vê serviços, preços, profissionais e horários livres. **Reservar exige login**.
- Agendamento em 4 etapas, com barra fixa no rodapé (serviço, preço, duração, profissional e botão)
  respeitando a área segura. Dentro do fluxo, a navegação inferior sai para a barra não "pular"
  quando o teclado abre ou fecha.
- O progresso fica salvo na aba: sobrevive a recarregar, ao login com Google e à troca de app. A
  reserva temporária também é retomada se a pessoa voltar em até 5 minutos.
- **Cancelar e remarcar** em "Meus horários" (até N horas antes, configurável). A remarcação usa a
  mesma trava.
- **Lista de espera** quando o dia está cheio. Preferência de contato pelo WhatsApp no Perfil.
- Nada administrativo: sem menus do painel, financeiro, CRM ou configurações.

### Painel da equipe
- Login próprio. Desktop com menu lateral, tablet com trilho de ícones e celular com
  **Início, Agenda, Clientes, CRM, Mais**.
- **Visão geral:** atendimentos de hoje, faturamento, ocupação, próximos horários e alertas do CRM. O resto fica sob demanda.
- **Agenda:** visão diária com gesto lateral e botões explícitos para trocar o dia.
  - Celular: lista cronológica. Desktop largo: colunas por profissional.
  - Ações em bottom sheets: confirmar presença, concluir, falta, remarcar, cancelar, bloquear horário e criar atendimento.
  - Não depende de arrastar, passar o mouse nem botão direito.
- **Clientes:** cards no celular e tabela no desktop. A ficha traz histórico, métricas, consentimento,
  "não contatar", preferências e observações.
- **CRM:** indicadores, oportunidades priorizadas, contato pelo WhatsApp, acompanhamento, lista de
  espera, modelos de mensagem e regras.
- **Financeiro** (semana × semana anterior e projeção), **Comissões** e **Administração** (aparência,
  serviços e frequência esperada, profissionais e horários, equipe e permissões, segurança, auditoria).

### Plataforma SaaS
Cria estabelecimentos, convida o proprietário e suspende ou reativa estabelecimentos. **Não acessa dados de clientes.**

## Segurança

- **Sessões separadas por interface:**
  - site: cookie `nt_site`, `Path=/`, `SameSite=Lax`, 30 dias;
  - painel: cookie `nt_staff`, `Path=/api/painel`, `SameSite=Strict`, 2 h sem uso e 12 h no máximo;
  - plataforma: cookie `nt_platform`, `Path=/api/plataforma`, `SameSite=Strict`.

  Todos são `HttpOnly`, só do host (sem `Domain`) e `Secure` em HTTPS. O banco guarda só o
  **hash SHA-256** do token. Há revogação por sessão, por usuário e ao remover alguém da equipe.
- **Papéis:** administrador da plataforma (tabela própria), proprietário, gerente, recepcionista,
  profissional e consumidor. O consumidor não tem papel de equipe: login no painel sem vínculo não gera sessão.
- **Permissões checadas no backend em todas as rotas**, com o vínculo revalidado a cada requisição:
  - ninguém altera o próprio papel;
  - só é possível conceder papéis abaixo do seu;
  - `staff.manage` (convidar e definir permissões) é exclusiva do proprietário e não é delegável;
  - o profissional vê só a própria agenda e os próprios clientes;
  - a recepção não vê valores financeiros.
- **Isolamento entre estabelecimentos:** toda consulta filtra pelo estabelecimento da sessão. Recurso de outro estabelecimento responde 404.
- **O subdomínio não é a segurança:** ele só escolhe a interface. O `Host` é validado contra a lista
  permitida e hosts desconhecidos recebem 404.
- **OAuth:**
  - URIs de redirecionamento fixas, por interface;
  - `state` com nonce preso a cookie do navegador;
  - o Google não aceita curinga, então o login público usa um callback central (`PUBLIC_AUTH_HOST`)
    e devolve ao subdomínio um ticket de uso único de 60 s, que só é aceito com o nonce do cookie;
  - `next` só aceita caminhos relativos.
- **Convites** pessoais, de uso único e presos ao e-mail, válidos por 7 dias.
- **MFA (TOTP, RFC 6238)** opcional para todos; o proprietário pode exigir de proprietário e gerentes.
  Há proteção contra reutilização do código.
- **Auditoria** de logins, convites, papéis, permissões, preços, comissões, configurações,
  cancelamentos e remarcações, consentimento e sessões.
- **Proteções adicionais:**
  - limite de tentativas em login, ticket e MFA;
  - verificação de `Origin` em mutações;
  - CSP, `X-Frame-Options`, HSTS (em HTTPS) e `Referrer-Policy`.

## Trava de horários (inalterada desde a v2)

Cada profissional tem a agenda em blocos de 15 min na tabela `slot_units`, com **chave primária
`(pro_id, unit)`**. Reserva temporária (checkout do site), agendamento, **bloqueio de horário** e
**remarcação** disputam os mesmos blocos dentro de `BEGIN IMMEDIATE`. Por isso é impossível gravar
dois atendimentos sobrepostos, mesmo com requisições simultâneas. Atendimentos criados pela equipe e
a lista de espera passam pelo mesmo mecanismo: **nada é confirmado sem disponibilidade**.

## CRM de recorrência (determinístico, sem IA)

- **Intervalo habitual** = mediana dos intervalos entre atendimentos **realizados** de serviços
  recorrentes. Exemplo: 01/10, 21/10, 10/11 e 30/11 dão intervalo de 20 dias e próxima data em 20/12.
- Sem histórico suficiente (configurável, padrão 3 atendimentos), vale a **frequência esperada do serviço**.
- **Serviços esporádicos** (tatuagem, por padrão) ficam fora das regras de retorno: o cliente aparece como "Esporádico".
- **Classificação**, com tolerâncias configuráveis:
  - **inativo:** mais de max(60 dias, 3 × intervalo) sem voltar;
  - **atrasado:** passou de intervalo + tolerância (máx. entre 3 dias e 25%);
  - **próximo do retorno:** a partir de 5 dias antes da data provável;
  - **recuperado:** voltou depois de um atraso; vale por 60 dias;
  - **novo:** um único atendimento;
  - **recorrente:** os demais.
- **Oportunidades** excluem quem já tem horário marcado, quem pediu "não contatar", quem recusou, quem
  não tem autorização registrada (marketing exige consentimento, configurável) e quem foi contatado
  na carência (7 dias). **Prioridade = urgência × valor potencial.**
- **Receita potencial** = preço atual do serviço habitual (ou o ticket médio). Aparece sempre separada do faturamento.
- **Indicadores:** ativos, novos, recorrentes, retorno previsto, atrasados, inativos, recuperados, taxa
  de retorno, ticket médio, receita potencial, agendamentos via CRM e retornos após contato. Com
  filtros por profissional, serviço, período, classificação, atraso, último contato e ticket.

### WhatsApp: só links oficiais, envio manual
1. O sistema sugere a mensagem a partir de um modelo editável. Variáveis: `[primeiro_nome]`,
   `[nome]`, `[empresa]`, `[profissional]`, `[ultimo_servico]`, `[link_agendamento]`,
   `[dias_desde_ultimo]`, `[data]` e `[hora]`.
2. O operador edita e abre `https://wa.me/<E164>?text=<mensagem codificada>`, no WhatsApp Web ou no app.
3. Abrir registra só **"WhatsApp aberto"**. Ao voltar, o painel pergunta o resultado: enviei,
   aguardando, interessado, agendou, sem interesse ou não contatar. Também pede a próxima data e uma
   anotação. **Nada é marcado como enviado automaticamente.**
4. O link de agendamento na mensagem é **rastreável** (`?r=<token aleatório>`) e não carrega dados pessoais.
   - Se a pessoa reservar por ele, o agendamento fica atribuído ao contato.
   - Retornos em até N dias depois de um contato contam como "assistidos".

Não há API da Meta, automação, leitura de conversas, QR Code nem disparo em massa.

### Lista de espera
Quando um atendimento é cancelado ou remarcado, os clientes compatíveis (serviço, profissional,
período, dias e horário) aparecem em "Horários liberados". Dali a equipe avisa pelo WhatsApp (com o
horário pré-selecionado no link) ou reserva para o cliente. As duas opções passam pela trava.

## PWA (opcional)
Cada interface tem manifesto, ícones, modo standalone e atalhos. O do site usa nome e cores do estabelecimento.
Os service workers guardam em cache **só arquivos estáticos**; nenhuma resposta da API vai para o cache.
Agendar, cancelar e confirmar exigem conexão. Instalar nunca é obrigatório.

## Conectando ao Google

1. No Google Cloud, ative a **Google Calendar API** e configure a tela de consentimento OAuth (escopo `calendar.events`).
2. Crie um **ID do cliente OAuth (Aplicativo da Web)** com estes URIs de redirecionamento:
   - `https://entrar.SEU-DOMINIO/auth/google/callback` (site, central)
   - `https://painel.SEU-DOMINIO/api/painel/auth/google/callback`
   - `https://plataforma.SEU-DOMINIO/api/plataforma/auth/google/callback`
   - Local: `http://localhost:5173/auth/google/callback`, `http://localhost:5173/api/painel/auth/google/callback` e `http://localhost:5173/api/plataforma/auth/google/callback`
3. Copie `.env.example` para `.env` e preencha.
4. Na plataforma, crie o estabelecimento e envie o convite ao proprietário. Ele convida a equipe pelo painel.

## Migrations

`server/migrations.js` guarda migrations versionadas em `schema_migrations`.
- A **migration 2** converte um banco da v2 sem perder dados: cria o estabelecimento, transforma os
  papéis em vínculos, cadastra os clientes a partir dos agendamentos (deduplicando por telefone
  normalizado) e marca os atendimentos passados como realizados.
- As sessões antigas são invalidadas, então todos entram de novo.
- Coberto por `test/migration.test.js`.

## Estrutura

```
server/
  index.js         rotas das três interfaces, arquivos estáticos, cabeçalhos de segurança
  tenancy.js       host → interface/estabelecimento (lista permitida)
  sessions.js      sessões separadas, hash de token, expiração e revogação
  auth.js          login do site (callback central + ticket)
  staff-auth.js    login da equipe, convites, MFA, sessões
  platform.js      administração da plataforma
  permissions.js   papéis e permissões
  team.js          convites, papéis e permissões da equipe
  audit.js · ratelimit.js · totp.js
  booking.js       disponibilidade, trava, agendamentos, agenda operacional, bloqueios
  clients.js       central de clientes e deduplicação
  recurrence.js    motor de recorrência (funções puras)
  crm.js           indicadores, oportunidades, contatos, modelos, links rastreáveis
  whatsapp.js      links wa.me e modelos · phone.js normalização E.164
  waitlist.js      lista de espera e horários liberados
  stats.js         financeiro e projeção · admin.js configurações e catálogo
  migrations.js · db.js · seed.js (só demonstração) · defaults.js
public/
  index.html, sw.js, site/       site público
  painel/                        painel da equipe (index.html, app.js, views/, sw.js)
  plataforma/                    plataforma SaaS
  shared/                        estilos, componentes (bottom sheet, toasts), API, utilitários
test/                            node --test (backend) · ui/ui.e2e.cjs (Playwright)
```

## Próximos passos sugeridos
- Criptografar refresh tokens e segredos TOTP no banco; backup de `data/agenda.db`.
- Domínio próprio por estabelecimento (o campo existe; falta automatizar o certificado).
- Lembretes de confirmação em lote, sempre manuais, um a um.
