# Checklist de homologação

Faça em um ambiente igual ao de produção, com banco próprio e vazio ([hospedagem](HOSPEDAGEM.md#homologação)). O que está marcado como *automatizado* já é conferido por `npm test` e `npm run test:ui`, com um servidor Google falso; aqui se confirma com pessoas, aparelhos e contas reais.

## Só dá para fazer com credenciais reais (pendente)

- [ ] Os dez itens de [conferência com uma conta real](GOOGLE.md#conferência-com-uma-conta-real)

## Instalação

- [ ] HTTPS válido nos dois endereços; `/healthz` responde
- [ ] A porta da aplicação está fechada para a internet, e a 443 só aceita a Cloudflare
- [ ] Backup diário agendado, cifrado e copiado para outra máquina; o Início não mostra aviso de backup
- [ ] As duas chaves guardadas em um cofre de senhas, fora do servidor
- [ ] Uma restauração isolada feita **com a cópia de produção** (`--to`)
- [ ] Uma troca completa em homologação (`--replace --admin`): todos entram de novo, os avisos aparecem e as diferenças com o Google são listadas (*automatizado* com Google simulado)
- [ ] O servidor volta sozinho depois de reiniciar a máquina

## Configuração, a partir do banco vazio (*automatizado*)

- [ ] Nome, logotipo, capa, cor, contato e horários; conferir a prévia nos dois temas
- [ ] Categorias, serviços, produtos, colaboradores com foto, expediente e comissão
- [ ] O Início da Gestão diz que os clientes já conseguem agendar

## Agendamento, em Android e iPhone

- [ ] Ver serviços e horários sem login; entrar só na confirmação (*automatizado*)
- [ ] Remarcar e cancelar (*automatizado*)
- [ ] O teclado não cobre o campo nem o botão de confirmar
- [ ] Instalar na tela inicial; barras do sistema não cobrem a navegação
- [ ] Claro, escuro e automático (*automatizado*)

## Gestão

- [ ] O agendamento aparece sem recarregar; remarcar, concluir, registrar falta (*automatizado*)
- [ ] Financeiro e comissões batem com uma conta feita à mão
- [ ] CRM: abrir o WhatsApp no celular e no computador com um número seu, e registrar o resultado
- [ ] Depois do registro, o convite fica indisponível, com explicação, também para o proprietário (*automatizado*)
- [ ] Recepção e colaborador veem só o que devem (*automatizado*)
- [ ] Uma semana de uso acompanhado antes de abrir a todos os clientes
