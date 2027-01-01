# Backup em planilha

Para o estabelecimento ter os próprios dados fora do sistema, inclusive se deixar de usá-lo. Fica em **Configurações › Backup**, só para o proprietário.

- **Na hora:** *Baixar planilha* gera o `.xlsx` com a situação do momento.
- **Programado:** todo dia, semana ou mês, a partir da hora escolhida. Ficam guardados os 5 mais recentes, e o Início avisa até alguém baixar. Se falhar, avisa e tenta de novo em uma hora.

## O que vai

Uma aba por assunto: clientes, agendamentos (com valor e comissão), serviços, produtos e adicionais, categorias, colaboradores, comissões, folgas e bloqueios, lista de espera, contatos feitos, mensagens e dados do estabelecimento. O **código do cliente** liga cada atendimento ao cadastro.

Não vão: fotos, senhas, sessões, autorizações do Google e o registro de atividades.

## O que não é

- Não é o backup técnico (`npm run backup`), que copia o banco inteiro e permite restaurar.
- A planilha **não é importada de volta** pelo sistema.
- A cópia programada fica no mesmo servidor até ser baixada. Só o arquivo baixado protege contra a perda do servidor.

## Ao encerrar um estabelecimento

1. Peça ao proprietário para baixar a planilha e conferir se ela abre.
2. Só depois desligue o servidor ou apague o banco.
