# Redesign TeuRitmo (1.1.0-rc.1)

Branch `redesign/teuritmo`, criada a partir da `main` já com a versão completa (`c4dd9e4`). A `main` não recebeu nada do redesign.

## O que mudou

| Área | Mudança |
|---|---|
| Identidade | Símbolo vetorial medido no logotipo, Sora e Inter, paleta oficial, ícones de instalação, tela sem conexão |
| Entrada da Gestão | Marca e slogan de um lado, acesso do outro |
| Gestão no computador | Menu lateral recolhível e lembrado; barra superior com busca de cliente, Agendar, alertas e tema em todas as telas |
| Gestão no celular | Agenda em linha do tempo com blocos grandes, tema no Início e em Mais, formulários de toque |
| Agenda | Blocos com a barra da situação; "Hoje" sempre à mão; linha do horário atual |
| CRM | Colunas de serviço, último atendimento, ritmo de retorno e previsão; medidor do ciclo; quantos podem ser chamados agora |
| Financeiro | Gráfico com valores por dia ao tocar, e a mesma informação em tabela |
| Agendamento | Abertura neutra com a cor da empresa na arte ou na foto; "Powered by TeuRitmo" no rodapé |

## Decisões

- **A Gestão usa sempre o rubi.** Antes, ela tomava a cor da empresa. Agora a cor escolhida em Identidade vale só para o aplicativo dos clientes.
- **Erro não é vermelho.** Com o rubi como marca, erros e exclusões passaram a laranja queimado, sempre com ícone e texto.
- **O rubi `#B91C3C` é o preenchimento nos dois temas.** Como texto no escuro ele não atinge o contraste mínimo; ali entra um tom mais claro da mesma cor.
- **Não há visão "Mês" na agenda.** Ela aparece na imagem conceitual, mas não existe no produto, e este trabalho é visual.
- **As pessoas da imagem conceitual não foram usadas.** Sem foto cadastrada, aparecem as iniciais.

## O que não mudou

Banco, migrações, reservas, permissões, login, Google Agenda, CRM, backup e restauração. No servidor, só dois arquivos: a cor padrão de quem ainda não escolheu uma (`db.js`) e as cores e o nome curto do aplicativo instalado (`index.js`).

## Testes

| Verificação | Resultado |
|---|---|
| Servidor | 269 executados, 269 aprovados, 0 ignorados |
| Navegador, 8 larguras de 320 a 1920 px, claro e escuro | 591 telas, cada uma nos dois temas, sem problemas |
| Ciclo completo, 390 e 1280 px | Do banco vazio à restauração de backup: 39 telas em cada tamanho, sem problemas |
| Contraste da cor da empresa | 4.097 cores nos dois temas |
| Símbolo comparado ao original | 92,5% de coincidência em uma imagem de 76 px; a diferença está na borda suavizada da foto |

As telas são conferidas quanto a rolagem horizontal, texto cortado, alvo menor que 44 px, janela maior que a tela, contraste e erros no console. Foi incluído um fluxo próprio: menu recolhido, troca rápida de tema, textos no limite de tamanho, carregando, sem conexão e movimento reduzido.

Três verificações antigas mudaram: a abertura colorida deixou de existir, e no lugar passou a ser exigido contraste de links, campos e seleção; os horários em algarismos passaram a ser medidos como desenhados; e os seletores acompanharam a nova marcação.

## Limitações

- Não testado em celulares físicos, só em navegador com emulação de toque.
- Google real continua sem teste, como na versão anterior.
- O logotipo veio de uma imagem. Se existir o arquivo vetorial original, basta trocar os três traços em `public/shared/logo.js`.
- Aplicativos já instalados podem levar algum tempo para trocar de ícone. Isso depende do aparelho.

## Arquivos

Novos: `public/shared/logo.js`, `inter.woff2`, `sora.woff2`, `fonts-LICENSE.txt`, `public/admin/search.js`, `public/icons/teuritmo.svg`, `docs/DESIGN.md`. Removidos: a fonte Figtree e a licença dela. Alterados: estilos e telas em `public/`, `server/db.js`, `server/index.js` e os testes de tema e de navegador.
