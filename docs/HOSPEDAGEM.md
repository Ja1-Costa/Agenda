# Hospedagem

Cada estabelecimento é uma instância: um processo Node, um arquivo `.env` e um banco SQLite. Um servidor pequeno comporta várias, cada uma em uma porta.

```
agenda.com.br                        página do produto (fora deste repositório)
barbearia.agenda.com.br              cliente
admin.barbearia.agenda.com.br        administrador (/admin/) e colaborador (/equipe/)
```

## DNS

| Tipo | Nome | Valor |
|---|---|---|
| A | `*.agenda.com.br` | IP do servidor |
| A | `admin.barbearia.agenda.com.br` | IP do servidor |

O curinga cobre um nível só, por isso `admin.barbearia` precisa do próprio registro. Se preferir usar só o curinga, defina `ADMIN_URL=https://admin-barbearia.agenda.com.br`.

## Primeira instalação

Requer Node 22.13+ e disco persistente. Hospedagem "serverless" ou com disco temporário **perde o banco**.

```bash
sudo useradd --system --create-home --home-dir /srv/agenda agenda
sudo -u agenda git clone https://github.com/Ja1-Costa/Agenda.git /srv/agenda/app
sudo install -d -o agenda -m 700 /var/lib/agenda /etc/agenda
```

`/etc/agenda/barbearia.env` (permissão 600):

```ini
NODE_ENV=production
PORT=5201
PUBLIC_URL=https://barbearia.agenda.com.br
ADMIN_URL=https://admin.barbearia.agenda.com.br
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
OWNER_EMAILS=dono@exemplo.com
ESTABLISHMENT_NAME=Barbearia Exemplo
TOKEN_ENCRYPTION_KEY=   # openssl rand -hex 32
TRUST_PROXY=true
DB_FILE=/var/lib/agenda/barbearia.db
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
sudo systemctl enable --now agenda@barbearia
curl -s localhost:5201/healthz     # {"ok":true}
```

## HTTPS

Com o [Caddy](https://caddyserver.com), os certificados são automáticos:

```
barbearia.agenda.com.br, admin.barbearia.agenda.com.br {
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
| `ag_oauth_*` | Uma tentativa de login | `/auth/google` | Lax | Minutos |

O endereço administrativo é organização, não segurança: cada rota confere sessão e permissão no servidor.

## Produção recusa configuração insegura

O servidor não inicia com `NODE_ENV=production` se faltar HTTPS, credenciais do Google ou chave de cifra, ou se `DEMO_MODE=true`. Bancos de demonstração também não abrem no modo real, nem o contrário.

## Backup e atualização

```bash
sqlite3 /var/lib/agenda/barbearia.db ".backup '/backup/barbearia-$(date +%F).db'"
```

Guarde a `TOKEN_ENCRYPTION_KEY` em outro lugar. Para atualizar: `git pull` e `systemctl restart agenda@barbearia`. Migrações rodam ao iniciar e antes salvam uma cópia `.antes-da-v*.bak` ao lado do banco. Bancos de versões antigas tinham tokens do Google sem cifra, então **essa cópia ainda os contém**: apague-a depois de conferir a atualização.
