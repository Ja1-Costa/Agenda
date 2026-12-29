# Checklist de demonstração comercial

## Antes

- [ ] `npm run demo` e abrir http://localhost:5173. Para recomeçar do zero, pare o servidor e apague `data/demo.db*`.
- [ ] Os dados são gerados na primeira abertura, em torno da data de hoje. Se o banco tiver mais de um dia, recrie-o.
- [ ] Abrir três janelas: cliente (`/`), administrador (`/admin/`, Marina Prado) e colaborador (`/equipe/`, Rafael Duarte). Admin e colaborador compartilham a sessão da equipe: use uma janela anônima para um deles.
- [ ] Para celular na mesma rede Wi-Fi: `http://IP-DO-COMPUTADOR:5173`.
- [ ] Usar o próprio número no cadastro de um cliente, se quiser mostrar o WhatsApp abrindo. Os demais números são fictícios: **não envie mensagens**.

## Roteiro (10 minutos)

1. **Cliente, no celular.** Preços sem login › Corte › Qualquer profissional › horário › entrar › confirmar.
2. **Sem horário duplicado.** Em outra janela, escolha o mesmo horário enquanto o contador corre: ele já não está disponível.
3. **Administrador.** O horário aparece na Agenda sem recarregar. Abra, remarque, mostre dia e semana.
4. **CRM.** João Martins: volta a cada 30 dias, último há 38, 8 de atraso. *Entrar em contato*, editar, abrir o WhatsApp, registrar o resultado.
5. **Colaborador.** Rafael vê só a própria agenda. *Concluir* um atendimento e mostrar a comissão.
6. **Financeiro.** Realizado separado do previsto. Mude uma comissão: o que já foi realizado não muda.
7. **A marca do cliente.** Configurações › Marca: nome, logotipo e cor. A página do cliente muda na hora.

## Não prometa ainda

- Login com Google validado em produção (falta testar com credenciais reais: `docs/GOOGLE.md`).
- Mensagens automáticas, pagamento online, controle de estoque ou nota fiscal.
