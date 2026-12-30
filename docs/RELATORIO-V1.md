# Relatório da V1.0 (1.0.0-rc.1)

> Este é o relatório da primeira candidata. O da segunda, com a estabilização da restauração, está em [RELATORIO-V1-RC2.md](RELATORIO-V1-RC2.md).

Base: `versao-comercial` (8e8b02d). Branch: `estabilizacao-v1`.

## Resumo

O pedido citava a `painel-crm`. Ela é a origem da `versao-comercial`, que já tinha criptografia, fila de sincronização e retorno por serviço, e atende **um estabelecimento por instância**. Por decisão do proprietário, a V1.0 parte da `versao-comercial`.

**Antes:** funcional, mas com backup manual sem cifra, carência que só avisava, falha do Google mostrada como um número e nenhum aviso de conflito externo.
**Depois:** recuperação testada, segredos com troca de chave, carência garantida no servidor, alertas que permanecem até alguém decidir, e diagnóstico por requisição.

## Linha de base

| | `painel-crm` | `versao-comercial` | V1.0 |
|---|---|---|---|
| Testes do servidor | 39 de 40 | 191 de 191 | **250 de 250** |

## Problemas e correções

| Nível | Problema | Solução | Arquivos | Testes |
|---|---|---|---|---|
| P0 | Backup sem rotina, retenção, cifra nem registro | Cópia consistente em uso, conferida, cifrada, com retenção, segunda cópia, registro e aviso no painel | `backup.js` | `backup` |
| P0 | Restauração trocava a base parada sem pedir confirmação | `--to` para ambiente isolado; `--replace` explícito, com o servidor parado | `backup.js` | `backup` |
| P0 | Chave de cifra sem versão nem troca; chave errada passava em silêncio | Identificação da chave, conversão ao iniciar, produção recusa a chave errada | `keys.js`, `vault.js` | `vault` |
| P0 | Atrás da Cloudflare, todos os visitantes dividiriam o mesmo limite | `TRUST_PROXY=cloudflare` | `ratelimit.js`, `config.js` | `isolation` |
| P0 | Isolamento não comprovado | Dois estabelecimentos no ar, com identificadores e sessões de um usados contra o outro | — | `isolation` |
| P0 | Banco antigo com vários estabelecimentos escolhia um em silêncio | Recusa com explicação | `db.js` | `observability` |
| P1 | Carência só avisava e podia ser zerada | Mínimo de 7 dias, para todos, conferido na transação que grava | `contact-rules.js`, `crm.js`, `waitlist.js` | `contacts` |
| P1 | Dois operadores podiam abordar a mesma pessoa | Contato em andamento; resultado obrigatório antes do próximo | `contact-rules.js`, `contact.js` | `contacts` |
| P1 | WhatsApp abria antes de o servidor conferir | O link só é entregue depois da nova conferência | `crm.js`, `contact.js` | `contacts`, navegador |
| P1 | Falha do Google era só um número | Situação por atendimento, alertas persistentes, nova tentativa, ciência | `alerts.js`, `sync.js`, `home.js` | `alerts`, navegador |
| P1 | Compromisso externo posterior não era percebido | Conferência após o envio e a cada 10 minutos | `alerts.js` | `alerts` |
| P1 | Com o Google fora do ar, o cliente não agendava | A agenda interna é a fonte principal; o que já se conhecia continua bloqueando | `booking.js`, `google.js` | `alerts`, `integrity` |
| P2 | Várias oportunidades do mesmo cliente não apareciam juntas | Uma linha por pessoa, com os outros serviços atrasados | `crm.js` | `recurrence`, `indicators` |
| P2 | Diagnóstico sem ligação entre resposta e log | Identificador por requisição, eventos de segurança, verificação de saúde que testa escrita | `log.js`, `index.js` | `observability` |

### Revisão adversarial

Um revisor independente tentou burlar as regras novas e reproduziu **17 defeitos** nelas, 6 graves. Todos foram corrigidos e têm teste; os principais foram confirmados falhando no código anterior. Os mais importantes:

- trocar o telefone, juntar ou refazer o cadastro liberava a carência e a recusa;
- um contato antigo podia ser reaberto, rendendo uma segunda mensagem;
- restaurar com o banco apagado e o diário antigo presente corrompia o resultado;
- a retenção de um estabelecimento podia apagar cópias de outro na mesma pasta;
- quem trabalha em dois estabelecimentos podia ser marcado duas vezes, sem aviso.

## Testes

