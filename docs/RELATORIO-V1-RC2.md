# Relatório da V1.0 (1.0.0-rc.2)

Estabilização de sessões, backup, restauração e conferência com o Google. Partiu da rc.1 (878b0b8), na mesma branch, `estabilizacao-v1`.

## Causas raízes e correções

| # | Problema | Causa raiz | Correção | Arquivos |
|---|---|---|---|---|
| 1 | Sessão encerrada voltava a valer depois de restaurar | Sair apagava a linha só no banco. O backup a trazia de volta, e nada fora dele registrava a saída | Contador de sessões no banco e em um arquivo ao lado, fora do backup: um banco mais antigo perde todas. O backup não leva sessões, e a restauração as apaga | `restore-guard.js`, `sessions.js`, `backup.js` |
| 2 | Backups incoerentes eram aprovados (9 de 9 na reprodução) | A conferência olhava só o arquivo e as chaves entre tabelas | Conferência do sentido dos dados, da estrutura esperada em cada versão e da atualização ensaiada em cópia | `backup-check.js`, `migrate.js` |
| 3 | Falha de backup pouco visível e sem ação | O aviso só existia em produção, sem botão | Aviso único, com o último backup válido e *Gerar novo backup*. Sai só com um backup bem-sucedido | `manual-backup.js`, `home.js`, `settings.js` |
| 4 | Restauração sem autorização, sem conferir a empresa e com instante sem banco | O comando confiava em quem o executava, e a troca eram duas operações | Usuário do servidor, proprietário ativo, empresa e chave conferidos; trava exclusiva; troca em uma operação, anotada e reversível | `backup.js`, `restore-guard.js` |
| 5 | Recusa de contato, carência e acesso retirado depois do backup se perdiam | A restauração trocava tudo pelo passado | Essas decisões são levadas do banco que sai para o que entra | `backup.js`, `contact-rules.js` |
| 6 | Depois de restaurar, a fila podia desfazer mudanças feitas no Google | Operações antigas voltavam com o backup | A fila é descartada e o Google é comparado antes de qualquer envio; diferenças esperam decisão | `reconcile.js`, `alerts.js`, `google.js`, `sync.js` |
| 7 | Valores do período perdido pareciam definitivos | Nada indicava a restauração | Aviso no Início e período "a conferir" no Financeiro. Nenhum lançamento é refeito | `restored.js`, `finance.js` |

### Revisão adversarial

Um revisor independente reproduziu **15 defeitos** na primeira versão destas correções, 5 graves. Todos foram corrigidos. Os mais importantes:

- a restauração podia rodar com o servidor no ar, se um segundo servidor tivesse tentado iniciar;
- reconectar a agenda enviava ao Google antes da decisão sobre as divergências;
- um atendimento que mudou de profissional ou de dia depois do backup sumia sem aviso, e o horário aparecia livre;
- remarcar para o horário mostrado no Google, a saída sugerida pelo próprio alerta, era recusado;
- com o banco atual ainda na versão anterior, as recusas não eram mantidas.

Ao corrigir o primeiro, um teste novo mostrou que a trava do servidor se soltava sozinha, porque o Node recolhia o objeto da memória. Também foi corrigido.

## Testes

| Verificação | Resultado |
|---|---|
| Servidor | 268 executados, 268 aprovados, 0 ignorados (eram 250) |
| Provas de que os testes detectam | 9 dos cenários novos falham no código anterior à revisão |
| Navegador, 8 tamanhos, claro e escuro | 556 telas, sem problemas |
| Ciclo completo, 390 e 1280 px | Do banco vazio até falha de backup, novo backup pelo painel, restauração e nova entrada: sem problemas |
| Backup real gerado pela rc.1, cifrado | Conferido e restaurado na rc.2 |
| Bancos de 4 versões anteriores | Atualizados e aprovados na conferência nova, sem perda |
| Disputa pela trava | 544 restaurações concorrentes em 20 s: nenhuma falha, banco íntegro |
| Conferência de 100 mil agendamentos | Menos de 1 segundo |
| **Google real, celulares físicos e servidor definitivo** | **Não testados** |

### Cenários pedidos

| Grupo | Onde |
|---|---|
| Sessão encerrada ou expirada no backup, token antigo, nova entrada, usuário não autorizado, isolamento entre empresas | `test/restore.test.js`, `test/isolation.test.js` |
| Backup válido, corrompido, incoerente (28 defeitos), de outra empresa, falha automática, último válido preservado, geração manual, falha e queda em cada etapa, reversão, simultâneas | `test/restore.test.js`, `test/backup.test.js` |
| Evento já existente, alterado, sem par, integração fora do ar, várias consultas sem duplicar | `test/restore.test.js` |
| Recusa preservada e bloqueio por chamada direta | `test/restore.test.js`, `test/contacts.test.js` |

Testes antigos de restauração passaram a informar o proprietário e a entrar de novo depois, porque a regra mudou. Um deles exigia que a sessão continuasse valendo: hoje exige o contrário.

## Decisões

- **Restaurar continua sendo um comando no servidor.** Um botão no painel poria na internet a operação mais perigosa do sistema. O controle de acesso real é o usuário do servidor; o e-mail do proprietário registra quem autorizou, e não substitui a senha.
- **O que é dúvida vai para uma pessoa.** Nada é criado, movido ou apagado no Google por causa de uma restauração.

## Limitações assumidas

- Divergências financeiras do período perdido são tratadas fora do sistema.
- Compromissos criados no Google sem o sistema saber podem gerar conflito. A administração remarca, e a conversa com o cliente segue as permissões do CRM.
- Se o banco anterior não puder ser lido, recusas e acessos posteriores ao backup precisam ser conferidos à mão. O sistema avisa.
- Atendimento recuperado não é reenviado à agenda Google do cliente.
- O backup diário pode perder até 24 horas em caso de perda total.

## Riscos residuais

| Risco | Situação |
|---|---|
| Login e agenda com Google real nunca testados | **Impede o uso com clientes até as [dez conferências](GOOGLE.md#conferência-com-uma-conta-real)** |
| Quem tem a senha do servidor pode tudo | Inerente. Restrinja o acesso e use chaves SSH |
| Banco copiado à mão, sem o comando | As sessões caem e o painel avisa, mas acessos retirados voltam |
| Discos de rede sem travas confiáveis | O banco precisa estar em disco local |

## Parecer

| Critério | Situação |
|---|---|
| Testes obrigatórios passando | 268 de 268 |
| Nenhuma sessão reativada | Atendido, inclusive com token antigo e cópia manual |
| Backups inconsistentes rejeitados | Atendido, 28 defeitos |
| Último backup válido protegido | Atendido |
| Falhas de recuperação tratadas | Atendido, com falha e queda em cada etapa |
| Sem regressões | Atendido na suíte e no navegador |

**GO para a homologação controlada; ainda não para clientes reais.** A versão atende aos critérios desta etapa. O piloto em produção começa depois que as dez conferências com contas Google reais passarem e uma troca completa de banco for ensaiada no servidor definitivo.
