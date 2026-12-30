# Design System TeuRitmo

Produto da Ritmo Soluções Software. *Teu negócio. Teu ritmo.*

## Onde fica cada coisa

| Arquivo | O que decide |
|---|---|
| `public/shared/tokens.css` | Cores, tipos, espaços e raios dos dois temas. Nenhuma cor fixa existe fora dele, e um teste garante isso |
| `public/shared/ui.css`, `ui.js` | Componentes dos dois aplicativos: botão, campo, lista, janela, aviso, etiqueta, seletor, medidor de ciclo |
| `public/shared/logo.js` | Geometria do símbolo, uma vez só, para tela, ícones e arte |
| `public/shared/brand.js` | Transforma a cor da empresa em variações legíveis |
| `public/shared/icons.js` | Ícones de traço único, 24 × 24 |
| `public/shared/theme.js` | Claro, escuro e automático, antes da primeira pintura |

## Marca

O símbolo tem três peças de quadrante sobre o mesmo eixo, medidas no logotipo oficial. Use `symbol()`, `lockup()` ou `arcs()`, e não redesenhe. Cores oficiais: `#B91C3C`, `#E33C58`, `#141012`, `#FFFFFF`, `#F8F7F7`, `#211C20` e `#352E33`.

- **Gestão:** a marca é a TeuRitmo, sempre em rubi. O nome do estabelecimento aparece logo abaixo.
- **Agendamento:** a marca é a do estabelecimento, com o logotipo, a cor e a capa dele. A TeuRitmo aparece só em "Powered by", no rodapé. Sem cor escolhida, vale o rubi.

O estabelecimento muda a cor de destaque, e nada mais do desenho. `brand.js` ajusta só o necessário para manter o contraste.

## Cor

| Papel | Token | Regra |
|---|---|---|
| Ação principal e seleção | `--brand` | Uma ação principal por tela |
| Erro, conflito e exclusão | `--bad` | Laranja queimado, sempre com ícone e texto. Nunca o rubi |
| Atenção | `--warn` | Amarelo |
| Sucesso | `--ok` | Verde |
| Atraso no medidor de ciclo | `--late` | Só no gráfico; o número fica escrito ao lado |

Texto tem contraste de pelo menos 4,5:1. Contorno de campo e de item selecionado, 3:1.

## Tipo, espaço e proporção

- **Sora** nos títulos e na marca. **Inter** em todo o resto. As duas são servidas pelo próprio aplicativo (82 KB no total, licença OFL).
- Títulos crescem por √φ, raios seguem 5 · 8 · 13 · 21, e as telas de duas colunas se dividem em φ para 1. Espaços ficam na malha de 4 px.
- Alvos de toque têm pelo menos 44 × 44 px.

## Movimento

Transições de 0,14 s em cor e fundo, e entrada curta das janelas. Quem pede menos movimento no aparelho não vê nenhuma.