| Verificação | Tipo | Resultado |
|---|---|---|
| Servidor | Automatizado | 250 executados, 250 aprovados, 0 reprovados, 0 ignorados |
| Concorrência | Automatizado | 20 e 50 pessoas no mesmo horário: 1 agendamento em cada; 50 tentativas parcialmente sobrepostas: nenhuma sobreposição |
| Navegador | Chromium real, dados de demonstração | 8 tamanhos, de 320 a 1920 px, nos dois temas: sem problemas |
| Ciclo completo | Chromium real, **Google simulado** | Do banco vazio ao CRM, com queda do Google e conflito, em 390 e 1280 px: sem problemas |
| Migração | Bancos gerados pelo código de 4 versões anteriores | Nenhum registro perdido, relações íntegras |
| Instalação | Exemplo do guia, em modo produção | Subida, backup cifrado, conferência, restauração isolada e troca |
| **Google real** | Serviço externo | **Não executado: faltam credenciais** |
| **Celulares físicos** | Aparelho real | **Não executado** |

O tamanho 1440 × 900 pedido foi incluído. A verificação automática de contraste e toque não é certificação de acessibilidade.

### Testes antigos alterados

Nenhum foi removido sem substituto. Mudaram porque a regra mudou:

| Teste | Antes | Agora |
|---|---|---|
| `integrity`: Google sem resposta | O cliente não agendava | Agenda, e a gestão é avisada |
| `integrity`: insistir com o Google fora do ar | A reserva não era prorrogada | Google lento não perde nem prorroga a reserva |
| `google-calendar`: Google fora do ar | Nada era oferecido como livre | O conhecido bloqueia; o resto continua |
| `crm`: segundo contato no mesmo dia | Aceito, com aviso | Recusado pela carência |
| `crm`: número que recusou, em outro cadastro | Aviso | Bloqueio |
| `backup`: restaurar sobre um banco | Direto | Exige `--replace` |

O teste de lista de espera citado no pedido foi separado em dois, em `contacts`: cliente em carência (inclusive para proprietário e gerente) e cliente elegível, do aviso ao link rastreável e à trava.

## Comparativo

| | Antes | Depois |
|---|---|---|
| Arquitetura | Boa; decisões não registradas | Igual, documentada |
| Segurança | Boa; sem troca de chave nem IP real atrás da Cloudflare | Corrigido, com isolamento comprovado |
| Integridade da agenda | Forte | Igual, testada com mais carga e com queda do servidor |
| CRM | Retorno correto; insistência possível | Carência garantida pelo servidor |
| Confiabilidade | Fila existia; problemas pouco visíveis | Alertas, conflitos e recuperação testados |
| Testabilidade | 191 testes | 250, e o ciclo completo com falha do Google |
| Prontidão | Faltava rotina de operação | Falta validar com o Google real |

## Limitações

- Um compromisso criado no Google no segundo da confirmação, ou durante uma falha, só aparece depois, como alerta.
- A carência depende de a equipe registrar o resultado com honestidade. O sistema não lê conversas.
- Quem troca um serviço por outro parecido pode aparecer como atrasado no antigo.
- Cada estabelecimento é uma instalação; não há painel central do SaaS.
- O backup diário pode perder até 24 horas em caso de perda total. Aumente a frequência se for preciso.

## Pendências externas

| O que falta | Quem | Como |
|---|---|---|
| Credenciais do Google Cloud | Proprietário | [GOOGLE.md](GOOGLE.md#passo-a-passo-no-google-cloud) |
| Dez conferências com contas reais | Proprietário e um colaborador | [GOOGLE.md](GOOGLE.md#conferência-com-uma-conta-real) |
| Servidor, domínio e Cloudflare | Proprietário | [HOSPEDAGEM.md](HOSPEDAGEM.md) |
| Cofre para as duas chaves e destino externo das cópias | Proprietário | [OPERACAO.md](OPERACAO.md#backup) |
| Teste em um Android e um iPhone | Proprietário | [HOMOLOGACAO.md](HOMOLOGACAO.md) |

## Parecer

**GO para iniciar a homologação controlada com um estabelecimento piloto.**

| Critério | Situação |
|---|---|
| Nenhum P0 ou P1 impeditivo conhecido em aberto | Atendido |
| Testes obrigatórios passando | 250 de 250 |
| Backup e restauração comprovados | Atendido |
| Trava preservada | Atendido, com até 50 simultâneos |
| Isolamento validado | Atendido |
| Credenciais protegidas | Atendido |
| Carência impossível de ignorar | Atendido, inclusive por chamadas diretas |
| Alertas funcionais | Atendido, com Google simulado |
| Hospedagem e recuperação documentadas | Atendido |
| Dados fictícios proibidos em produção | Atendido |
| Roteiro com Google real | Preparado, **não executado** |

**Este GO não aprova a implantação definitiva.** O login depende só do Google, e ele nunca foi testado com uma conta real. A homologação começa pelas dez conferências com contas reais. Até elas passarem, não abra o sistema para clientes de verdade.
