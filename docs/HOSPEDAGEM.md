# Hospedagem

Cada estabelecimento é uma instância: um processo Node, um arquivo `.env` e um banco SQLite. Um servidor pequeno comporta várias, cada uma em uma porta.

```
agenda.com.br                        página do produto (fora deste repositório)
empresa.agenda.com.br              aplicativo de Agendamento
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
sudo -u agenda git clone https://github.com/Ja1-Costa/Agenda.git /srv/agenda/app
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

Homologue num ambiente igual ao de produção, não na demonstração: mesma instalação, em um endereço como `homologacao.agenda.com.br`, com banco próprio e `NODE_ENV=production`. No Google Cloud, deixe o app "Em teste" e liste os e-mails de quem vai homologar. Roteiro: cadastrar tudo pela Gestão a partir do banco vazio, mudar a identidade, agendar como cliente em outro aparelho, concluir o atendimento e conferir financeiro e CRM.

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

O servidor não inicia com `NODE_ENV=production` se faltar HTTPS, credenciais do Google ou chave de cifra, ou se `DEMO_MODE=true`. Bancos de demonstração também não abrem no modo real, nem o contrário.

## Backup e atualização

```bash
sqlite3 /var/lib/agenda/empresa.db ".backup '/backup/empresa-$(date +%F).db'"
```

Guarde a `TOKEN_ENCRYPTION_KEY` em outro lugar. Para atualizar: `git pull` e `systemctl restart agenda@empresa`. Migrações rodam ao iniciar e antes salvam uma cópia `.antes-da-v*.bak` ao lado do banco. Bancos de versões antigas tinham tokens do Google sem cifra, então **essa cópia ainda os contém**: apague-a depois de conferir a atualização.
