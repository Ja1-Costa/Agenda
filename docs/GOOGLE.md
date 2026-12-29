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
| Produção | `https://empresa.agenda.com.br/auth/google/callback` e `https://admin.empresa.agenda.com.br/auth/google/callback` |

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
| "Esta conta Google não tem acesso à área da equipe" | O e-mail não foi liberado em Configurações › Permissões nem na ficha do colaborador |
| Google Agenda "Com problema" no Perfil | A pessoa revogou o acesso ou a autorização venceu. Os horários continuam valendo; basta tocar em Reconectar |

Falhas do Google Agenda nunca cancelam uma reserva: o envio entra numa fila e tenta de novo em 30 s, 2 min, 10 min, 1 h e 6 h.

## Conferência com uma conta real

Ainda **não foi possível validar o login de uma pessoa com o Google de verdade**, por falta de credenciais; os testes usam um servidor OAuth falso. Com o Google real, só se confirmou que o servidor alcança os endereços, lê as chaves públicas e, com um cliente inexistente, recusa a entrada e mostra a mensagem de configuração. Ao configurar, confira:

1. Entrar e sair como cliente; recusar na tela do Google e ver a mensagem.
2. Entrar em `/admin/` com o e-mail de `OWNER_EMAILS`; tentar com outro e-mail e ser recusado.
3. Conectar a agenda, marcar, remarcar e cancelar, observando o evento.
4. Remover o acesso em https://myaccount.google.com/connections e ver o aviso de reconexão.
