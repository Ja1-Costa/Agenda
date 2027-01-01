# TeuRitmo

*Teu negócio. Teu ritmo.* Um produto da Ritmo Soluções Software.

Plataforma de agendamento e gestão para qualquer estabelecimento que presta serviços com hora marcada. São dois aplicativos no navegador, sobre a mesma API e o mesmo banco:

| Agendamento, para os clientes | Gestão, para a equipe |
|---|---|
| ![](docs/screens/agendamento-inicio.png) | ![](docs/screens/gestao-inicio.png) |
| ![](docs/screens/agendamento-horario-escuro.png) | ![](docs/screens/gestao-crm-escuro.png) |

Categorias, serviços, produtos, preços, colaboradores, nome, logotipo, cor e textos são cadastrados pelo próprio estabelecimento, na Gestão. O sistema não traz nada pronto de um segmento.

## Começar

Requer Node 22.13 ou mais novo. Não há dependências para instalar. **Versão 1.1.0-rc.1, com a identidade TeuRitmo**, na branch `redesign/teuritmo`. A versão anterior continua na `main`:

```bash
git clone --branch redesign/teuritmo https://github.com/Ja1-Costa/Agenda.git
```

Para **uso real ou homologação**, copie `.env.example` para `.env`, preencha e rode `npm start`. O banco começa vazio, e o Início da Gestão mostra o que falta configurar até um cliente conseguir agendar.

- Agendamento: http://localhost:5173
- Gestão: http://localhost:5173/admin/

Para **apresentar com dados fictícios**, sem Google e sem senha, rode `npm run demo`. A demonstração usa outro banco e não liga em produção.

| Guia | Para quê |
|---|---|
| [Hospedagem](docs/HOSPEDAGEM.md) | Instalar, DNS, Cloudflare, HTTPS, ambientes |
| [Google](docs/GOOGLE.md) | Credenciais, login, agenda, conferência com contas reais |
| [Operação](docs/OPERACAO.md) | Backup, restauração, chaves, atualização, logs, plano de recuperação |
| [Regras do CRM](docs/CRM.md) | Retorno, carência, contatos |
| [Financeiro por horário](docs/FINANCEIRO-HORARIOS.md) | Fórmulas do faturamento e da ocupação por faixa |
| [Proteção e dados do cliente](docs/PROTECAO.md) | Entrada sem senha, limites contra abuso, cancelamento e exclusão de dados |
| [Pedidos](docs/PEDIDOS.md) | Produtos pedidos junto com o horário |
| [Backup em planilha](docs/BACKUP-PLANILHA.md) | Baixar ou programar a cópia dos dados do estabelecimento |
| [Cloudflare](cloudflare/README.md) | Rodar no Workers, com login por senha |
| [Design System](docs/DESIGN.md) | Marca, cores, tipos e regras de uso |
| [Relatório do redesign](docs/RELATORIO-REDESIGN.md) | O que mudou, decisões, testes e limites |
| [Arquitetura](docs/ARQUITETURA.md) | Partes do sistema e decisões |
| [Homologação](docs/HOMOLOGACAO.md) | Checklist antes do piloto |
| [Relatório da V1.0](docs/RELATORIO-V1-RC2.md) | Causas, correções, testes e parecer ([rc.1](docs/RELATORIO-V1.md)) |
| [Apresentação](docs/DEMONSTRACAO.md) | Roteiro com dados fictícios |

## Agendamento

Início, Agendar, Meus horários e Perfil. O cliente vê serviços, preços, profissionais e horários sem se identificar; o login só aparece para confirmar. São quatro passos: serviço, profissional (ou qualquer disponível), data e horário, confirmação.

## Gestão

No computador, menu lateral recolhível e barra superior com busca, Agendar, alertas e tema. No celular, Início, Agenda, CRM e Mais. O menu mostra só o que a pessoa pode usar, e o servidor confere de novo em cada chamada (`server/permissions.js`).

| Perfil | Acesso |
|---|---|
| Proprietário | Tudo, inclusive permissões |
| Gerente | Tudo, menos permissões |
| Recepção | Agenda, clientes e CRM, sem valores totais |
| Colaborador | A própria agenda, o próprio histórico e as próprias comissões |

