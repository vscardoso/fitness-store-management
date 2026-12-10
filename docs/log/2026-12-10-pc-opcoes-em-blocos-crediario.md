# 2026-12-10 (PC): opções em blocos no Crediário (chips que quebravam)

Ambiente de teste, nada publicado ainda.

## O que estava ruim (print do Victor)
Na folha "Receber crediário", as formas de pagamento eram chips que quebram de linha: Dinheiro, PIX, Débito e Crédito numa linha e "Transferência" sozinha embaixo. O mesmo acontecia com "Em quantas vezes" (6 chips) e o intervalo (Semanal, Quinzenal, Mensal) na folha "Lançar crediário antigo", e o intervalo nem tinha título.

## O que mudou
- Componente novo `components/ui/OptionGrid.tsx`: escolha de UMA opção em blocos de largura igual, em linhas de `columns` blocos; a última linha reparte a largura entre os blocos que tem, então nada fica sozinho nem quebra. Com `icon`, o bloco mostra o ícone em cima do texto. Sem altura fixa (minHeight), texto com `FitText` (mínimo 12), papel `radio` para leitor de tela.
- `app/finance/receivables.tsx`: forma de pagamento (3 colunas, ícone por forma), "Em quantas vezes" (3 colunas, "1 vez", "2 vezes" pelo `plural`) e intervalo (3 colunas, agora com o título "De quanto em quanto tempo").
- "Quem deve?" no lançamento antigo: subtítulo "A cliente que ficou devendo" e botão "Voltar" (antes dizia "Opcional: você pode vender sem cliente" e "Continuar sem cliente", que não vale para crediário). Mesmo ajuste que a tela de brindes já tinha.

## Provas
- `tsc` 0, `npm test` verde.
- Navegador interno em 540, 375 e 320 px: forma de pagamento 3 + 2 (a última linha reparte a largura), vezes 3 + 3, intervalo 3, sem texto cortado nem rolagem lateral. Receber R$ 10,00 no Débito: o histórico mostra "Cartão de débito · R$ 10,00" (a forma escolhida chegou ao servidor). Lançar R$ 90,00 em 3 vezes quinzenais: parcelas 10/01, 25/01 e 09/02 de R$ 30,00, e "A receber" foi de R$ 96,41 para R$ 186,41.
- Não visto: aparelho real.

## Fora deste ajuste (mesmo padrão de chips, só listado)
`finance/accounts.tsx` (contas na transferência e motivo da correção), `finance/entries.tsx` (conta e tipo do lançamento) e `finance/payables.tsx` (categoria e conta do pagamento) usam o mesmo `Chip` com quebra de linha. São listas de contas e categorias do cliente (tamanho variável), então não entraram aqui.
