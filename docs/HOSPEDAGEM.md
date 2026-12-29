# Hospedagem

Cada estabelecimento é uma instância: um processo Node, um arquivo `.env` e um banco SQLite. Um servidor pequeno comporta várias, cada uma em uma porta.

```
agenda.com.br                        página do produto (fora deste repositório)
empresa.agenda.com.br                aplicativo de Agendamento
admin.empresa.agenda.com.br          aplicativo de Gestão
```

## DNS

| Tipo | Nome | Valor |
|---|---|---|
| A | `*.agenda.com.br` | IP do servidor |
| A | `admin.empresa.agenda.com.br` | IP do servidor |

O curinga cobre um nível só, por isso `admin.empresa` precisa do próprio registro. Se preferir usar só o curinga, defina `ADMIN_URL=https://admin-empresa.agenda.com.br`.

## Primeira instalação

Requer Node 22.13+ e disco persistente. Hospedagem "serverless" ou com disco temporário **perde o banco**.

```bash
sudo useradd --system --create-home --home-dir /srv/agenda agenda
sudo -u agenda git clone --branch versao-comercial https://github.com/Ja1-Costa/Agenda.git /srv/agenda/app
sudo install -d -o agenda -m 700 /var/lib/agenda /etc/agenda
```

`/etc/agenda/empresa.env` (permissão 600):

```ini
NODE_ENV=production
PORT=5201
PUBLIC_URL=https://empresa.agenda.com.br
ADMIN_URL=https://admin.empresa.agenda.com.br
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
OWNER_EMAILS=dono@exemplo.com
ESTABLISHMENT_NAME=Empresa Exemplo
TOKEN_ENCRYPTION_KEY=   # openssl rand -hex 32
TRUST_PROXY=true
DB_FILE=/var/lib/agenda/empresa.db
```

`/etc/systemd/system/agenda@.service`:

```ini
[Unit]
Description=Agenda (%i)
After=network-online.target

[Service]
User=agenda
WorkingDirectory=/srv/agenda/app
EnvironmentFile=/etc/agenda/%i.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=on-failure
ProtectSystem=strict
ReadWritePaths=/var/lib/agenda

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now agenda@empresa
curl -s localhost:5201/healthz     # {"ok":true}
```

## Homologação

Homologue num ambiente igual ao de produção, não na demonstração: mesma instalação, em um endereço como `homologacao.agenda.com.br`, com banco próprio e `NODE_ENV=production`. No Google Cloud, deixe o app "Em teste" e liste os e-mails de quem vai homologar. Siga o [checklist de homologação](HOMOLOGACAO.md).

## HTTPS

Com o [Caddy](https://caddyserver.com), os certificados são automáticos:

```
empresa.agenda.com.br, admin.empresa.agenda.com.br {
    reverse_proxy 127.0.0.1:5201
}
```

O proxy precisa repassar o `Host` original (o Caddy já faz) e a porta da aplicação deve ficar fechada para a internet: com `TRUST_PROXY=true`, o servidor confia no IP informado pelo proxy. No nginx, use `proxy_set_header Host $host`, `X-Forwarded-For $remote_addr` e `proxy_buffering off`.

## Cookies

Todos são HttpOnly, Secure em HTTPS e sem `Domain`, então um subdomínio não recebe o cookie do outro.

| Cookie | Uso | Caminho | SameSite | Validade |
|---|---|---|---|---|
| `ag_site` | Cliente | `/` | Lax | 30 dias |
| `ag_staff` | Equipe | `/api/staff` | Strict | 14 dias, ou 3 sem uso |
| `ag_oauth_*` | Uma tentativa de login | `/auth` | Lax | Minutos |

O endereço administrativo é organização, não segurança: cada rota confere sessão e permissão no servidor.

## Produção recusa configuração insegura

O servidor não inicia com `NODE_ENV=production` se faltar HTTPS, credenciais do Google ou chave de cifra, ou se `DEMO_MODE=true`. Bancos de demonstração também não abrem no modo real, nem o contrário, então contas fictícias não chegam à produção. Erros internos aparecem para o usuário como uma mensagem genérica; o detalhe fica no log (`journalctl -u agenda@empresa`).

## Backup e restauração

Um arquivo contém tudo: cadastros, agendamentos, configurações, logotipo e fotos.

```bash
cd /srv/agenda/app
sudo -u agenda npm run backup -- /var/lib/agenda/backups/empresa-$(date +%F).db --db /var/lib/agenda/empresa.db
```

Pode rodar com o servidor ligado. A cópia é aberta e conferida antes de ser dada como boa; se falhar, o comando termina com erro. Não copie o `.db` com `cp`: com o servidor ligado, parte dos dados está no arquivo `-wal`.

Todo dia às 3h (`sudo crontab -u agenda -e`):

```
0 3 * * * cd /srv/agenda/app && npm run --silent backup -- /var/lib/agenda/backups/empresa-$(date +\%F).db --db /var/lib/agenda/empresa.db
```

Leve as cópias para **outra máquina** e guarde a `TOKEN_ENCRYPTION_KEY` separada delas. Sem a chave, o restante é recuperado, mas cada pessoa precisa reconectar o Google Agenda e refazer a verificação em duas etapas.

Para restaurar:

```bash
sudo systemctl stop agenda@empresa
sudo -u agenda npm run restore -- /var/lib/agenda/backups/empresa-2027-01-10.db --db /var/lib/agenda/empresa.db
sudo systemctl start agenda@empresa
```

O comando recusa arquivo danificado, recusa rodar com o servidor ligado e guarda o banco atual ao lado (`.antes-da-restauracao-…`). O que foi feito depois do backup não volta. Teste uma restauração antes de abrir ao público e de tempos em tempos.

**Queda de energia ou do processo:** o que o sistema respondeu como confirmado já está em disco. Ao iniciar, o SQLite se recupera sozinho e o systemd religa o serviço.

## Atualização

```bash
sudo -u agenda npm run backup -- --db /var/lib/agenda/empresa.db
sudo -u agenda git pull
sudo systemctl restart agenda@empresa
```

Migrações rodam ao iniciar e antes salvam uma cópia `.antes-da-v*.bak` ao lado do banco. Para voltar atrás, restaure o backup **e** a versão anterior do código. Bancos de versões antigas tinham tokens do Google sem cifra, então **essa cópia ainda os contém**: apague-a depois de conferir a atualização.
