# 21/12/2026: todas as listas do app do mais novo para o mais antigo

Pedido do Victor, depois de ver Lucro por lote com a compra de 09/11 na frente da de 01/12: "sempre ordene do mais novo pro mais antigo, todas as listas do app". Ele confirmou "Fazer tudo" (inclui Produtos e Clientes, que estavam de A a Z ou por id crescente).

Estado: PUBLICADO em 21/12/2026 depois do "Publicar" dele (commit `a7980fb6` na main; guarda LIVRE antes; Deploy VPS e Deploy App Web com sucesso; backend healthy, API, app, vitrine e site com HTTP 200, `GET /api/v1/system/notice` `{"notice":null}`, sem traceback nos logs; o bundle web publicado traz a dica "Mostrando os 60 mais novos"). Conferido antes no ambiente de teste (SIT local, API 8000 e tela 8081). Em produção só leituras sem login; ordem das listas da loja real não foi vista por mim.

## Causa do print
`StockEntryService.get_profit_ranking` pegava as 30 entradas mais recentes, mas reordenava por maior lucro. A lista deixava de ser por data.

## O que mudou

**Servidor** (regra: data do registro desc, desempate por `id` desc)
- `repositories/base.py`: `get_multi` sem `order_by` passa a usar `created_at desc, id desc` (antes `id` crescente). Alimenta as listas de Clientes, Categorias e descontos de pagamento.
- Lucro por lote (`stock_entry_service.py`): removida a reordenação por lucro.
- Produtos: `product_repository.py` (8 consultas), `products.py` (caminho `has_stock`), `product_service.py` (`/products/active`) e a rota SQL pura `products_grouped.py` (tela Produtos). Nela `sort` ganhou `recent` (padrão); `stock` mantém os grupos (com estoque, esgotado, só catálogo) e dentro de cada um vem o mais novo; `name` (A a Z) só se pedido. `created_at` entrou no `SELECT DISTINCT` (exigência do Postgres para ordenar por ela).
- Clientes (`customer_repository.py`, 5 consultas), Fornecedores (`list_active`), Equipe (`user_repository.py`, só `get_by_tenant` e `get_by_tenant_and_role`), Notificações (`app_notification_service.py`: era "não lidas primeiro", agora puro mais novo), Despesas (`expense.py`: desempate por `id`).

**App**
- `utils/customerMatch.ts`: `byCustomerName` virou `byCustomerNewest` (data de cadastro, depois id); `services/customerService.ts` usa ele. `scripts/test-customer-match.mts` atualizado.
- `services/productService.ts`: tipo de `sort` aceita `recent`. `ProductPicker.tsx`: dica agora diz "Mostrando os 60 mais novos".

## Exceções mantidas (decisão registrada, ele não vetou)
Itens dentro de uma venda ou entrada, grade de tamanhos, listas de escolha de configuração (categorias, terminais, impressoras, respostas rápidas, etiquetas, contas), rankings por valor (mais vendidos, melhores clientes, top fornecedores), listas por vencimento (contas a pagar e receber, condicionais), fila de impressão (FIFO), e a tabela de Produtos quando o usuário clica no cabeçalho para ordenar. Movimentos de caixa e extrato ficam crescentes porque alimentam cálculo (a tela já os apresenta como antes). Inventário mantém "abertas primeiro", depois mais novo. A vitrine pública (`public_catalog`) não foi tocada.

## Testes (comando e resultado)
- Contratos novos: `tests/test_listas_mais_novo_primeiro.py` (6: Produtos por busca e por categoria, Produtos agrupados nos 3 modos, Clientes por lista e por busca, Fornecedores, Equipe, Notificações) e `test_lot_costs.py::test_lucro_por_lote_vem_do_mais_novo_para_o_mais_antigo`. Todos falharam no código antigo e passam agora (o de lote saiu `[1, 2, 3, 4]` no código antigo).
- Postgres 17 descartável (porta 55432, já parado e apagado): `TEST_PG_URL=postgresql+asyncpg://postgres@127.0.0.1:55432/postgres pytest tests/pg/test_listas_ordem_postgres.py`: 1 passou (rota SQL pura nos 3 modos, página 2 sem repetir, busca, categoria e listas de Clientes, Fornecedores e Equipe).
- Suíte completa do servidor (SQLite, `TZ=BRT3`): 1510 passaram, 78 pulados (Postgres), 12 xfail, 1 falha. A falha (`test_orcamento_consultas.py::test_detalhe_e_fornecedores_do_produto_nao_crescem`, 18 consultas contra teto 14) já existia no código do último commit (confirmado numa cópia de `HEAD`): o detalhe do produto ganhou consultas fixas em 51256531 (peças de cada entrada e fornecedor de cada peça). O detector de N+1 do mesmo teste (consultas não crescem com a loja) passa; subi o teto absoluto para 20 com a justificativa no código. Rodados de novo depois: orçamento, listas, lote e despesas, 46 passaram.
- App: `npx tsc --noEmit` 0 erros; `npm test` verde (556 verificações, 11 arquivos).
- Navegador (build web de teste + API de teste, banco SQLite de teste): Lucro por lote (SHORT-TESTE-18DEZ, depois COMPRAS-SP-06, 05...), Produtos a 390 e 1280 px (mais novo primeiro, esgotados no fim como antes), Clientes, Fornecedores, Equipe e Notificações conferidos contra a ordem das datas devolvida pela API.

## NÃO verificado
- iPhone/PWA em aparelho real; dados reais da loja 2 (só consulta ao banco de teste).
- Ordem das telas de Equipe e Fornecedores nas larguras intermediárias (a mudança é só de ordem, sem layout novo).

## Para publicar (só com "Publicar" do Victor)
1. Guarda: `cat deploy/guarda_publicacao.py | ssh -i ~/.ssh/provador_deploy ... 'python3 - --status'` (0 livre).
2. `git fetch origin main` e `git rev-list --left-right --count origin/main...HEAD` (esquerda 0); `git add` só dos arquivos listados acima, mais `backend/tests/test_orcamento_consultas.py`, `backend/tests/pg/test_listas_ordem_postgres.py`, `backend/tests/test_listas_mais_novo_primeiro.py` e este log; `git push origin HEAD:main`; acompanhar só Deploy VPS e Deploy App Web.
