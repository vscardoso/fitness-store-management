# 18/12/2026: Relatório de vendas, categoria zerada e vendedor com 0 vendas

Pedido do Victor (dois prints do Relatório de vendas): "por que aparece item zerado?" (categoria Shorts com R$ 0,00, 0 peças, 0% da receita, lucro R$ 0,00) e "0 vendas mas R$ 64,95 em meu nome?" (card do vendedor).

## Causas (provadas)

1. **Categoria zerada.** `report_service.get_sales_report`, passo "Por categoria, líquido do que voltou": soma o vendido por categoria e subtrai o devolvido. Categoria que vendeu e devolveu tudo no mesmo período fecha em 0 peça, R$ 0,00, lucro 0, e continuava listada. `top_products` já pulava esse caso; a categoria não.
   - Prova em produção (consulta somente leitura, loja 2, eventos de Shorts): 10/12 venda 1 e devolução 1; 03/12 venda 1; 01/12 venda 1; 27/11 devolução 2; 24/11 venda 2; 18/11 venda 2. Janelas como "só 10/12" ou "19/11 a 30/11" fecham em zero.
2. **Vendedor com 0 vendas e R$ 64,95.** `money_ledger.period_totals` soma o valor de toda venda na receita do vendedor, mas só incrementa `sales` quando a venda não é de troca (`sale_returns.exchange_sale_id`). A venda de troca tem como vendedor quem fez a devolução.
   - Prova em produção (somente leitura): vendas do Victor: 18/11 total 64,95 COMPLETED `eh_troca=true`; 17/11 269,90 troca; 11/11 928,34 venda normal. "Últimos 30 dias" em 18/12 começa em 18/11, por isso só o 64,95 entrou (o de 17/11 ficou fora).
3. Achado no caminho: "1 peças" e "1 vendas" sem plural na tela; "Peças por venda" com ponto ("1.3").

O período exato do print do Victor não aparece nos prints (sem cabeçalho). As causas estão provadas por dado real de produção e por teste, mas não dá para afirmar qual janela ele estava olhando.

## O que mudou

Servidor
- `money_ledger.py`: `by_seller` ganha `exchanges`; troca soma na receita mas conta em `exchanges`, não em `sales`.
- `report_service.py`: categoria com 0 peça, 0 receita e 0 lucro sai da lista. Linha com custo sobrando (devolvida sem voltar ao estoque) continua, porque é prejuízo.
- `schemas/report.py`: `SellerSales.exchanges`.
- PDFs de vendas e mensal: coluna Vendas mostra "12 + 3 trocas" / "0 + 1 troca" (`vendas_e_trocas`) e ticket "-" quando o vendedor não tem venda (`ticket_do_vendedor`).

App
- `utils/sellerLine.ts` (novo): "N vendas · M trocas · ticket médio X"; troca só se > 0; ticket só se houve venda.
- `app/reports/sales.tsx` e `monthly.tsx` usam `sellerLine`; categoria usa `plural(peça)`; todos os "N vendas" da tela do relatório de vendas passam por `plural`; "Peças por venda" com vírgula.
- Ficha de ajuda do Relatório de vendas com as duas regras novas (limite de 4 itens em "Bom saber" respeitado; texto citado precisa existir literal no código).

## Testes

- `backend/tests/test_relatorio_categoria_vendedor.py` (novo, 4 testes): categoria vendida e devolvida inteira some e a soma das linhas fecha com a receita; categoria devolvida sem voltar ao estoque continua e a soma dos lucros fecha; vendedor que só fez troca (receita 100, 0 vendas, 1 troca, ticket 0, total do período 500); PDF 200 com `%PDF`.
- **Prova de que pega o defeito:** no código antigo publicado, 3 dos 4 falham (categoria zerada listada, sem campo `exchanges`, helpers do PDF inexistentes); o 4º (guarda do prejuízo) passa nos dois, como esperado.
- Regressão do servidor: relatório mensal, consistência do dinheiro, auditorias de vendas e devoluções, troca, estresse, dashboard, permissões, alembic: 178 + 23 passaram.
- Mobile: `test-seller-line.mts` (6 testes); `npx tsc --noEmit` 0; `npm test` verde (513 linhas ok).
- **No app real (ambiente de teste, navegador do painel), 375 px e 1280 px:** montei no banco de teste uma categoria "Shorts" vendida e devolvida (1 peça) e uma troca feita por outra usuária. Relatório de vendas e mensal: Shorts não aparece; "Loja Teste 12 vendas · 3 trocas · ticket médio R$ 154,88 · 93% do total"; "Vendedor Vale (teste) R$ 139,90 · 0 vendas · 1 troca · 7% do total" sem ticket. PDFs de vendas e mensal lidos por extração de texto: "12 + 3 trocas", "0 + 1 troca", ticket "-", sem Shorts. "1 venda" e "1,3" conferidos na tela.

## Não verificado

- iPhone e aparelho real; só o navegador do painel (375 e 1280 px).
- Produção: só consultas somente leitura; nada gravado.
- Categoria com receita negativa (devolução de venda de período anterior) continua aparecendo, por desenho: o dinheiro voltou no período.
- `test_orcamento_consultas.py::test_detalhe_e_fornecedores_do_produto_nao_crescem` falha com 18 consultas contra o limite de 14 desde o commit `fb287b36`; é anterior a este trabalho e não foi tocado.

## Ambiente de teste

API 8000 e web 8081 sobem de `C:\Users\victo\fitness-fluxo\ambiente-teste-logs\pids_meus.txt` (somente processos meus).
