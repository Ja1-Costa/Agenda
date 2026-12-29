# Agenda

Plataforma de agendamento e gestão para qualquer estabelecimento que presta serviços com hora marcada. São dois aplicativos no navegador, sobre a mesma API e o mesmo banco:

| Agendamento, para os clientes | Gestão, para a equipe |
|---|---|
| ![](docs/screens/agendamento-inicio.png) | ![](docs/screens/gestao-inicio.png) |

Categorias, serviços, produtos, preços, colaboradores, nome, logotipo, cor e textos são cadastrados pelo próprio estabelecimento, na Gestão. O sistema não traz nada pronto de um segmento.

## Começar

Requer Node 22.13 ou mais novo. Não há dependências para instalar.

Para **uso real ou homologação**, copie `.env.example` para `.env`, preencha e rode `npm start`. O banco começa vazio e a Gestão mostra os primeiros passos.

- Agendamento: http://localhost:5173
- Gestão: http://localhost:5173/admin/

Para **apresentar com dados fictícios**, sem Google e sem senha, rode `npm run demo`. A demonstração usa outro banco e não liga em produção.

Guias: [Google](docs/GOOGLE.md), [hospedagem e homologação](docs/HOSPEDAGEM.md), [roteiro de apresentação](docs/DEMONSTRACAO.md).

## Agendamento

Início, Agendar, Meus horários e Perfil. O cliente vê serviços, preços, profissionais e horários sem se identificar; o login só aparece para confirmar. São quatro passos: serviço, profissional (ou qualquer disponível), data e horário, confirmação.

## Gestão

No computador, menu lateral. No celular, Início, Agenda, CRM e Mais. O menu mostra só o que a pessoa pode usar, e o servidor confere de novo em cada chamada (`server/permissions.js`).

| Perfil | Acesso |
|---|---|
| Proprietário | Tudo, inclusive permissões |
| Gerente | Tudo, menos permissões |
| Recepção | Agenda, clientes e CRM, sem valores totais |
| Colaborador | A própria agenda, o próprio histórico e as próprias comissões |

## Regras que o sistema garante

- **Um horário, uma pessoa.** Cada 15 minutos de um profissional é uma linha com chave única no banco, ocupada em transação exclusiva.
- **Preço combinado.** O valor é fixado ao reservar. Se mudar antes, o cliente é avisado e decide.
- **Realizado não é previsto.** Só atendimento marcado como *Realizado* vira faturamento.
- **Comissão congelada.** Percentual e valor são gravados na conclusão; mudar a regra depois não altera o passado.
- **Retorno sem adivinhação.** A frequência é a mediana dos intervalos entre atendimentos realizados. Com pouco histórico, vale o intervalo do serviço. Serviço sem intervalo não gera cobrança de retorno.
- **WhatsApp manual.** O sistema abre `wa.me` com o texto editável. Não envia nem marca como enviado sozinho.

## Estrutura

```
server/            API e regras (Node + SQLite embutido)
public/
  site/            aplicativo de Agendamento
  admin/           aplicativo de Gestão
  shared/          design system: tokens.css, ui.css, ui.js, ícones e fonte
test/              servidor; test/ui: navegador
docs/
```

**Visual:** `public/shared/tokens.css` concentra medidas, tipografia e cores neutras; a cor da empresa vem do cadastro e o contraste do texto é ajustado em `brand.js`. O administrador muda a marca, nunca a estrutura.

## Testes

```bash
npm test                                   # servidor
npm i && npx playwright install chromium   # uma vez
npm run test:ui                            # navegador
```

`test:ui` percorre os dois aplicativos em 320, 360, 390, 430, 768, 1280 e 1920 px, conferindo conteúdo, rolagem horizontal, texto cortado, área de toque, contraste e erros no console. Depois roda o ciclo completo de um estabelecimento novo, em celular e computador: banco vazio, cadastros e identidade pela interface, agendamento do cliente, conclusão, financeiro e CRM.

## Limitações

- O login com uma conta Google real ainda não foi validado: faltam as credenciais (`docs/GOOGLE.md`).
- Um estabelecimento por instância.
- Não envia mensagens nem lembretes sozinho.
- Produtos são vitrine: sem venda, estoque ou pagamento.
- Instalado no celular, não funciona sem internet, de propósito: não se confirma horário offline.
