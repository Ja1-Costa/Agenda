# Operação

Exemplos para a instância `empresa`, instalada como em [Hospedagem](HOSPEDAGEM.md). Nos comandos manuais, carregue as variáveis dela antes:

```bash
sudo -u agenda bash -c 'set -a; . /etc/agenda/empresa.env; set +a; cd /srv/agenda/app && npm run backup'
```

## Backup

| Variável | Uso |
|---|---|
| `BACKUP_DIR` | Pasta das cópias (padrão: `backups/` ao lado do banco) |
| `BACKUP_KEEP` | Quantas manter (padrão: 14). Só apaga o que a rotina criou |
| `BACKUP_MIRROR_DIR` | Segunda cópia, em outro disco ou pasta montada, também conferida |
| `BACKUP_ENCRYPTION_KEY` | Cifra as cópias. **Use em produção**: elas têm dados de clientes. `openssl rand -hex 32` |

- `npm run backup` pode rodar com o sistema em uso. No painel, o proprietário e o gerente também geram um em *Configurações › Integrações › Backup*.
- `npm run backup:verify -- <arquivo>` confere sem alterar nada.
- **Um backup só vale depois de uma conferência completa:** arquivo, versão, tabelas e campos, proteções contra repetição, relações, empresa dona, valores e datas, atendimentos sobrepostos, e horários reservados sem atendimento ou o contrário. De versões anteriores, a atualização é ensaiada em uma cópia. O que não passa nunca ganha o nome de backup.
- **Se um backup falhar**, o último válido continua intacto e o Início mostra um aviso com o botão *Gerar novo backup*. O aviso sai quando um backup dá certo. O motivo técnico fica em `registro.log`: se falhar de novo, é por ele que se começa.
- Sessões não vão para o backup.
- O nome de cada cópia identifica o banco de origem. Instâncias diferentes podem usar a mesma pasta: a retenção de uma não toca nas cópias da outra.
- Durante a operação, um temporário aberto (`.agenda-tmp-…`) fica ao lado do banco, nunca na pasta das cópias. Precisa de espaço livre para uma cópia do banco.
- Cada operação vira uma linha em `registro.log`, na pasta das cópias. Em produção, o Início da Gestão avisa se o último backup falhou ou tem mais de 48 horas.

