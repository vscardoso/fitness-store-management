# Passagem de bastão: sessão na nuvem de 01 e 02/12/2026

Tudo abaixo está na `main` e publicado (última versão no ar: `01c4058e`). Sessão sem chave SSH: o Victor rodou os comandos no VPS.

## O que foi feito (em ordem)

1. **Fechamento do mês** (`mobile/app/finance/closing.tsx`): cada conta começa em branco com botão "Confere"; topo diz "Falta conferir N de M"; botão de fechar explica por que está apagado; selo "Falta fechar" centralizado; sem "-R$ 0,00"; "Mais sobre o mês" e "Falta receber e pagar" (a favor/contra); setas de 44 px; "Estoque hoje" só no mês atual.
2. **Receber compra numa entrada que já existia**: a tela final mostra só o que a compra trouxe (`added_pieces`, `added_products`, `added_cost`, `added_to_existing` em `purchase_receive_service.py`); antes dizia "147 peças / Imprimir etiquetas (147)" para 2 peças.
3. **Receber compra revisada com a skill**: "De onde saiu o dinheiro" virou escolha única com visto (`Choice` exportado de `PurchasePaidFrom.tsx`; tocar de novo não desmarca; opção "Escolher depois"); "Banco + Caixa (gaveta)" sempre aparece; na entrada existente "Santander + Caixa" / "Só Santander"; cor clara com contorno; − e + com 40x44 (componente `VariantBuilderInline`, vale também no cadastro de produto); aviso vermelho só em conflito; subtítulo do `BottomSheet` em 2 linhas (todas as folhas); coluna de 760 px no notebook.
4. **"Em qual entrada?" vazio na loja real**: nova rota leve `GET /stock-entries/purchase-choices` (só compras local/online, sem carregar peças); a tela mostra carregando e erro com "Tentar de novo".
5. **Causa real da lista de entradas em 500**: cada lançamento na mesma entrada grava `[compra:<id>]` em `stock_entries.notes`; com ~20 passou de 1000 letras e `StockEntryResponse` recusava a lista inteira. A resposta agora não tem limite e não mostra as marcas (`_sem_marcas_internas` em `schemas/stock_entry.py`); o anti-duplicado continua (marcas no banco). Teste com 25 lançamentos.
6. **Preço de venda depois de vender**: saiu o bloqueio ("produto com vendas registradas") no servidor e o cadeado na edição; cada variação com preço diferente ganhou "Usar em todas". A venda guarda o preço cobrado (teste `tests/test_preco_com_vendas.py`).
7. **Despesas da compra saem de uma conta**: campo "Despesas da compra" (passagem, alimentação, frete) com "De onde saíram as despesas" (padrão: a conta da compra; `freight_account_id` / `freight_outside` no `POST /stock-entries/receive`). Antes viravam despesa SEM conta e o banco não abatia (caso real: R$ 841, já corrigido pelo Victor para o Santander). Continuam fora do Resultado do mês (já estão no custo das peças).
8. **Correção da despesa ganha "Pago com"** (`expenses/edit.tsx`); trocar conta de banco (inclusive para "sem conta") pede motivo (`finance_approval_service.py`); gaveta não fica negativa ao corrigir (`expense_service.update_expense`).
9. **Tela de Despesas**: um só "Lançar despesa" (o fixo); lista vazia compacta que leva a "De lotes" quando só há gasto de lote; frase do resumo clara; filtros com área de toque maior.
10. **Salvar despesa atualiza o app inteiro** (`invalidateQueries()`), também em Prejuízos e no cartão de dinheiro do lote.

## Achados que ficaram abertos

- **Resultado de dezembro (loja 2)**: a despesa 119 "Looks para as proprietárias" (R$ 322,19, Outros, conta 3, lançada por Alice) e o brinde 12 (R$ 140,01, cortesia para Alice, "Trabalhamos tanto") são peças/dinheiro que ficaram com as donas. Se for isso, o certo é **retirada de sócio** (Financeiro > Retiradas e empréstimos), que não entra no Resultado. Decisão do Victor; nada foi mudado.
- Venda 125 (R$ 70,90) saiu praticamente pelo custo (R$ 70,00).
- Na lista "De lotes" a linha da despesa não mostra a conta (só "Custo de um lote").
- Testes do backend falham entre 00h e 03h UTC (`date.today()` em UTC x dia do Brasil no servidor): rodar com `TZ=America/Sao_Paulo`.
- Conjunto Calça Meia (loja 2): preços diferentes por cor (Azul 109,90, outras 139,90) e tamanhos M/G em duas cores de um conjunto ÚNICO: o Victor pode acertar com "Usar em todas" e no campo Tamanho.

## Como testar o que foi feito

Postgres local (`/usr/lib/postgresql/16/bin`, `su postgres`, porta 55432), backend com `DATABASE_SSL=disable` e `TZ=America/Sao_Paulo`, app exportado com `EXPO_PUBLIC_API_URL=http://127.0.0.1:8766/api/v1`, Playwright com `timezoneId: 'America/Sao_Paulo'`.
