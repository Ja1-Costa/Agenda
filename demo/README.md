# Demonstração no Cloudflare

Os dois aplicativos da branch `redesign/teuritmo`, com dados fictícios, em um endereço público. **Não é o produto em uso real.**

| Aplicativo | Caminho |
|---|---|
| Cliente | `/cliente/` |
| Gestão | `/gestao/` |

O Cloudflare entrega só arquivos. O servidor e o banco rodam dentro do navegador de quem abre: cada aparelho tem os próprios dados, e um agendamento feito no Cliente não aparece na Gestão. O WhatsApp mostra a mensagem sem enviar, e não há Google nem backup.

## Configuração do Worker `agenda`

| Campo | Valor |
|---|---|
| Branch de produção | `demo/cloudflare` |
| Diretório raiz | `/demo` |
| Comando de build | `npm run build` |
| Comando de deploy | `npx wrangler deploy` |

Cada envio para `demo/cloudflare` publica de novo. Para trazer uma versão nova das telas: `git merge origin/redesign/teuritmo` nesta branch e `git push`.

Para testar aqui: `cd demo && npm install && npm run dev`.

## Arquivos

`build.mjs` monta tudo. `shims/` troca as partes do Node por equivalentes do navegador. `host.js` sobe o servidor na página, e `bridge.js` leva até ele os pedidos das telas.
