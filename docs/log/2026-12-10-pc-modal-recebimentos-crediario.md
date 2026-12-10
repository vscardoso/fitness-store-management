# 2026-12-10 (PC): modal "Recebimentos" do Crediário

Ambiente de teste, nada publicado ainda.

## O que estava ruim (print do Victor)
A folha "Recebimentos" (`app/finance/receivables.tsx`) mostrava cada recebimento como uma linha solta, sem cartão, com o valor pequeno (13 px), "Desfazer" em texto cinza que parecia desligado e nenhum resumo. Enquanto carregava, a folha ficava vazia.

## O que mudou
- Resumo no topo com os valores do servidor: "Já recebido" e "Falta receber" (e "Abatido" só quando há devolução), então a conta fecha: recebido + abatido + falta = valor da parcela. "Falta receber" some em parcela paga ou cancelada.
- Um cartão por recebimento (mesmo desenho das linhas das outras folhas): ícone da forma de pagamento, valor em destaque (`FitText`), "Forma · dia" e "Lançado por ...".
- "Desfazer" virou botão `danger-outline` (visível e claramente destrutivo); a confirmação "Desfazer o recebimento?" já existia e continua.
- Carregando mostra `ScreenLoader inline` em vez de folha vazia.

## Provas
- `tsc` 0, `npm test` verde.
- Navegador interno (390 e 1280): dois recebimentos (R$ 10,00 dinheiro + R$ 25,50 PIX): resumo R$ 35,50 + R$ 76,45 = R$ 111,95; Desfazer abre a confirmação, confirma, a parcela volta a "Falta R$ 101,95" e a folha reaberta mostra um só recebimento (o caso do print): R$ 10,00 + R$ 101,95 = R$ 111,95.
- Quem não é admin ou gerente continua sem o botão Desfazer (condição `manager` não mudou); não reaberto no navegador com vendedor.

## Ambiente de teste
- Crediário de teste "QA crediário" (2 parcelas) do cliente 1 no banco descartável do scratchpad.
