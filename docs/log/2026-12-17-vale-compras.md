# Vale-compras: prêmio de sorteio que a loja não cobra (17/12/2026)

Pedido do Victor: a cliente Aline ganhou R$ 100 em vale-compras e o Conjunto Canelado (R$ 159,90, custo R$ 76,66) não aceitava "Desconto geral −R$ 100,00" porque o preço depois do desconto ficava abaixo do custo. Ele escolheu "Criar Vale-compras" e perguntou de qual bolso o vale sai.

## Decisões (e por quê)
- **Forma de pagamento própria (`PaymentMethod.VOUCHER`)**, não desconto. A venda sai pelo preço cheio, então a trava "nunca vender abaixo do custo" fica intacta.
- **Só administrador.** O servidor recusa vale de quem não é admin (`can_use_voucher`); o app nem mostra o cartão para vendedor. Condicional e PDV manual também recusam.
- **Motivo obrigatório** (mínimo 3 letras), gravado em `payment_reference` e mostrado no comprovante e no detalhe da venda.
- **Nenhuma conta mexe** (Gaveta, Nubank, maquininha): o vale não é dinheiro. Só o que a cliente paga de fato entra na conta.
- **Sai do lucro como linha própria "Vales-compras usados"**, igual aos brindes: Lucro do mês = vendeu − custo das peças − gastos − brindes − vales. A peça entra normal (receita pelo preço cheio, custo normal em "Custo das peças vendidas"). Se o resultado ficar negativo, só baixa o lucro do mês (vermelho, "você gastou mais do que vendeu"); não sai de nenhuma conta. Vendedor e caixa veem o vale dentro de "Gastos da loja" (mesma regra dos brindes).
- **Sem tabela de saldo/emissão de vale** nesta versão: o vale é registrado na hora da venda. Quem quiser controlar quem ainda tem vale a usar anota por fora.
- **Devolução**: o pedaço do vale não volta em dinheiro e o vale se perde; o custo do vale é abatido na proporção do que foi devolvido (`voucher_of_sale × min(1, reembolso/total da venda)`). Para dar o vale de novo, o admin cria outro.
- **Pontos de fidelidade** só sobre o dinheiro de fato pago (total − pontos usados − vale).
- **Sem desconto por forma de pagamento** quando há vale (com vale são 2 pagamentos reais; o app também não aplica).
- Vale pode cobrir a venda inteira (nunca passar dela). Valor do vale usa a máscara de reais do app (cada dígito vira centavo).
- Rota nova: nenhuma. Migração: `20261217_voucher_payment` (só Postgres, `ALTER TYPE paymentmethod ADD VALUE IF NOT EXISTS 'VOUCHER'` em bloco autocommit; SQLite não precisa).

