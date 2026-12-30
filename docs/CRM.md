# Regras do CRM

## Retorno, por cliente e por serviço

- A frequência é a **mediana dos intervalos** entre atendimentos **realizados** daquele serviço. Barba a cada 7 dias e corte a cada 30 nunca viram uma média.
- Com menos de 3 visitas ao serviço, vale o intervalo do cadastro, mostrado como **estimativa**.
- Cancelamento, falta e horário futuro não contam. Serviço esporádico (sem intervalo) ou desativado não gera convite.
- Serviço já marcado sai da lista; os outros continuam.

| Situação | Quando |
|---|---|
| Próximo | Até 7 dias antes da data esperada (em intervalos curtos, um terço do intervalo) |
| Atrasado | Mais de 3 dias depois |
| Inativo | Mais de 90 dias, e mais que o dobro do intervalo |

Um cliente com várias oportunidades aparece **uma vez**, pelo serviço mais urgente, com os outros atrasados na mesma linha. Os contadores contam pessoas. O CRM não mostra receita potencial.

## Carência

> Contatar no momento certo é tão importante quanto realizar o contato.

- Depois de um contato comercial **registrado como realizado**, a pessoa fica indisponível por **7 dias**. O prazo pode ser ampliado em *Mensagens e regras*, nunca reduzido.
- Vale para todos os papéis, serviços, motivos, modelos e para a lista de espera. **Não há exceção nem permissão que a ignore.** O servidor recusa mesmo chamadas diretas à API.
- Vale pela **pessoa e pelo número** que recebeu a mensagem: trocar o telefone, juntar, repetir ou refazer o cadastro não libera.
- Um contato registrado pode mudar de resultado, mas não pode voltar a "não enviado".
- Contato por telefone ou pessoalmente, quando registrado, também conta.

**Lembrete não é convite.** O lembrete só existe para um horário confirmado e futuro daquela pessoa, usa só os modelos de lembrete, é um por pessoa a cada 24 horas, e não reinicia nem encurta a carência. O sistema não lê o texto escrito à mão: usar um lembrete para vender é uma decisão da pessoa, e fica registrado no histórico do cliente.

## Do convite ao resultado

| Etapa | O que significa | Para os outros operadores |
|---|---|---|
| Mensagem preparada | Nada foi enviado | Reservado a quem preparou por **10 minutos** |
| WhatsApp aberto | Não prova o envio. Reabrir vale por 10 minutos e repete a mesma mensagem | Ninguém inicia outro contato até alguém registrar o resultado, ou até passar o tempo da carência |
| Não enviei | Não houve contato | A pessoa volta a ficar disponível |
| Enviei · aguardo resposta · tem interesse · já agendou · não quer voltar agora | Contato realizado | Começa a carência |
| Pediu para não receber | Recusa | Indisponível para sempre, até a própria pessoa mudar |

Autorização, recusa e carência são conferidas ao preparar **e de novo** ao abrir. O envio é sempre manual, pelo link oficial `wa.me`.

## Preferência da pessoa

Quem recusou não recebe convite nem lembrete, mesmo depois da carência. A recusa fica com o número: um cadastro refeito já nasce com ela. Só sai quando alguém registra, em *Editar cliente*, que a pessoa passou a aceitar; a mudança fica na auditoria. Restaurar um backup não a desfaz. Com *Convidar só quem autorizou* ligado (padrão), falta de autorização também impede o convite.

O botão *WhatsApp* dentro de um atendimento confirmado abre uma conversa em branco para tratar daquele horário (atraso, imprevisto). Não é convite, não passa pela carência e some quando o atendimento termina ou é cancelado.