Agende com o systemd (em [Hospedagem](HOSPEDAGEM.md#backup-automático)). Pelo menos uma cópia precisa sair da máquina.

**Guarde as duas chaves em um cofre de senhas, fora do servidor.** Sem a `BACKUP_ENCRYPTION_KEY` a cópia não abre. Sem a `TOKEN_ENCRYPTION_KEY` tudo é recuperado, menos os vínculos com o Google Agenda e a verificação em duas etapas.

## Restauração

**Conferir em ambiente isolado** (faça todo mês; não toca no sistema em uso):

```bash
npm run restore -- /var/lib/agenda/backups/empresa-….db.enc --to /tmp/conferencia/teste.db
```

Para abrir essa cópia e olhar, inicie outra instância com `DB_FILE` apontando para ela, outra `PORT` e **sem as credenciais do Google**; com elas, a cópia tentaria enviar eventos às agendas de verdade.

**Trocar o banco da instância:**

1. `sudo systemctl stop agenda@empresa`
2. `npm run restore -- <arquivo> --replace --admin <e-mail do proprietário>`
3. `sudo systemctl start agenda@empresa` e confira `/healthz`.

Não existe restauração pelo painel nem pela internet, de propósito. O comando só funciona:

| Exigência | Por quê |
|---|---|
| Executado pelo usuário do servidor (`agenda`), nem root | É o controle de acesso real; e root deixaria arquivos que o servidor não abre |
| `--admin` de um proprietário ativo | Registra quem autorizou, no log e na auditoria. Não substitui a senha do servidor |
| Backup da mesma empresa | Compara a identificação da instância. Em um servidor novo, sem dados, pede `--empresa "<nome>"` |
| Servidor parado e nenhuma outra restauração em andamento | Uma troca por vez |
| A chave dos segredos correta | Avisa antes de trocar, e não depois |

O servidor segura uma trava (`<banco>.trava`) enquanto está no ar, e a restauração usa a mesma. Por isso as duas coisas nunca acontecem juntas, e um segundo servidor no mesmo banco não inicia. Se um processo cair, a trava se solta sozinha.

**Se algo falhar**, nada muda: a cópia é preparada e conferida à parte, a troca é uma operação só, e um erro a desfaz. Se a máquina desligar no meio, o próprio servidor volta ao estado anterior quando iniciar. O banco substituído fica ao lado, em `.antes-da-restauracao-…`.

### Depois de restaurar

- **Todos entram de novo.** Nenhuma sessão anterior vale, nem que o backup a contenha, nem que alguém copie o arquivo à mão. Copiar à mão, porém, não mantém os acessos retirados depois daquela cópia: o painel avisa para conferir as Permissões. Prefira sempre o comando. O controle fica em `<banco>.sessoes.json`, fora do banco e dos backups. Se esse arquivo sumir, as sessões também são encerradas.
- **O que as pessoas decidiram depois do backup continua valendo**, se o banco anterior ainda puder ser lido: recusas de contato, carência, acessos retirados, agendas e duas etapas. O comando lista quem continua sem acesso. Se não puder, o comando e o painel avisam para conferir. Desfazer uma restauração errada, restaurando o `.antes-da-restauracao-…`, não corta quem entrou na equipe nesse intervalo.
- **O Google Agenda é comparado antes de qualquer envio.** O que confere é religado. Diferenças viram alertas no Início, e nada é criado, mudado ou apagado sozinho.
- **Valores do período entre o backup e a restauração** aparecem no Financeiro como "a conferir". O sistema não refaz lançamentos.

## Troca de chaves

1. Gere a nova: `openssl rand -hex 32`.
2. No arquivo da instância, coloque a nova em `TOKEN_ENCRYPTION_KEY` e a anterior em `TOKEN_ENCRYPTION_KEYS_OLD`.
3. Reinicie. O log mostra `vault.rotated` com a quantidade convertida.
4. No próximo reinício, remova a anterior do arquivo, mas guarde-a enquanto existirem backups daquela época.

Para os backups é igual, com `BACKUP_ENCRYPTION_KEY` e `BACKUP_ENCRYPTION_KEYS_OLD`: cópias novas usam a nova, e as antigas continuam abrindo.

**Chave perdida:** a produção não inicia e explica por quê. Se não houver como recuperá-la, inicie uma vez com `ACCEPT_LOST_KEY=true` e remova a opção em seguida. O que não abre é apagado: cada pessoa reconecta o Google Agenda, e quem usava duas etapas entra só com o Google e a ativa de novo.

## Verificação em duas etapas perdida

Com o servidor parado e um backup feito, desligue para um e-mail:

```bash
node --disable-warning=ExperimentalWarning -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.env.DB_FILE);console.log(d.prepare('UPDATE users SET totp_enabled=0, totp_secret=NULL WHERE email=?').run(process.argv[1]).changes,'conta(s)')" pessoa@exemplo.com
```

## Atualização e migração

```bash
npm run backup && git pull && sudo systemctl restart agenda@empresa
```

As migrações rodam ao iniciar, uma transação por versão, depois de uma cópia automática (`.antes-da-v*.bak`). Se uma falhar, ela é desfeita, o servidor não sobe e o banco continua como estava: volte o código e o sistema funciona. Para desistir de uma atualização que **deu certo**, restaure o backup e volte o código.

Bancos anteriores à versão comercial tinham tokens do Google sem cifra, e a cópia automática ainda os contém: apague-a depois de conferir.

## Logs e saúde

`journalctl -u agenda@empresa -f`. Uma linha por evento. Cada resposta traz `X-Request-Id`, que aparece como `req=` no log e como código nas mensagens de erro.

| Procure por | Significa |
|---|---|
| `server.start` / `server.stop` | Início e encerramento |
| `http.error` | Erro interno; use o código informado pela pessoa |
| `google.login_failed` | Login recusado, com o motivo |
| `google.sync_failed` / `google.sync_recovered` | Envio à agenda falhou / se recuperou |
| `agenda.external_conflict` | Compromisso externo sobre um atendimento |
| `security.*` | Origem recusada, permissão negada, limite excedido, endereço desconhecido, sessões encerradas por banco mais antigo |
| `db.restore_interrupted`, `restore.*` | Restauração interrompida e desfeita; conferência com o Google |
| `db.migration*`, `vault.*`, `health.failed` | Migração, chaves, banco sem resposta |

O log não guarda tokens, cookies, telefones, nomes nem mensagens. `/healthz` responde `{"ok":true}`, ou 503 se o banco não aceitar escrita; aponte um monitor externo gratuito para ele.

## Plano de recuperação

| O que aconteceu | O que fazer | Perda possível |
|---|---|---|
| O processo caiu ou faltou energia | Nada: o systemd religa, e o que foi confirmado já estava em disco | Nenhuma |
| Google fora do ar | Nada: a fila envia quando voltar. Confira os alertas no Início | Nenhuma |
| Atualização com problema | Voltar o código; se a migração já rodou, restaurar o backup feito antes | Do backup até agora |
| Banco danificado ou apagado | Restaurar com `--replace --admin` | Desde o último backup (até 24 h na rotina diária) |
| Servidor perdido | Instalar em outra máquina, trazer a cópia externa e as chaves, restaurar, apontar o DNS | Desde a última cópia externa |
| Suspeita de acesso indevido | Trocar as chaves e o segredo do Google; encerrar sessões em Minha conta; consultar *Permissões › Registro* | — |

Atendimentos marcados depois da data do backup não existem mais no sistema. Os que estavam no Google Agenda dos profissionais aparecem como alerta no Início, e o horário continua bloqueado. Para agendar de novo aqui, apague antes o evento no Google.
