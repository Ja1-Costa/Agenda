# Configuração do Google

O login e o Google Agenda são autorizações separadas. O cliente entra com nome e e-mail; conectar a agenda é uma escolha posterior, no Perfil.

| | Login | Google Agenda (opcional) |
|---|---|---|
| Escopos | `openid`, `email`, `profile` | `https://www.googleapis.com/auth/calendar.events` |
| Quando | Ao entrar | Botão "Conectar" no Perfil (cliente) ou em Minha conta e Integrações (Gestão) |
| Se recusar | Não entra, e a tela explica | Continua usando tudo; só não há evento na agenda |

## Passo a passo no Google Cloud

1. Em https://console.cloud.google.com, crie um projeto.
2. **APIs e serviços › Biblioteca**: ative a **Google Calendar API**.
3. **Tela de permissão OAuth**: tipo **Externo**, nome do app, e-mail de suporte e domínio autorizado (`agenda.com.br`).
4. Em **Escopos**, adicione os quatro da tabela acima.
5. **Credenciais › Criar credenciais › ID do cliente OAuth › Aplicativo da Web**, com estas **URIs de redirecionamento autorizadas**:

| Ambiente | URIs |
|---|---|
| Local | `http://localhost:5173/auth/google/callback` |
| Produção | `https://empresa.agenda.com.br/auth/google/callback` e `https://admin-empresa.agenda.com.br/auth/google/callback` |

   A URI precisa ser idêntica: protocolo, domínio, porta e sem barra no final. As URIs exatas aparecem na Gestão, em **Integrações**, e no terminal ao iniciar o servidor. "Origens JavaScript" pode ficar vazio.
