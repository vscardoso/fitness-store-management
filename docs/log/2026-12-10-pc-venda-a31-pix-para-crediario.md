# 10/12/2026 (PC): vendas #A31 (Luzia Escola) e #8C7 (Pamela Amiga), de PIX para crediário (produção, loja 2)

## Pedido
Victor: a venda #A31 "deveria ser no crediário, Luzia, mas entrou como PIX". Combinado no chat: 1 parcela de R$ 79,90 vencendo 30/12/2026 (igual à #5E5 da mesma cliente).

## O que estava gravado (leitura, antes)
- Venda 159 (`VENDA-20261208091644881-A31`), loja 2, 08/12 09:16, cliente 68 Luzia Escola, R$ 79,90 (peça de R$ 89,90 com R$ 10 de desconto no item), concluída, vendedora Wanessa.
- `sales.payment_method = PIX` e um único `payments` (id 152) em PIX de R$ 79,90. Sem parcela, sem devolução.
- Pontos de fidelidade 7,99 e total comprado da cliente já contados; nenhum dos dois depende da forma de pagamento.
- Aprendizado de modelo: a forma de pagamento está gravada em DOIS lugares, `sales.payment_method` e `payments.payment_method`. Os dois têm que mudar juntos, e a venda no crediário tem também a parcela em `receivables` (criada por `ReceivableService.create_for_sale`).

## Como foi feito
Script pontual (fora do repositório, em `scratchpad\corrige_pix_para_crediario.py` da sessão), rodado dentro do container `provador-backend` pelo stdin, usando o serviço do app. Modos: `conferir` (só lê), `ensaio` (grava e desfaz) e `aplicar` (commit único). Travas que recusam sem gravar: número da venda, cliente, valor, status concluída, forma PIX na venda e no pagamento, exatamente 1 pagamento, sem parcela, sem devolução, usuário administrador da loja, vencimento não passado.

Testes antes de tocar em produção (banco de teste descartável): conferir; 8 recusas (sufixo, cliente, valor, PIX misto, vencimento passado, usuário vendedor, venda que já é crediário, outra loja), todas sem gravar nada; ensaio com rollback; aplicação real; segunda aplicação recusada sem duplicar; leitura direta do banco; API local (Crediário e venda); texto e detalhes do Histórico pela função `describeAudit` do app.

Produção, na ordem: guarda LIVRE; cópia das linhas (`backup_prod_venda159_antes.json` na pasta da sessão); `conferir` (travas OK); `ensaio` (rollback, venda e pagamento seguiram PIX); guarda LIVRE de novo; `aplicar`.

```
python - --tenant 2 --sale 159 --suffix A31 --customer 68 --amount 79.90 --due 2026-12-30 --user-id 4 --modo aplicar
```

## Resultado em produção (leitura depois)
- `sales.payment_method` ON_ACCOUNT; pagamento 152 ON_ACCOUNT, 1 parcela, com a nota "Venda lançada como PIX por engano; era crediário. Corrigido em 10/12/2026 a pedido do Victor.".
- Parcela 89: 1/1, R$ 79,90, vence 30/12/2026, aberta, sem recebimento.
- Cliente 68: total gasto 511,53, 4 compras, 51,15 pontos (iguais aos de antes). A Luzia passa a dever R$ 511,53 no crediário em 5 parcelas abertas (A31 inclusive).
- Histórico: registro 1974 `SALE_PAYMENT_METHOD_CHANGED`, autor Victor (admin da loja 2), categoria Vendas.
- Seis outras parcelas da loja 2 apareceram como alteradas no mesmo intervalo (9, 14, 15, 16, 17, 34): são uso normal da loja (mudança de vencimento das parcelas 9 e 34 pelo "Mudar vencimento" recém publicado e um recebimento da Erika Mel), não do script.

## Como desfazer (se precisar)
Em uma transação, com os valores originais do arquivo de cópia:
```sql
begin;
update payments set payment_method = 'PIX', notes = null where id = 152 and sale_id = 159;
update sales set payment_method = 'PIX' where id = 159;
update receivables set is_active = false where id = 89 and sale_id = 159 and received_amount = 0;
commit;
```
O registro 1974 do Histórico fica como prova do que houve (não apagar). Se a parcela 89 já tiver recebimento, não desfazer assim.

## Segunda venda: #8C7 da Pamela Amiga
O pedido inicial ("também tem 10 reais de desconto e é crediário") não batia com o banco: a #8C7 (venda 146, loja 2, 04/12 13:47, cliente 24 Pamela Amiga) era PIX de R$ 69,90 sem desconto, e a #C3E da Pamela (venda 147, R$ 89,90 com R$ 10 de desconto) já era crediário. Perguntei, e o Victor respondeu "8C7 só muda pra crediário": só a forma de pagamento, valor e desconto intactos. Ele não deu vencimento nem parcelas; usei as da #C3E dela (1 parcela, 04/01/2027, 30 dias da venda) e avisei que o "Mudar vencimento" ajusta depois.

Mesmo roteiro (cópia das linhas em `backup_prod_venda146_antes.json`, conferir, guarda LIVRE, aplicar; o ensaio com rollback não foi repetido porque o código era o mesmo e o caminho já tinha sido provado no Postgres real minutos antes):
```
python - --tenant 2 --sale 146 --suffix 8C7 --customer 24 --amount 69.90 --due 2027-01-04 --user-id 4 --modo aplicar
```
Resultado: venda 146 e pagamento 139 em ON_ACCOUNT, parcela 90 (1/1, R$ 69,90, vence 04/01/2027, aberta), desconto 0,00 e total 69,90 como estavam, Pamela com 208,73 / 3 compras / 20,87 pontos (iguais aos de antes), registro 1975 no Histórico. A Pamela passa a dever R$ 159,80 (#C3E + #8C7). Nos 10 minutos da conferência só mudaram as linhas 146, 159, 139, 152, 89 e 90 e só existem as auditorias 1974 e 1975.

Desfazer a #8C7 (mesma lógica, com a cópia em `backup_prod_venda146_antes.json`):
```sql
begin;
update payments set payment_method = 'PIX', notes = null where id = 139 and sale_id = 146;
update sales set payment_method = 'PIX' where id = 146;
update receivables set is_active = false where id = 90 and sale_id = 146 and received_amount = 0;
commit;
```

## Pendente / não conferido
- Não conferi pelas telas de produção com login real (não uso credencial real); a conferência foi por leitura do banco de produção e pelo mesmo caminho no ambiente de teste.
- A frase do Histórico para essa ação sai genérica ("fez uma ação no sistema (sale payment method changed)"); os detalhes saem completos (Antes/Depois, Parcelas, Valor, Vencimento, Motivo). Se virar rotina, vale ter um caso próprio em `mobile/utils/auditText.ts`.
