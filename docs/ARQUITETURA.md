# Arquitetura

Um processo Node, um banco SQLite e dois aplicativos no navegador. Sem framework e sem dependências de execução.

```
Navegador do cliente ──► empresa.dominio        ┐
                                                ├─► Node (server/) ─► SQLite (um arquivo)
Navegador da equipe  ──► admin-empresa.dominio  ┘        │
                                                         └─► Google (login e agenda), sempre fora das transações
```

| Parte | Arquivos | Papel |
|---|---|---|
| Entrada HTTP | `index.js`, `ratelimit.js`, `validate.js`, `log.js` | Rotas, origem, limites, validação, identificador da requisição |
| Identidade | `oauth.js`, `auth.js`, `staff-auth.js`, `sessions.js`, `permissions.js`, `totp.js` | Login Google, sessões separadas de cliente e equipe, papéis, duas etapas |
| Agenda | `booking.js`, `schedule.js`, `waitlist.js` | Reserva, confirmação, remarcação, bloqueio, lista de espera |
| Google Agenda | `google.js`, `sync.js`, `alerts.js` | Chamadas, fila persistente, situação por atendimento, conflitos e alertas |
| CRM | `clients.js`, `recurrence.js`, `contact-rules.js`, `crm.js` | Cadastro, retorno por serviço, carência, contatos |
| Gestão | `catalog.js`, `stats.js`, `setup.js`, `media.js`, `audit.js` | Cadastros, indicadores, configuração inicial, imagens, auditoria |
| Dados | `db.js`, `migrate.js`, `migrations.js`, `vault.js`, `keys.js` | Banco, migrações, cifra |
| Recuperação | `backup.js`, `backup-check.js`, `restore-guard.js`, `restored.js`, `reconcile.js`, `manual-backup.js` | Backup, conferência, troca segura, sessões, avisos, comparação com o Google |

## Decisões

### Um estabelecimento por instância

- **Problema:** dados de um estabelecimento nunca podem aparecer em outro.
- **Decisão:** cada estabelecimento tem o próprio processo, banco, chaves e endereços. Não há seletor de estabelecimento em nenhuma requisição.
- **Por quê:** um erro em uma consulta não atravessa bancos diferentes. Backup, restauração e encerramento também são individuais.
- **Impacto:** cada novo cliente é uma instalação (poucos minutos com o systemd). Não existe painel central do SaaS nem administrador da plataforma com acesso aos dados.
- **Limite:** passa a valer a pena rever com dezenas de estabelecimentos.

### A trava de horário fica no banco

- **Problema:** duas pessoas não podem ficar com o mesmo horário.
- **Decisão:** cada 15 minutos de cada profissional é uma linha com chave única (`slot_units`). Reserva, agendamento, bloqueio e remarcação ocupam essas linhas na mesma transação exclusiva.
- **Impacto:** não há caminho alternativo; o que passa por fora da regra esbarra na chave única. Sobrevive a reinício.

### A agenda interna é a fonte principal

- **Problema:** o Google pode falhar, e não há transação em comum com ele.
- **Decisão:** o agendamento é gravado primeiro e o evento vai para uma fila no banco. Se o Google não responde, o cliente agenda do mesmo jeito; os compromissos externos já conhecidos continuam bloqueando; e a gestão recebe um alerta. Nada é cancelado ou remarcado sozinho.
- **Limite:** um compromisso criado no Google durante a falha só aparece quando ele volta, como alerta de conflito.

### A carência é do servidor

- **Problema:** esconder um botão não impede insistência.
- **Decisão:** uma única função (`contact-rules.js`) decide, dentro da transação que grava, para todas as telas, papéis e motivos. Ver [regras do CRM](CRM.md).

### Segredos com versão de chave

- **Decisão:** tokens do Google e chaves de duas etapas são cifrados com AES-256-GCM e guardam a identificação da chave. Trocar a chave é informar a nova e a anterior: a conversão acontece ao iniciar.
- **Impacto:** com a chave errada, a produção não inicia, em vez de perder os vínculos em silêncio. Tokens de sessão continuam guardados só como hash.

### Um banco restaurado não traz de volta quem já saiu

- **Problema:** sair apagava a sessão só no banco. Um backup anterior a trazia de volta, e o cookie antigo voltava a funcionar.
- **Decisão:** cada entrada, saída ou revogação aumenta um contador, no banco e em um arquivo ao lado que não faz parte do backup. Ao iniciar, um banco atrás do arquivo perde todas as sessões. Além disso, o backup não leva sessões e a restauração as apaga.
- **Impacto:** vale para qualquer caminho, inclusive copiar o arquivo à mão. Na primeira subida desta versão, todos entram de novo uma vez.

### Restaurar é trabalho de servidor, não um botão

- **Problema:** um botão no painel criaria, na internet, o comando mais perigoso do sistema.
- **Decisão:** só pela linha de comando, com o usuário do servidor, um proprietário identificado e a empresa conferida. O painel mostra a situação e gera backups.
- **Impacto:** o proprietário precisa de quem cuida do servidor para restaurar.
