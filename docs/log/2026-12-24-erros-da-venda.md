# 24/12/2026: erros da venda

Pedido do Victor: arrumar os erros de venda achados na varredura de telas, sem quebrar o pagamento com 2 meios.
Situação: em produção desde 24/12/2026, 12:34 (commit 3085d51d), conferido no arquivo publicado. Só app; nada mudou no servidor nem no banco.

## O que mudou

| Erro | Causa | Correção |
|---|---|---|
| "Só Dinheiro" aceitava entregue menor que o total (10 em 59,90) e gravava 59,90 em dinheiro | o campo "Quanto a cliente entregou" só calculava troco | não confirma, diz quanto falta e oferece "Pagar o resto de outro jeito", que abre os 2 meios com o dinheiro já lançado |
| Troco sumia na tela "Venda concluída" | o troco saía dos pagamentos, não do dinheiro entregue | uma conta só (`cashDelivery` em `utils/paymentBalance.ts`) para o troco da tela e da conclusão |
| Condicional criada em dobro | o botão só desligava no redesenho seguinte; fechar o aviso por X ou Esc voltava ao formulário | trava no primeiro toque; fechar o aviso leva ao envio criado; erro do servidor libera tentar de novo |
| Vendas no computador ignorava a venda com devolução parcial | somava `total_amount` da lista na tela | usa `/sales/period-summary`, a mesma conta do celular; a linha mostra o que ficou e "era R$ X" |
| Tocar em Débito depois de outra forma apagava o pagamento e abria "Pagamento completo" | lia o total pago antigo logo depois de limpar | tocar numa forma troca o pagamento pelo total dela |
| "Desconto CASH (7.00%)" | mostrava o código do servidor | "Desconto no Dinheiro (7%)" |
| Crediário 7x mostrava 15,69 e gravava 15,68 (última 15,72) | dividia sem a regra dos centavos | mostra a parcela que o servidor grava |
| Crediário nos 2 meios sem cliente só falhava ao confirmar | faltava a checagem ao adicionar | avisa na hora |
| Venda de condicional recusada dizia "Não deu para confirmar" | lia `error.response`, que o `api.ts` não repassa | recusa (4xx) diz que nada foi salvo; queda ou 5xx manda conferir em Condicionais |

O campo de dinheiro entregue continua opcional: em branco, a venda confirma como antes.

## Como foi conferido

- `npx tsc --noEmit`: 0 erros. Testes do `npm test`: 84 de 84 (casos novos em `scripts/test-payment-balance.mts`).
- App de teste no navegador, conferindo a venda gravada pela API: só dinheiro (menor, maior e em branco), 2 meios digitados
  à mão e pelo botão novo, troca entre formas, desconto de 7% (55,71 confirma, 55,70 não), crediário 7x.
- Condicional: três toques no mesmo instante geram 1 pedido e 1 envio; recusa simulada e nova tentativa; Esc no aviso.
- Venda de condicional: recusa 400, erro 500 e venda com troco.
- Vendas: computador, celular e uma conta feita à parte deram R$ 14.722,31 em 16 vendas, 2 com devolução.
- Larguras: Finalizar Venda em 320, 390, 768 e 1280; Vendas em 1024, 1100, 1140, 1280, 1440 e 1920. Sem rolagem lateral.

## Não conferido

Celular de verdade, iPhone, maquininha, PIX com QR Code, perfis de vendedor e caixa.

## Ficou de fora

- Comprovante e ficha da venda não mostram parcelas e vencimentos do crediário (precisa do servidor).
- Ficha da venda com devolução parcial: total, custo e lucro não fecham.
- Condicional com saída "agora" nasce "Não saiu na hora"; volta antes da ida mostra prazo negativo.
- `app/(tabs)/conditional/*` é área combinada com a nuvem (`docs/COORDENACAO.md`): conferir a `main` antes de enviar.
