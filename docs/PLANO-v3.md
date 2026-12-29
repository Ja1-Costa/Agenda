# Plano v3: painel administrativo, segurança e CRM de recorrência

## Ponto de partida (v2)

- Um único servidor Node (`server/`) com SQLite embutido, sem dependências.
- Um único front (`public/`) que mistura o site do cliente com o painel e a administração. A aba
  aparece ou some conforme o papel do usuário.
- Uma única sessão por cookie `sid` para todo mundo. O papel (`client`, `professional`, `admin`)
  fica na tabela `users`.
- Um estabelecimento só: profissionais, serviços, agendamentos e configurações não têm dono.
- Trava de horários: tabela `slot_units` com chave primária `(pro_id, unit)`. É a peça central e
  continua intacta.
- Integração Google Agenda no servidor (refresh token no banco), painel com projeção, comissões e
  personalização visual.

## O que muda (incremental, mesmo backend)

### Etapa 1: separação das interfaces e segurança
1. **Estabelecimentos (multi-tenant).** Nova tabela `establishments`. Todas as tabelas de negócio
   ganham `establishment_id`, preenchido por *migration* para os dados existentes. Toda consulta
   passa a filtrar pelo estabelecimento da requisição ou da sessão.
2. **Três superfícies, um backend.**
   - Site público: `<slug>.DOMINIO` (local: `localhost:5173` ou `<slug>.localhost:5173`).
   - Painel: `painel.DOMINIO` (local: `/painel`).
   - Plataforma SaaS: `plataforma.DOMINIO` (local: `/plataforma`).
   O `Host` é validado contra uma lista permitida. Hosts desconhecidos recebem 404, o que evita ataques
   via cabeçalho Host. O subdomínio só escolhe a interface: a permissão é checada no backend em toda rota.
3. **Sessões separadas**, com tokens guardados como hash SHA-256:
   - pública: cookie `nt_site`, `Path=/`, 30 dias;
   - equipe: cookie `nt_staff`, `Path=/api/painel`, `SameSite=Strict`, 12 h no máximo e 2 h sem uso;
   - plataforma: cookie `nt_platform`, `Path=/api/plataforma`, `SameSite=Strict`.
   Todos os cookies são `HttpOnly`, só do host (sem `Domain`) e `Secure` em HTTPS. Revogação por
   sessão, por usuário e ao remover um membro.
4. **Papéis e permissões.** Tabela `memberships` (estabelecimento × usuário × papel ×
   permissões extras). Papéis: proprietário, gerente, recepcionista e profissional. O consumidor não tem
   papel: tem sessão pública e cadastro de cliente. Administradores da plataforma ficam em
   `platform_admins`, separados.
   Regras: ninguém altera o próprio papel; só é possível conceder papéis abaixo do seu; só o proprietário
   convida e define permissões; a permissão `staff.manage` não pode ser delegada.
5. **Convites** com token de uso único (hash no banco, 7 dias), presos ao e-mail convidado.
6. **Login do painel** reaproveita o OAuth Google, com callback próprio no host do painel. Quem não é
   membro não ganha sessão.
   **Login público em vários subdomínios:** o Google não aceita curinga em URIs de redirecionamento.
   Por isso o callback é central (`PUBLIC_AUTH_HOST`) e devolve um *ticket* de uso único e 60 s para o
   subdomínio, que então grava o próprio cookie.
7. **MFA (TOTP, RFC 6238)** implementado com `node:crypto`. Opcional para todos e obrigatório para
   proprietário e gerente quando o estabelecimento ativa a opção. Proteção contra replay do mesmo código.
8. **Auditoria.** A tabela `audit_log` registra logins, convites, papéis, permissões, preços, comissões,
   configurações, cancelamentos e reagendamentos feitos pela equipe, mudanças de consentimento e
   revogação de sessões.
9. **Limite de tentativas** em login, ticket e MFA.

