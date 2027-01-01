# Proteção da agenda, cancelamentos e dados do cliente

## Como o cliente entra

- **Com Google (opcional):** sem senha, e pode conectar o Google Agenda.
- **Sem Google:** só nome e um contato, WhatsApp ou e-mail. Sem usuário nem senha. Os horários ficam naquele aparelho; em outro, a equipe envia um link pela ficha.
- **Com senha:** só quem já tinha criado uma.

Em *Horários de funcionamento*, **Exigir WhatsApp para agendar** torna o número obrigatório no aplicativo, com ou sem Google. Vem desligado. Não vale para remarcar nem para a equipe.

O contato digitado **não é conferido**. Por isso ele nunca mostra horários que já existiam com o mesmo número ou e-mail.

## Um cadastro por pessoa

Quem volta com um acesso novo é reunido sozinho, **só na visão da equipe**, quando o contato é o mesmo e o nome combina ("João" e "João Silva"). Assim o CRM conta as visitas certas.

Não junta sozinho, e aparece em *Cadastros repetidos*: nomes diferentes (família), mais de uma possibilidade, ou quando a equipe já disse que são pessoas diferentes.

Quem só digitou o contato não vira dono do cadastro: não o apaga, não muda o telefone nem reativa mensagens recusadas. Recusar mensagens, sim, vale na hora. O acesso no aparelho dura 1 ano.

## Contra quem marca sem intenção de ir

| Proteção | Padrão | Onde muda |
|---|---|---|
| Horários futuros por pessoa, contando conta, número e e-mail | 3 | Gestão, *Horários de funcionamento* |
| Agendamentos por dia na mesma conexão, só de quem nunca foi atendido nem usa Google | 12 | `BOOKINGS_PER_IP_DAY` |
| Bloquear a pessoa, e cancelar o que ela marcou | | Gestão, ficha do cliente |

Remarcar não conta, e a equipe não tem limite. O endereço de rede usado no teto por conexão vira um código, apagado depois de um dia.

**O que isto não impede:** alguém insistente, trocando de rede e de número, ainda marca alguns horários. Confirmar o número por mensagem impediria, mas exige um serviço pago de envio.

## Quando a equipe cancela

1. O horário fica livre e o evento sai do Google Agenda do profissional e do cliente, se conectaram.
2. Abre uma mensagem de desculpas pronta, com convite para remarcar. A pessoa revisa e envia pelo WhatsApp; nada sai sozinho.
3. O cliente vê o aviso e o motivo no aplicativo. Sem WhatsApp, a Gestão alerta que ele ainda não sabe.

## Exclusão de dados

O cliente exclui em *Perfil*; gerente e proprietário, na ficha. Os atendimentos feitos ficam no financeiro, sem identificação. Continuam existindo, até serem trocadas, as cópias de segurança e as planilhas já baixadas, e os eventos passados no Google Agenda do profissional.

A página de privacidade descreve o que o sistema faz. **Peça para um advogado revisar** antes do uso comercial.