## Regras que o sistema garante

- **Um horário, uma pessoa.** Cada 15 minutos de um profissional é uma linha com chave única no banco, ocupada em transação exclusiva.
- **Conferência na confirmação.** Expediente, intervalos, ausências, bloqueios, serviço, categoria, duração e agenda Google são conferidos de novo ao confirmar. Se algo mudou, a reserva é desfeita, o horário é liberado e o cliente é avisado.
- **O combinado vale.** Preço e duração ficam gravados no agendamento. Remarcar não os altera, mesmo que o cadastro do serviço mude.
- **Telefone não é identidade.** Só a conta Google dá acesso ao histórico. Cadastros com o mesmo número aparecem para um gerente, que junta ou marca como pessoas diferentes.
- **Realizado não é previsto.** Só atendimento marcado como *Realizado* entra no financeiro e nas comissões. São valores de serviços, não de pagamentos recebidos.
- **Comissão congelada.** Percentual e valor são gravados na conclusão; mudar a regra depois não altera o passado.
- **Retorno sem adivinhação.** Cada serviço tem a própria frequência: a mediana dos intervalos entre as visitas daquele cliente àquele serviço. Com pouco histórico, vale o intervalo do cadastro, mostrado como estimativa. Serviço já marcado não gera convite.
- **Carência de 7 dias.** Depois de um contato comercial registrado, ninguém convida a mesma pessoa de novo, nem o proprietário. É por número e não tem exceção.
- **O Google não para a agenda.** Se ele falhar, o atendimento vale, a gestão é avisada e decide.
- **WhatsApp manual.** O sistema abre `wa.me` com o texto editável. Não envia nem marca como enviado sozinho.

## Aparência

Claro, escuro ou automático, em **Perfil** (Agendamento, mesmo sem login) e em **Minha conta** (Gestão). A escolha é de cada pessoa e fica no navegador, separada por aplicativo.

## Backup

```bash
npm run backup                                 # com o servidor ligado
npm run backup:verify -- caminho/copia.db      # confere sem alterar nada
npm run restore -- caminho/copia.db --to novo.db   # restaura à parte
npm run restore -- caminho/copia.db --replace --admin dono@exemplo.com   # troca o banco, com o servidor parado
```

## Estrutura

```
server/            API e regras (Node + SQLite embutido)
public/
  site/            aplicativo de Agendamento
  admin/           aplicativo de Gestão
  shared/          design system: tokens.css, ui.css, ui.js, marca, ícones e fontes
test/              servidor; test/ui: navegador
docs/
```

**Visual:** `public/shared/tokens.css` concentra medidas, tipografia e as cores dos dois temas, com nomes de função (fundo, superfície, texto, alerta). No Agendamento, a cor da empresa vem do cadastro (na Gestão, é sempre o rubi TeuRitmo), e `brand.js` gera uma versão legível para cada tema. `theme.js` aplica a escolha antes da primeira pintura. O administrador muda a marca, nunca a estrutura.

## Testes

```bash
npm test                                   # servidor
npm i && npx playwright install chromium   # uma vez
npm run test:ui                            # navegador
```

`test:ui` percorre os dois aplicativos em 320, 360, 390, 430, 768, 1280, 1440 e 1920 px, conferindo conteúdo, rolagem horizontal, texto cortado, área de toque, contraste (nos dois temas) e erros no console. Depois roda o ciclo completo de um estabelecimento novo, em celular e computador: banco vazio, cadastros e identidade pela interface, agendamento do cliente, remarcação, conclusão, financeiro e CRM.

## Limitações

- O login com uma conta Google real ainda não foi validado: faltam as credenciais (`docs/GOOGLE.md`).
- O Google e o banco são sistemas separados: um compromisso criado no Google no instante da confirmação, ou enquanto ele está fora do ar, só aparece depois, como alerta de conflito.
- Quem alterna entre serviços parecidos pode aparecer como atrasado no que deixou de fazer, porque cada serviço é analisado sozinho.
- Um estabelecimento por instância.
- Não envia mensagens nem lembretes sozinho.
- Produtos são vitrine: sem venda, estoque ou pagamento.
- Instalado no celular, não funciona sem internet, de propósito: não se confirma horário offline.