### Etapa 2: clientes e agenda operacional
1. **Tabela `clients`** por estabelecimento, com telefone normalizado em E.164 e índice único
   `(establishment_id, phone_e164)`. Também guarda vínculo opcional com a conta Google do consumidor,
   consentimento de contato (`granted`, `unknown`, `denied`), "não contatar", preferências e
   observações internas.
2. **Normalização de telefone BR:** remove o prefixo de operadora e o 0 inicial, acrescenta o 9 em
   celulares antigos de 8 dígitos e o código 55.
3. **Agendamentos** ganham `client_id`, origem (`site`, `telefone`, `presencial`, `painel`), status
   (`confirmed`, `completed`, `no_show`, `cancelled`), confirmação do cliente, histórico de
   reagendamento e atribuição comercial.
4. **Agenda operacional:** visão diária, criação rápida, confirmar, concluir, falta, bloquear horário,
   cancelar e reagendar.
   - O bloqueio usa a mesma tabela `slot_units` (novo tipo `block`).
   - O reagendamento é atômico: insere os blocos novos e remove os antigos numa transação.
5. **Reagendamento pelo cliente** em "Meus horários", usando a mesma trava (hold → confirmação).

### Etapa 3: motor de recorrência e CRM
1. **`server/recurrence.js`**, puro e determinístico:
   - mediana dos intervalos entre atendimentos realizados de serviços recorrentes;
   - sem histórico suficiente, usa a frequência esperada do serviço habitual;
   - próxima data provável e dias de atraso;
   - classificação: novo, recorrente, próximo do retorno, atrasado, inativo e recuperado. Clientes só
     de serviços esporádicos (tatuagem) ficam como "esporádico", fora da recuperação.
   As tolerâncias são configuráveis por estabelecimento.
2. **Oportunidades:** exclui quem tem agendamento futuro, quem pediu "não contatar", quem não deu
   consentimento e quem foi contatado há pouco (carência configurável). A prioridade combina atraso
   relativo e valor.
3. **Indicadores do CRM:** ativos, novos, recorrentes, retorno previsto, atrasados, inativos,
   recuperados, taxa de retorno, ticket médio, receita potencial (separada do faturamento) e
   agendamentos atribuídos a contatos. Com filtros.
4. **WhatsApp manual:** só links `https://wa.me/<E164>?text=<codificado>`. Mensagem sugerida a partir
   de modelos editáveis, revisada antes de abrir.
   - Abrir o WhatsApp registra só "WhatsApp aberto"; o operador confirma o envio manualmente.
   - O link de agendamento rastreável (`?r=<token aleatório>`) não carrega dados pessoais.
5. **Acompanhamento:** histórico de interações com responsável, motivo, modelo, status, próxima data
   e resultado. Mede retornos atribuídos (pelo link) e assistidos (até N dias após o contato).
6. **Lista de espera:** quando há um cancelamento, aponta os candidatos compatíveis. O contato é
   individual e o link pré-seleciona o horário. A reserva sempre passa pela trava, nada é confirmado
   automaticamente.

### Etapa 4: mobile-first e PWA
1. **Site:** navegação inferior (Início, Agendar, Meus horários, Perfil), barra fixa com
   serviço, profissional, preço e botão, área segura, progresso preservado.
2. **Painel:** lateral no desktop e navegação inferior no celular (Início, Agenda, Clientes, CRM,
   Mais). Agenda diária com gesto lateral, bottom sheets para ações e cards no lugar de tabelas.
3. **PWA:** manifesto por interface (o do site usa nome e cores do estabelecimento), ícones, atalhos e
   service worker.
   - O service worker guarda em cache só os arquivos estáticos, nunca respostas da API.
   - Agendar exige conexão.
4. **Validação com Playwright** em 320×568, 360×800, 390×844, 430×932, 768×1024 e 1440×900:
   - capturas de tela dos fluxos principais;
   - checagem automática de rolagem horizontal e áreas de toque menores que 44 px.

## Fora do escopo desta etapa (de propósito)
- API oficial do WhatsApp Business, envios automáticos e qualquer IA.
- Pagamentos e sinal.
- Domínio próprio por estabelecimento (o campo existe, mas o certificado e o DNS ficam para a operação).