6. Copie ID e chave secreta para `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.
7. Coloque o e-mail Google do proprietário em `OWNER_EMAILS` e reinicie.

## Modo "Em teste" e publicação

- **Em teste**: só entram os e-mails listados em "Usuários de teste" (até 100), e a conexão com a agenda vence em 7 dias.
- **Em produção**: qualquer conta Google entra. O escopo do Google Agenda é sensível: até o Google verificar o app, quem conectar a agenda vê um aviso de "app não verificado". O login simples não depende dessa verificação.

## O que cada mensagem significa

| Situação | O que acontece |
|---|---|
| `redirect_uri_mismatch` (tela do Google) | A URI cadastrada difere da usada. Compare com a que o servidor imprime ao iniciar |
| "Login cancelado" | A pessoa recusou ou fechou a tela do Google. Basta tentar de novo |
| `access_denied` / app em teste (tela do Google) | O e-mail não está nos usuários de teste |
| "Esta conta Google não tem acesso à área da equipe" | O e-mail não foi liberado em Permissões nem na ficha do colaborador |
| Google Agenda "Com problema" no Perfil | A pessoa revogou o acesso ou a autorização venceu. Os horários continuam valendo; basta tocar em Reconectar |

## Quando o Google Agenda falha

A agenda interna é a fonte principal. Uma falha nunca cancela, remarca nem impede um agendamento.

| Situação no atendimento | O que o sistema faz | O que a Gestão vê |
|---|---|---|
| **Enviando** | O evento está na fila | — |
| **No Google Agenda** | Sincronizado | — |
| **Nova tentativa marcada** | Repete em 30 s, 2 min, 10 min, 1 h e 6 h, sem duplicar o evento | Alerta "aguardando sincronização" |
| **Não chegou** | Parou de tentar | Alerta, com *Tentar agora* |
| **Aguardando reconexão** | Guarda a operação até a pessoa reconectar | Alerta "Google Agenda desconectado" |
| **Possível conflito** | Achou um compromisso externo no mesmo período | Alerta para manter, remarcar ou cancelar |

- Os alertas ficam no Início, com contador no menu, até a situação se resolver ou alguém dar ciência. Se ela mudar, voltam.
- Profissional e cliente são sincronizados separadamente. Só a agenda do profissional gera alerta; a do cliente aparece no detalhe do atendimento.
- A fila fica no banco e continua depois de um reinício. Uma tentativa antiga não recria o que foi cancelado ou remarcado.
- Compromissos externos são consultados ao mostrar horários e de novo ao confirmar. Se um deles ocupa o horário escolhido, a confirmação é recusada. Com o Google fora do ar ou desconectado, valem os já conhecidos.
- Quem trabalha em dois estabelecimentos com este sistema fica protegido: o atendimento de um ocupa o horário no outro, pelo Google. Convites recusados não ocupam.
- Atendimentos marcados são comparados com o Google a cada 10 minutos (`CONFLICT_CHECK_SECONDS`).
- O sistema guarda só o início e o fim dos compromissos pessoais, nunca o título, e nunca os altera.

### Depois de restaurar um backup

Antes de enviar qualquer coisa, o sistema consulta a agenda de cada colaborador e compara pelos identificadores dos eventos:

| O que encontra | O que faz |
|---|---|
| Evento no mesmo horário | Religa ao atendimento, sem criar outro |
| Evento em outro horário | Alerta. Os dois horários ficam bloqueados até alguém decidir |
| Atendimento cujo evento foi apagado | Alerta: pode ter sido cancelado depois do backup. Não recria |
| Atendimento que nunca chegou ao Google | Segue o envio normal |
| Evento sem atendimento igual, inclusive na agenda de outro colaborador | Alerta: pode ter sido marcado ou mudado depois do backup. Não apaga, e o horário continua bloqueado |
| Agenda fora do ar ou desconectada | Alerta, e tenta de novo |

*Enviar ao Google* e *Já conferi* são decisões de quem administra a agenda. Remarcar no sistema para o horário que o Google mostra também resolve. Reconectar a agenda compara de novo, sem enviar. As agendas dos clientes não são alteradas: um atendimento recuperado não é enviado a elas.

**Limite da garantia.** Entre agendamentos do sistema, dois clientes nunca ficam com o mesmo horário: o banco impede. Com o Google não há essa garantia, porque são dois sistemas sem transação em comum. O que escapar no segundo da confirmação, ou durante uma falha, vira alerta de conflito, e quem administra remarca se for o caso.

## Conferência com uma conta real

Ainda **não foi possível validar o login de uma pessoa com o Google de verdade**, por falta de credenciais; os testes usam um servidor OAuth falso. Com o Google real, só se confirmou que o servidor alcança os endereços, lê as chaves públicas e, com um cliente inexistente, recusa a entrada e mostra a mensagem de configuração. Use duas contas Google: uma do proprietário e outra de um colaborador ou cliente. Anote data, quem testou e o resultado de cada item.

| # | O que fazer | Resultado esperado |
|---|---|---|
| 1 | Entrar como cliente e sair; recusar na tela do Google | Volta logado; na recusa, mensagem clara e sem sessão |
| 2 | Entrar em `/admin/` com o e-mail de `OWNER_EMAILS`; tentar com outro | O primeiro entra; o outro é recusado |
| 3 | Fechar e abrir o navegador; entrar no meio de um agendamento | Continua logado; volta ao mesmo horário |
| 4 | Conectar a agenda; marcar, remarcar e cancelar | Um evento só, que acompanha as mudanças e some ao cancelar |
| 5 | Criar um compromisso pessoal na agenda do colaborador | O horário some do aplicativo em até 1 minuto |
| 6 | Criar um compromisso sobre um atendimento já marcado | Alerta de conflito em até 10 minutos; nada muda sozinho |
| 7 | Remover o acesso em https://myaccount.google.com/connections e agendar | Alerta "desconectado"; ao reconectar, o evento é enviado |
| 8 | Deixar conectado por mais de 1 hora e agendar | O token é renovado sozinho |
| 9 | No celular do colaborador, ver a notificação do evento | Lembrete 60 minutos antes |
| 10 | Repetir 1 e 2 no endereço definitivo, com HTTPS e Cloudflare | Mesmo resultado |

Em modo "Em teste", a conexão com a agenda vence em 7 dias: isso é do Google, não um defeito.
