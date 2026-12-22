# 22/12/2026: peças no Lucro por lote

Pedido do Victor (print do cartão BRÁS-12/12): "coloca no lucro por lote as informações de peças".

Estado: testado no ambiente de teste (SIT local) e publicação autorizada pelo Victor ("Publicar"). Resultado da publicação no fim deste arquivo.

## O que mudou
- Cartão do lote ganhou a linha **Peças compradas / Peças vendidas / Peças em estoque**, alinhada com a linha do dinheiro.
- Quando há peça fora dessas, uma frase fecha a conta: "As outras peças: 1 com a cliente, 1 de brinde e 2 saíram sem venda."
- Servidor: `get_entry_analytics` passou a devolver `total_quantity_with_customer`, `total_quantity_gifted` e `total_quantity_without_sale` (mesma leitura do rastreio, `stock_flow_service`, sem consulta nova); o ranking repassa as seis contagens. "Vendidas" é o mesmo número da tela da entrada.
- Ficha de ajuda da tela: explica as peças e corrige "do que mais deu lucro para o que menos deu" (ficou errada com a ordem por data publicada em 21/12).
- `hooks/useLayout.ts` (`useDesktopGrid`): 1 px de folga. Com zoom ou escala do Windows a largura real é fracionada e o segundo cartão caía para baixo, deixando meia tela vazia (visto a 1100 px; vale para todas as telas que usam essa grade).

## Testes (comando e resultado)
- Novo: `test_rastreio_lote.py::test_lucro_por_lote_traz_as_pecas_e_a_conta_fecha` (venda, brinde, condicional e saída sem venda no mesmo lote: 20 = 2 + 5 + 2 + 1 + 10) e `scripts/test-lot-pieces.mts`.
- `pytest` de rastreio, lote, números do lote, desconto, brinde, condicional, orçamento de consultas e `tests/audit/consistencia`: 116 passaram.
- `npx tsc --noEmit` 0 erros; `npm test` verde.
- Navegador (build web + API de teste): todos os lotes do banco de teste fecham a conta; 18 larguras de 320 a 1920 px sem sobra lateral nem texto cortado (1 coluna até 900 px, 2 de 1024 a 1366, 3 a partir de 1440).

## Publicação parada pela guarda (e corrigida)
- Os dois deploys ficaram esperando: a guarda via "1 pessoa usando o app", mas eram só 2 leituras de `GET /api/v1/system/notice` a cada 2 minutos, de um aparelho parado.
- Causa: a faixa de aviso de manutenção (publicada em 21/12) consulta o servidor sozinha a cada 60 s e a guarda não tratava essa chamada como automática. Qualquer app aberto segurava toda publicação de dia.
- Correção: `/api/v1/system/notice` entrou em `AUTOMATIC_PREFIXES` de `deploy/guarda_publicacao.py`; `tests/test_guarda_publicacao.py` cobre o caso (18 passaram).
- Regra para o futuro: chamada nova que o app faz sozinho entra nessa lista junto.

## NÃO verificado
- iPhone em aparelho real; dados da loja 2.
