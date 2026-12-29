# Agenda

Agendamento online, gestão e CRM de retorno para barbearias e estúdios de tatuagem. Funciona no navegador, no celular e no computador, sem instalar nada.

| Cliente | Administrador | Colaborador |
|---|---|---|
| ![](docs/screens/cliente-inicio.png) | ![](docs/screens/admin-inicio.png) | ![](docs/screens/colaborador-proximos.png) |

## Começar

Requer Node 22.13 ou mais novo. Não há dependências para instalar.

```bash
npm run demo     # dados fictícios, login sem senha
```

- Cliente: http://localhost:5173
- Administrador: http://localhost:5173/admin/
- Colaborador: http://localhost:5173/equipe/

Para uso real, copie `.env.example` para `.env`, preencha e rode `npm start`. Veja [Google](docs/GOOGLE.md), [hospedagem](docs/HOSPEDAGEM.md) e o [roteiro de demonstração](docs/DEMONSTRACAO.md).

## Quem vê o quê

| Perfil | Área | Acesso |
|---|---|---|
| Cliente | `/` | Serviços, agendamento, próprios horários e perfil |
| Proprietário | `/admin/` | Tudo, inclusive liberar acessos |
| Gerente | `/admin/` | Tudo, menos liberar acessos |
| Recepção | `/admin/` | Agenda, clientes e CRM, sem totais financeiros |
| Colaborador | `/equipe/` | A própria agenda, histórico e comissões |

A permissão é conferida no servidor em cada rota (`server/permissions.js`).

## Regras que o sistema garante

- **Um horário, uma pessoa.** Cada 15 minutos de um profissional é uma linha com chave única no banco, ocupada em transação exclusiva. Vale para reserva, agendamento e bloqueio.
- **Preço combinado.** O valor é fixado ao reservar. Se mudar antes da confirmação, o cliente é avisado e decide.
- **Realizado não é previsto.** Só atendimento marcado como *Realizado* vira faturamento. Horário passado sem baixa aparece à parte, fora dos dois.
- **Comissão congelada.** Percentual e valor são gravados na conclusão; mudar a regra depois não altera o passado.
- **Retorno sem adivinhação.** A frequência é a mediana dos intervalos entre visitas realizadas. Com pouco histórico, usa o prazo do serviço e avisa. Serviço sem prazo, como tatuagem, não gera cobrança de retorno.
- **WhatsApp manual.** O sistema só abre `wa.me` com o texto editável. Não envia, não lê e não marca como enviado sozinho.
- **Demonstração isolada.** Só liga com `DEMO_MODE=true`, usa outro banco e é recusada em produção.

## Estrutura

```
server/            API e regras (Node + SQLite embutido)
  index.js         rotas, cabeçalhos de segurança, erros
  booking.js       reserva, trava, agenda da equipe
  oauth.js google.js sessions.js staff-auth.js    login e sessões
  sync.js          fila do Google Agenda
  recurrence.js crm.js whatsapp.js                retorno e contato
  stats.js         dashboard, financeiro, comissões
  catalog.js media.js                             cadastros e imagens
  migrations.js    esquema versionado
public/
  shared/          design system: tokens.css (cores, espaços, tipografia), ui.css, ui.js
  site/ admin/ equipe/                            um aplicativo por área
test/              backend; test/ui: navegador
demo/              simulação que roda inteira no navegador
docs/
```

**Mudar o visual:** `public/shared/tokens.css` concentra medidas, tipografia e cores neutras; a cor da marca vem do cadastro e o contraste do texto é ajustado em `brand.js`. O administrador altera nome, logotipo, cor, fotos e textos, nunca o layout.

## Testes

```bash
npm test                                   # backend
npm i && npx playwright install chromium   # uma vez
npm run test:ui                            # 320 a 1920 px e o primeiro dia de um estabelecimento novo
```

O teste de interface percorre os fluxos das três áreas conferindo o conteúdo e, em cada tela, rolagem horizontal, texto cortado, área de toque, contraste, janelas maiores que a tela e erros no console. Capturas em `test-results/ui/`.

## Limitações

- O login com Google foi testado com um servidor OAuth falso, não com o Google real.
- Um estabelecimento por instância; não há painel central para vários.
- Não envia mensagens nem lembretes sozinho.
- Produtos são só vitrine: sem venda, estoque ou pagamento.
- O modo instalado (PWA) não funciona sem internet, de propósito: não se confirma horário offline.
