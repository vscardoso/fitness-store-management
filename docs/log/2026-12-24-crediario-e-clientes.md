# 24/12/2026: crediário e ficha da cliente

Pedido do Victor: o próximo grupo de erros da varredura de telas, depois da venda.
Situação: em produção desde 24/12/2026, à noite (commit 8953fdae). App e servidor; nada mudou no banco.

## O que mudou

| Erro | Causa | Correção |
|---|---|---|
| Crediário: cancelar, desfazer e lançar gravavam, mas a lista continuava igual | o painel "Receber" fechado usava a mesma chave de consulta da lista; ao recarregar, a consulta do painel (sem cliente) quebrava a da lista | chave própria para o painel (`customer-open`) |
| Crediário sem servidor mostrava "R$ 0,00" e "Ninguém deve nada agora" | a tela não tratava erro | avisa que não carregou e oferece "Tentar de novo"; sem resposta não existe número |
| Atualização que falha depois de gravar deixava a lista velha sem aviso | idem | faixa "O que está na tela pode ter mudado" |
| Painel de receber e histórico giravam sem fim no erro; cartão do crediário sumia da ficha, como se ela não devesse | idem | cada um avisa e deixa tentar de novo |
| Editar cliente: apagar e-mail, CPF, nascimento ou endereço dizia "salvo" e não apagava | o app deixava o campo vazio de fora, e o servidor ignora campo ausente | vai só o que mudou, e campo apagado vai como `null` (`utils/customerForm.ts`) |
| Ficha mostrava o dado antigo por até 5 minutos depois de salvar | faltava invalidar a chave `['customer', id]` | invalidada em `useUpdateCustomer` |
| Dava para excluir cliente que deve | `DELETE /customers/{id}` só desativava | responde 409 com o valor; vale também para envio condicional em aberto e para `is_active: false` na edição |
| Editar cliente que não existe carregava sem fim | sem tratar erro | avisa e deixa voltar |

Junto: CEP de cidade inteira não apaga mais rua e bairro já escritos (com o `null`, isso passaria a apagar o endereço de
verdade), avisos da ficha sem o botão "Cancelar" que não cancelava nada, nome nos botões de editar e excluir, letra de 11 para 12.

## Como foi conferido

- Os mesmos roteiros de navegador rodaram antes e depois: na versão antiga, 6 falhas no crediário e o e-mail e o CPF continuavam
  gravados; na nova, 0 falhas.
- Servidor: `tests/test_cliente_editar_excluir.py` (9 testes; 5 falham no código antigo), clientes 22, crediário 33,
  papéis 43 (mais 9 já marcados como falha esperada).
- App: `tsc` em 0 erros e 85 de 85 testes (novo: `scripts/test-customer-form.mts`).
- Crediário em 18 larguras, de 320 a 1920, normal e com o servidor fora.

## Não conferido

Celular de verdade e perfis de vendedor e caixa nas telas.

## Ficou de fora

- Anonimizar cliente (LGPD) ainda aceita quem deve no crediário: apagaria o nome de quem deve. É decisão do Victor.
- Ao perder a conexão, o app tenta várias vezes antes de avisar; o aviso demora alguns segundos.
