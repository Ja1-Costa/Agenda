# Hospedagem

Cada estabelecimento é uma instância: um processo Node, um arquivo `.env` e um banco SQLite. Um servidor pequeno comporta várias, cada uma em uma porta.

```
agenda.com.br                        página do produto (fora deste repositório)
empresa.agenda.com.br                aplicativo de Agendamento
admin-empresa.agenda.com.br          aplicativo de Gestão
```

## Que hospedagem serve

Precisa de **processo sempre ligado e disco persistente**: um servidor virtual comum (1 vCPU e 1 GB bastam para começar), com Node 22.13+.

**Não serve:** hospedagem estática (Cloudflare Pages, GitHub Pages) nem funções sob demanda (Workers, Vercel, Lambda). Nelas não há processo contínuo nem disco: o banco se perderia. Em plataformas de contêiner, só com volume persistente e **uma única réplica**. A pasta do banco precisa estar em disco local, não em NFS.

## DNS e Cloudflare

| Tipo | Nome | Valor | Proxy |
|---|---|---|---|
| A | `empresa.agenda.com.br` | IP do servidor | Ligado |
| A | `admin-empresa.agenda.com.br` | IP do servidor | Ligado |

**Use `admin-empresa`, e não `admin.empresa`, com o proxy da Cloudflare.** O certificado gratuito dela cobre só um nível (`*.agenda.com.br`). `admin.empresa.agenda.com.br` exige o certificado avançado, pago, ou o proxy desligado nesse nome.

Na Cloudflare:

1. **SSL/TLS: Full (strict)**. Nunca *Flexible*.
2. Não crie regra de cache para `/api/`, `/auth/` ou `/admin/`. O padrão já respeita os cabeçalhos do sistema.
3. **Feche a porta 443 do servidor para quem não for a Cloudflare** (firewall com as faixas de https://www.cloudflare.com/ips/), ou use o Cloudflare Tunnel, que dispensa porta aberta.
4. Na instância, `TRUST_PROXY=cloudflare`. O sistema passa a usar o IP real do visitante nos limites de tentativas. Sem o passo 3, qualquer um poderia falsificar esse IP.

Sem a Cloudflare, use `TRUST_PROXY=true` com um proxy só (Caddy ou nginx).

## Primeira instalação

Requer Node 22.13+ e disco persistente. Hospedagem "serverless" ou com disco temporário **perde o banco**.

```bash
sudo useradd --system --create-home --home-dir /srv/agenda agenda
sudo -u agenda git clone --branch estabilizacao-v1 https://github.com/Ja1-Costa/Agenda.git /srv/agenda/app
sudo install -d -o agenda -m 700 /var/lib/agenda /etc/agenda
```

`/etc/agenda/empresa.env` (permissão 600):

```ini
NODE_ENV=production
PORT=5201
PUBLIC_URL=https://empresa.agenda.com.br
ADMIN_URL=https://admin-empresa.agenda.com.br
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
OWNER_EMAILS=dono@exemplo.com
ESTABLISHMENT_NAME="Empresa Exemplo"
# Duas chaves diferentes, cada uma com: openssl rand -hex 32
TOKEN_ENCRYPTION_KEY=
BACKUP_ENCRYPTION_KEY=
# Só com o Caddy ou o nginx na frente, sem a Cloudflare: true
TRUST_PROXY=cloudflare
DB_FILE=/var/lib/agenda/empresa.db
BACKUP_DIR=/var/lib/agenda/backups/empresa
```

Comentários só em linhas próprias: na mesma linha, fariam parte do valor.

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

## Ambientes

| | Desenvolvimento | Homologação | Produção |
|---|---|---|---|
| `NODE_ENV` | `development` | `production` | `production` |
| Endereço | `localhost` | `homologacao.agenda.com.br` | `empresa.agenda.com.br` |
| Banco, chaves e credencial Google | Próprios | Próprios | Próprios |
| Dados fictícios | `npm run demo` | Nunca | Nunca |

**Homologue num ambiente igual ao de produção**, não na demonstração. No Google Cloud, deixe o app "Em teste" e liste os e-mails de quem vai homologar. Siga o [checklist de homologação](HOMOLOGACAO.md).

## HTTPS

Com o [Caddy](https://caddyserver.com), os certificados são automáticos:

```
empresa.agenda.com.br, admin-empresa.agenda.com.br {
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

## Backup automático

`/etc/systemd/system/agenda-backup@.service`:

```ini
[Unit]
Description=Backup da Agenda (%i)

[Service]
Type=oneshot
User=agenda
UMask=0077
WorkingDirectory=/srv/agenda/app
EnvironmentFile=/etc/agenda/%i.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/backup.js backup
```

`/etc/systemd/system/agenda-backup@.timer`:

```ini
[Timer]
OnCalendar=*-*-* 03:00
Persistent=true
RandomizedDelaySec=10m

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl enable --now agenda-backup@empresa.timer
sudo systemctl start agenda-backup@empresa && journalctl -u agenda-backup@empresa -n 5
```

Leve as cópias para fora da máquina: `BACKUP_MIRROR_DIR` em uma pasta montada, ou `rclone copy` para um armazenamento de objetos. Elas já saem cifradas. Restauração, troca de chaves, atualização, logs e recuperação estão em [Operação](OPERACAO.md).
