# TeuRitmo no Cloudflare

O produto completo, com um servidor e um banco só para os dois aplicativos. O que se cadastra na Gestão aparece no Agendamento na hora.

| Aplicativo | Endereço |
|---|---|
| Agendamento | `https://barber-shop.jaovitorccosta.workers.dev/` |
| Gestão | `https://barber-shop.jaovitorccosta.workers.dev/admin/` |

## Como funciona

As telas são arquivos estáticos. Todo o resto vai para um **objeto durável**, que guarda o banco SQLite e atende um pedido por vez. É isso que mantém a trava contra dois agendamentos no mesmo horário.

O servidor é o mesmo de `server/`. `build.mjs` só troca o que é do Node por equivalentes, em `shims/`: banco, arquivos, relógio no fuso certo e tarefas periódicas.

## Configuração do Worker `barber-shop`

| Campo | Valor |
|---|---|
| Branch | `test-server1` |
| Diretório raiz | `/cloudflare` |
| Comando de build | `npm run build` |
| Comando de deploy | `npx wrangler deploy` |

Variáveis comuns ficam em `wrangler.jsonc`. Dois **segredos** ficam só no Cloudflare:

- `TOKEN_ENCRYPTION_KEY`: 32 ou mais caracteres aleatórios. Não troque sem guardar a anterior.
- `FIRST_ACCESS_CODE`: abre o primeiro acesso do proprietário em `/admin/?acesso=CÓDIGO`. Vale uma vez.

## Senhas

- **Proprietário:** define a própria senha pelo link de primeiro acesso.
- **Equipe:** o proprietário gera o link em *Permissões* ou na ficha do colaborador, e a pessoa cria a senha dela. Vale 7 dias e uma vez.
- **Cliente:** cria a conta com e-mail e senha. O e-mail não é verificado, então ele nunca dá acesso a um cadastro que já existia.
- **Proprietário esqueceu a senha:** troque `FIRST_ACCESS_CODE` por outro valor e use o link com o código novo. A senha antiga e as sessões caem.

## Login com Google (opcional)

1. Siga [o passo a passo do Google](../docs/GOOGLE.md#passo-a-passo-no-google-cloud), com a URI `https://barber-shop.jaovitorccosta.workers.dev/auth/google/callback`.
2. No Worker `barber-shop`, em *Variáveis e segredos*, crie `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`, os dois do tipo **Segredo**. Variável de texto criada no painel some na próxima publicação.
3. Salve e publique. O login por senha continua valendo.

O proprietário `Ja1` entra só com senha, porque o usuário dele não é um e-mail.

## Backup em planilha

Em *Configurações › Backup*, o proprietário baixa os dados na hora ou programa (todo dia, semana ou mês). O Worker acorda a cada 15 minutos (`triggers.crons`), então o programado sai mesmo sem ninguém no site, em até 15 minutos depois da hora escolhida.

## Voltar no tempo

O Cloudflare guarda as mudanças do objeto durável dos últimos 30 dias (*point-in-time recovery*). O comando de backup e restauração do produto (`npm run backup`) não se aplica aqui, e a volta no tempo ainda **não foi ensaiada**.

## Limites

- Plano gratuito: 100 mil gravações e 5 milhões de leituras por dia, 5 GB. Passando disso, o sistema para até a virada do dia (UTC).
- Sem Google configurado, não há login com Google nem Google Agenda.

## Testar aqui

`npm install && npm test`: repete o mesmo uso no servidor original e no ambiente do Cloudflare, e exige respostas iguais.
