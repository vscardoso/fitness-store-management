# Filtro de período melhorado em todas as telas (17/12/2026)

Pedido do Victor, com o print de Vendas ("Selecionar período" só tinha Este Mês, 30 dias, 2, 3 e 6 meses e Este Ano): "melhore o filtro, 7 dias, 30... escolher a data" e, em seguida, "então coloca pra todos os filtros".

## O que mudou
- **Um seletor só** (`components/PeriodFilter.tsx`) para Vendas (celular e tabela do notebook), Início (Análise do período), Despesas e Prejuízos. Atalhos, nesta ordem: Hoje, Ontem, Últimos 7 dias, Últimos 15 dias, Últimos 30 dias, Este Mês, Últimos 2, 3 e 6 meses, Este Ano. Abaixo, "Escolher datas": duas datas no calendário (`DateRangeFields`, as mesmas regras do Resultado do Mês e do Extrato) e o botão "Ver este período".
- **Layout**: duas colunas com o nome inteiro de cada período (12 cartões com descrição ficariam altos demais no celular). No notebook a janela abre no meio da tela e as datas ficam lado a lado.
- **Botão e título**: com datas escolhidas o botão mostra "01/12 a 15/12" (curto no celular) ou "01/12 a 15/12/2026"; o título da tela e os rótulos do Início usam o mesmo texto (`periodLabelFor`, `periodPhrase`: "hoje", "nos últimos 7 dias", "de 01/12 a 15/12/2026").
- **Uma conta de datas só**: `utils/periodRange.ts` ganhou `periodDates(período, datas)`. Saíram as 4 cópias do mesmo `switch` (Vendas celular, tabela do notebook, Despesas, Prejuízos). O estado vive em `hooks/usePeriodFilter.ts` (`pf.dates`, `pf.label`, `pf.key`, `pf.filterProps`). As opções que já existiam seguem com as mesmas datas (testado).
- **Início** (a única tela que pede os números ao servidor): `GET /dashboard/sales/monthly`, `/dashboard/purchases` e `/dashboard/top-products` aceitam os períodos novos (`today`, `yesterday`, `last_7_days`, `last_15_days`) e `period=custom` com `start_date` e `end_date`. Datas erradas voltam 422 com frase pronta ("A data inicial vem depois da data final.", "Escolha no máximo 1 ano por vez.", "A data inicial ainda não chegou.", "Informe a data inicial e a data final."); data final no futuro vira hoje. A chave do cache do servidor passou a levar as datas (sem isso, dois períodos escolhidos em sequência devolviam o primeiro). Só acréscimos: quem manda `period=this_month` recebe o mesmo de antes. Nenhuma rota nova, nenhuma migração.
- **Relatório de vendas** (`reports/sales.tsx`): continua com o calendário na própria página. Usa a mesma lista (agora com "Escolher datas" no fim) e não passa `onCustomRange`, então o seletor não mostra o calendário dentro da janela.
- Corrigido de passagem: no Início, "comprados em últimos 2 meses" virou "comprados nos últimos 2 meses" (e "hoje", "ontem" e as datas escolhidas leem certo).
- Fichas de ajuda atualizadas: Início, Vendas, Despesas, Prejuízos (e a fonte do Relatório de vendas). Frase do Início dividida em duas (limite de 45 palavras).

## Provas (ambiente de teste, app real no painel, admin loja.teste)
Vendas no celular (375 px): Este Mês = R$ 1.858,60 em 10 vendas.
- **Ontem**: pedido `start_date=2026-12-16&end_date=2026-12-16`, tela "R$ 0,00 · 0 vendas" e "Nenhuma venda encontrada".
- **Hoje**: R$ 639,60 em 4 vendas, o mesmo número do cartão "Hoje" do Início.
- **Escolher datas** 01/12 a 15/12: pedido `start_date=2026-12-01&end_date=2026-12-15`, R$ 1.219,00 em 6 vendas; 1.219,00 + 639,60 (hoje) = 1.858,60 do mês. O título da tela virou "01/12 a 15/12/2026" e o botão "01/12 a 15/12".
- Início: **Últimos 7 dias** chama os três blocos com `period=last_7_days` (200); **datas 15/12 a 15/12** chama com `period=custom&start_date=2026-12-15&end_date=2026-12-15` (200), título "15/12/2026" e Mais vendidos do dia.
- Despesas: 6 meses = `start_date=2026-06-17&end_date=2026-12-17`. Prejuízos: datas 12/12 a 14/12 = `start_date=2026-12-12&end_date=2026-12-14`; com De depois de Até a janela fica aberta e mostra "A data inicial vem depois da data final.".
- Relatório de vendas: chip "Escolher datas" leva ao calendário da página e à frase "Escolha a data inicial e a final...", como antes.
- Notebook (1280 px): janela no meio da tela; Últimos 7 dias (`start_date=2026-12-11&end_date=2026-12-17`) e 01/12 a 15/12/2026 (9 linhas, 6 concluídas, igual às 6 vendas do celular).
- Backend: `tests/test_dashboard_periodos.py` (4 testes: datas dos atalhos e do período anterior nas 3 telas, total de hoje/ontem/7 dias/datas contra a venda feita, rótulo e data final futura, os 4 erros 422 e o limite de 1 ano). Passou junto com `test_validacao_consertos`, `test_relatorio_vendas_pdf`, `test_lot_numbers_e2e`, `test_estresse_dinheiro`, `test_auditoria_vendas`, `test_alembic_uma_cabeca` e `test_permissions` (139 passaram).
- Mobile: `scripts/test-period-range.mts` (11 testes: datas de cada opção, virada de mês e de ano, depois das 21h continua o dia de hoje, textos), `npx tsc --noEmit` em 0 e `npm test` verde (507 verificações).

## Achado fora do pedido (não é daqui)
`tests/test_orcamento_consultas.py::test_detalhe_e_fornecedores_do_produto_nao_crescem` falha: `GET /api/v1/products/{id}` faz 18 consultas, o teto é 14. Falha igual no commit `fb287b36` (antes do vale e do gasto de lote), então vem de antes desta sessão. Não mexi.

## NÃO verificado
- iPhone/PWA e Android reais: o calendário do aparelho (iOS e Android) usa o mesmo `DateTimeInput` já usado no Resultado do Mês, mas dentro da janela "Selecionar período" só foi visto no navegador (campo de data nativo da web).
- As telas "Mais vendidos" e "Histórico" (relatórios) têm chips próprios, outro seletor, e não foram alteradas. Também não abri Hoje, 15 dias e Este Ano em cada tela: provei Hoje, Ontem, 7 dias, 6 meses e datas escolhidas (o resto passa pela mesma conta, coberta pelo teste de datas).
- Nada com dados de produção. Nada publicado: sem commit, sem deploy.
