# Despesa de lote: efeito no custo das peças, conta de origem e lista clara (16/12/2026)

Pedido do Victor: "lancei uma despesa de 116,55 na entrada 12/12, excluí pra ver o efeito e não mudou nada no financeiro, me explica" → "esse dinheiro já não está na conta, o que fazer?" → "não persistiu? não apareceu na lista" → "vai aumentar o custo da peça mesmo já sendo descontado da conta?" → "Faça todas as melhorias".

## O que foi lido em produção (somente leitura)
- Despesa 135 "Despesa de viagem" R$ 116,55 na entrada 386 (BRÁS-12/12): sem conta, sem categoria, lançada pelo formulário da tela da entrada (que não tinha campo de conta), apagada em 16/12 07:16 e lançada de novo às 07:38 (despesa 136, conta Santander).
- Por isso apagar não mexeu no Financeiro: sem conta o saldo nunca mudou. E a nova "não apareceu": gasto de lote não é gasto da loja, a lista abre em "Da loja" e o gasto estava em "De lotes".
- Entrada 386: 48 peças, 37 em estoque, 11 já saíram. Dos R$ 116,55, R$ 82,49 ficam no custo das 37 peças em estoque e R$ 34,06 caem nas 11 peças que já saíram (peça vendida guarda o custo da venda: esse pedaço não entra em lucro nenhum). Regra de contabilidade NÃO mudou; a tela agora diz isso.

## Seis causas da confusão e o que mudou (tudo no ambiente de teste, nada publicado)
1. Depois de salvar um gasto de lote a lista abria em "Da loja" → agora abre em "De lotes" (`?scope=lot`), com aviso "Gasto de lote lançado". Ao editar ou apagar também volta para "De lotes".
2. Frase do topo ambígua → "Fora deste total: N gastos de lote (R$ x). Gasto de compra, como frete e passagem, soma ao custo das peças." + botão "Ver gastos de lote" (o botão repetido do estado vazio saiu). Em "De lotes" o topo diz "somam ao custo das peças e só pesam no lucro quando elas são vendidas".
3. O formulário da tela da entrada não tinha conta → agora tem "Pago com" (Gaveta, bancos; cartão fora), manda `account_id`, e o cartão "O que muda no custo das peças" aparece ali também.
4. Linha de gasto de lote só dizia "Custo de um lote" → agora "Lote COMPRAS-SP-03 · Saiu de Nubank" ou "Lote ... · Sem conta" (aviso em destaque: "Não tirou dinheiro de nenhuma conta").
5. Lixeira da entrada apagava sem perguntar → abre "Apagar este gasto?" com o efeito; despesa paga por banco diz que o saldo só volta depois da aprovação e o botão vira "Abrir a despesa" (o pedido com motivo é feito na tela da despesa).
6. Nenhuma prévia do efeito → servidor novo `GET /expenses/lot-effect` (`freight_effect`, mesma divisão do `recompute_entries`, sem gravar) e cartão com 3 frases: quantas peças e onde estão, quanto sobe o custo das em estoque (% do custo de cada peça), quanto fica nas que já saíram, mais a linha do saldo da conta ("cai", "não muda" em aviso, "volta a subir"). Mesmo cartão na tela da despesa e na janela de excluir.
Também: "Vou pagar depois" some quando o gasto é de lote (despesa a pagar não é gasto de lote); `stock_entry_code` agora vem no `ExpenseResponse`.

## Erro achado de passagem e corrigido
Apagar despesa (tela da despesa e lixeira da entrada) disparava `GET /expenses/{id}` com 404 logo depois do DELETE 204: o `invalidateQueries()` global recarregava a despesa que acabou de sumir. Agora a consulta dela sai do cache antes (`removeQueries`). Já existia antes desta mudança.

## Provas (ambiente de teste, app real no painel do navegador, 390 px e 1280 px)
- Cartão do efeito conferido contra conta independente feita direto no banco de teste (lote COMPRAS-SP-03: R$ 116,55 → 80,65 + 35,90, 13,81% de R$ 844,00): bate. Outros casos: R$ 10,00 → 6,92 + 3,08 (1,18%); R$ 8,00 → 5,54 + 2,46 (0,95%); R$ 5,00 → 3,46 + 1,54. Em todos a soma fecha no centavo.
- Ciclo completo com a Gaveta: lançar → saldo da Gaveta -10 e depois 0 ao apagar; lista "De lotes (2)"; apagar pelas duas telas dá DELETE 204 e nenhum GET 404 depois.
- Despesa paga por banco (Nubank): DELETE sem motivo devolve 400 e o app abre o pedido de aprovação (comportamento já existente); janela de excluir e lixeira da entrada dizem isso de antemão.
- Testes: `npm test` verde (incl. `test-lot-effect.mts` novo, 10 testes, `test-expense-logic.mts`, fichas de ajuda com 419 nomes de botão conferidos), `npx tsc --noEmit` 0; backend 5 testes novos (`test_efeito_despesa_lote.py`) e regressão de 207 testes (despesa, lote, financeiro, permissões, uma cabeça do alembic, caixa, compra, histórico) + 44 de auditoria (financeiro e consistência), todos verdes.

## NÃO verificado
- iPhone/PWA real. Nada foi publicado: sem commit, sem deploy, produção intocada. Em produção o gasto continua como o Victor deixou (despesa 136 ativa, Santander).
- Gasto de lote já lançado sem conta (ex.: "Frete do lote" do ambiente de teste) continua sem conta: corrigir um antigo é a tela da despesa em "Pago com", sem script.

## Arquivos
Backend: `services/lot_cost_service.py` (`freight_effect`), `services/expense_service.py` (`attach_entry_codes`, `lot_effect`), `schemas/expense.py`, `api/v1/endpoints/expenses.py`, `tests/test_efeito_despesa_lote.py`.
Mobile: `utils/lotEffect.ts`, `hooks/useLotEffect.ts`, `components/expenses/LotEffectCard.tsx`, `utils/expenseLogic.ts`, `components/expenses/ExpenseParts.tsx`, `app/(tabs)/expenses/{create,index,edit}.tsx`, `components/entries/LotMoneyCard.tsx`, `services/expenseService.ts`, `types/expense.ts`, `constants/help/{dinheiro,estoque}.ts`, `scripts/test-lot-effect.mts`, `scripts/test-expense-logic.mts`, `package.json`.
