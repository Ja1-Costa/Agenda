# Financeiro por horário

Aba **Horários** do Financeiro. Mostra em que faixas o estabelecimento fatura mais, onde está mais ocupado e onde há menos movimento. Só informa: não sugere, não altera preço nem agenda.

Quem vê: as mesmas pessoas que veem o Financeiro (permissão `finance.view`), conferida no servidor.

## Fórmulas

| Indicador | Cálculo |
|---|---|
| Valor na faixa | preço × minutos do atendimento na faixa ÷ duração. Em centavos, com a sobra do arredondamento distribuída: a soma das faixas é sempre o preço |
| Realizado | atendimentos com baixa de realizado |
| Previsto | confirmados que ainda não terminaram |
| Atendimentos | realizados e previstos. Cada um conta uma vez, na faixa em que começa |
| Tempo disponível | expediente − intervalos − ausências − bloqueios de cada colaborador ativo, somado ao que foi atendido fora disso |
| Ocupação | tempo reservado ÷ tempo disponível, por dia da semana e faixa de uma hora |
| Ocupação de um serviço | tempo reservado para ele ÷ tempo disponível de quem faz o serviço ou o atendeu no período |

Exemplo: um serviço de R$ 100 e 90 minutos, às 9h30, põe R$ 33,33 na faixa das 9h e R$ 66,67 na das 10h.

- Os valores são dos serviços da agenda, não de pagamentos recebidos.
- Cancelado não entra em nada. Falta não entra no valor, mas ocupa o tempo que ficou reservado, como já acontece na ocupação do Resumo.
- Atendimento sem baixa não entra no realizado nem no previsto. Um aviso mostra quantos são.
- Horário sem expediente aparece hachurado, e não como 0%.

## Quando a ocupação é estimada

O sistema guarda o expediente atual, não os anteriores. A ocupação recebe a etiqueta **Estimada**, com o motivo, quando:

- o cadastro de um colaborador mudou depois do início do período;
- há atendimentos fora do expediente atual;
- alguém que atendeu no período não está mais ativo. Ele entra nos valores e fica fora da ocupação.

Sem nenhum expediente no filtro, aparece **Indisponível**.

## Onde está

| Arquivo | Papel |
|---|---|
| `server/stats-hours.js` | Cálculo. Rota `GET /api/staff/finance/hours`, com `period`, `date`, `pro` e `service` |
| `public/admin/views/finance-hours.js` | Tela |
| `test/finance-hours.test.js` | Testes, inclusive a conferência com o Financeiro |

Não há mudança no banco nem dependência nova.

![](screens/financeiro-horarios.png)