## Onde o número aparece
- Resultado do Mês e Início: linha "Vales-compras usados" (com "N vendas"), a conta fecha: vendeu − custo = Lucro das vendas; − gastos − brindes − vales = Lucro do mês. Zero fica neutro.
- Financeiro: linha da ponte "Vendido com Vale-compras (não entra dinheiro)".
- Relatório mensal (tela e PDF), relatório de vendas (PDF), comprovante, caixa e detalhe da venda dizem "Vale-compras".
- Detalhe da venda (ajustado depois do print do Victor, venda #F09): o cartão Pagamentos mostra o vale com "Motivo: ..." e "Não entrou dinheiro: foi um valor dado pela loja", valor em cor neutra (verde parecia dinheiro entrando; antes desse ajuste o motivo NÃO aparecia no detalhe, só no comprovante). A Rentabilidade separa "Antes do vale" (Custo, Lucro, Margem) de "Vale-compras (não cobrado) −R$ X", "Lucro depois do vale" e "N% do que a venda rendeu" (campos do servidor `voucher_amount`, `profit_after_voucher` e `profit_margin_after_voucher_percent`, para a venda fechar com o Resultado e o app não calcular nada). Coluna "Margem de lucro" virou "Margem" (quebrava em duas linhas e desalinhava os valores). Saiu a linha "Pix R$ 59,90 · Vale-compras R$ 100,00" sob o TOTAL: repetia o cartão de Pagamentos logo acima (vale para toda venda). Depois de devolução parcial a Rentabilidade avisa que o vale conta só a parte da venda que ficou.
- Limite conhecido: o selo "Lucro R$ 113,40 · 71%" de cada peça é antes do vale (o vale é da venda, não da peça); quem fecha a conta é o "Lucro depois do vale".
- Ficha de ajuda do "Finalizar venda" e do "Resultado do mês" atualizadas.

## Provas (ambiente de teste, app real no painel, admin loja.teste)
- Caso Aline: Tênis R$ 159,90 (custo 46,50), vale R$ 100 + motivo "Sorteio de dezembro" + PIX R$ 59,90. Tela de sucesso mostra PIX 59,90 e Vale-compras 100,00 com o motivo.
- Resultado do mês (API): receita +159,90, custo +46,50 (cmv 491,50 → 552,50 na primeira venda de teste), `vouchers_total` 0 → 100, `net_profit` 887,40 → 886,30. Contas: só o Nubank subiu 59,90; Gaveta 0, Maquininha 0.
- Valor acima do que falta pagar (R$ 200 em R$ 159,90): "O vale não pode passar do que falta pagar (R$ 159,90)." e "Aplicar vale" desabilitado, em 375 e 1280 px. Máscara: "10000" vira "100,00".
- **Cancelar venda com vale** (venda 16): `vouchers_total` 300 → 200, `vouchers_count` 3 → 2, receita −159,90, custo −46,50, lucro do mês 898,60 → 885,20 (−13,40 = −(159,90 − 46,50 − 100)), Nubank −59,90 (só o PIX volta).
- **Vendedor** (`vendedor.vale@exemplo.com`, usuário de teste local): tela Finalizar Venda sem nenhum cartão de vale.
- Prints em 375 px (celular) e 1280 px: checkout vazio, formulário, vale aplicado (total R$ 59,90), erro, Resultado do mês com a linha de vales.
- Bug achado na prova e corrigido: ao remover o vale, o formulário reabria com o texto antigo; agora os campos zeram ao aplicar.
- Detalhe da venda com vale (#F09: Tênis 159,90, custo 46,50, PIX 59,90 + vale 100) em 375 e 1280 px: Lucro 113,40 e Margem 70,9% antes do vale, "Lucro depois do vale R$ 13,40" e "8,4% do que a venda rendeu" (13,40 / 159,90); motivo e "Não entrou dinheiro" no vale; sem a linha repetida sob o TOTAL. Venda sem vale (#B0E) segue com 3 colunas alinhadas.
- Backend: `tests/test_vale_compras.py` (7 testes: caso Aline, papéis/motivo/limites, devolução parcial proporcional, cancelamento, vendedor vê o vale dentro de gastos, ponte do Financeiro, detalhe da venda `profit_after_voucher`) + regressão ampla de vendas, caixa, financeiro, fidelidade, brinde, troca, permissões, relatórios e uma cabeça do alembic.
- Mobile: `scripts/test-voucher.mts` (10 testes, máscara e limites), `test-result-month`, `test-home-logic`, `test-payment-label`, fichas de ajuda; `npx tsc --noEmit` em 0 e `npm test` verde.

## NÃO verificado
- Migração em Postgres real (só SQLite de teste; revisão testada por `test_alembic_uma_cabeca`). Conferir depois do deploy que o tipo `paymentmethod` ganhou 'VOUCHER'.
- iPhone/PWA real. Nada foi testado com dados de produção. Nada foi publicado: sem commit, sem deploy.
- Devolução pelo app (só pelo servidor/teste); cancelar foi provado pela API, não pela tela.

## Enquanto não publica (Aline)
Rota pelos pontos: ajustar +1000 pontos no cartão dela e vender R$ 100 em pontos + R$ 59,90 no PIX. Limite contábil: pontos contam como receita cheia sem linha de custo; o vale publicado resolve isso.

## Arquivos
Backend: `models/sale.py`, `services/sale_service.py`, `api/v1/endpoints/sales.py`, `services/money_ledger.py`, `schemas/expense.py`, `schemas/sale.py`, `services/expense_service.py`, `services/gift_service.py`, `services/monthly_report_service.py`, `services/monthly_report_pdf_service.py`, `services/finance_service.py`, `services/sale_receipt_service.py`, `services/sales_report_pdf_service.py`, `alembic/versions/20261217_voucher_payment.py`, `tests/test_vale_compras.py`.
Mobile: `components/checkout/VoucherCard.tsx`, `utils/voucher.ts`, `app/checkout.tsx`, `utils/paymentLabel.ts`, `components/receipt/PaymentLines.tsx`, `app/sales/[id].tsx`, `app/reports/{monthly,sales}.tsx`, `app/cash/index.tsx`, `services/monthlyReportService.ts`, `types/{index,expense}.ts`, `utils/resultMonth.ts`, `utils/homeLogic.ts`, `components/home/MonthCard.tsx`, `app/(tabs)/expenses/resultado.tsx`, `constants/help/{vender,dinheiro}.ts`, `scripts/{test-voucher,test-payment-label,test-result-month,test-home-logic}.mts`, `package.json`.
