# 29/12/2026: prejuízo tira do estoque, desfazer devolve, planilha de vendas

Respostas do Victor às 7 decisões que a auditoria deixou abertas. Situação: ele mandou publicar em 29/12/2026.
App e servidor; nada muda no banco (sem migração).

## Decisões

| # | Assunto | Decisão |
|---|---|---|
| 1 | Peça perdida e estoque | "Se a peça volta não deve ser prejuízo." Peça que está na loja não é prejuízo; a que virou prejuízo não fica no estoque |
| 2 | Apagar os dados de cliente que ainda deve | explicado, esperando resposta |
| 3 | Vale maior que a compra na troca | a cliente perde o restante; fica como está |
| 4 | Receber compra com a entrada de hoje de outro fornecedor já marcada | explicado; fica como está até ele dizer o contrário |
| 5 | Fornecedor devolve menos do que a peça custou | explicado; a diferença continua no custo das outras peças da compra |
| 6 | Planilha de vendas | feita |
| 7 | Dados da empresa em Termos e Privacidade | fase 2 |

## O que mudou

| Antes | Agora |
|---|---|
| Registrar prejuízo gravava só o gasto; a peça "perdida" seguia à venda | `POST /expenses/stock-losses` grava o gasto e tira do estoque na mesma operação (FIFO, motivo `perda` no livro de estoque) |
| Não havia como desfazer | "Desfazer prejuízo" no detalhe (só administrador): apaga o gasto e devolve ao mesmo lote. Vale também para perdida e danificada de condicional |
| A tela não pedia cor nem tamanho | pede, mostrando quantas peças há de cada |
| Quantidade maior que o estoque só avisava | trava e explica. Se a peça já tinha saído (baixa na Conferência), desligar "Tirar do estoque" lança só o gasto |
| Prejuízo desfeito não existia em Saídas sem venda | prejuízo aparece como motivo próprio e some da lista quando é desfeito |
| Exportar vendas existia no código sem botão, com limite de 1000 vendas e sem fechar com a tela | "Baixar planilha (Excel)" no Relatório de Vendas: `GET /reports/sales/xlsx`, abas Vendas, Devoluções e Resumo, mesma fonte da tela (`money_ledger.period_totals`) |

Defeito achado no caminho e corrigido: a perda de um condicional processado depois das 21h era lançada com a data do dia seguinte (o
servidor usava a data em UTC). Também: em 390 px, o valor de "Devoluções e trocas" quebrava em duas linhas no Relatório de Vendas.

## Como foi conferido

- Servidor: 9 testes novos (`test_prejuizo_estoque.py`, `test_relatorio_vendas_planilha.py`), 4 em Postgres com pedidos simultâneos
  (`tests/pg/test_prejuizo_postgres.py`), vizinhos e as auditorias de dinheiro e estoque.
- App: `tsc` em 0, 91 de 91 verificações do `npm test` (`test-stock-loss-form.mts` é novo; `test-stock-loss-notes.mts` existia e nunca rodava).
- Telas no navegador, gravando até o fim, em 320, 390, 768 e 1280; administrador e gerente; planilha baixada pelo botão e aberta: vendas menos
  devoluções igual à receita da tela.

`test_audit_financeiro_validacao.py` guardava o objeto da despesa depois de uma recusa; apagar despesa agora faz `rollback` na recusa, então o
teste passou a guardar o id.

## Não conferido

iPhone (a planilha abre a folha de compartilhar) e celular de verdade.
