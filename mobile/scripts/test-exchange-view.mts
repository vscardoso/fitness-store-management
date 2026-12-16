// Conta da troca nas telas (node scripts/test-exchange-view.mts)
import assert from 'node:assert/strict';
import { exchangeAccount, exchangeCreditOnSale, legacyExchangeCredit, previewExchange } from '../utils/exchangeView.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

t('prévia: venda sem crediário em aberto não abate nada, o valor devolvido vira crédito nas peças novas', () => {
  assert.deepEqual(previewExchange(99.9, 239.8, 0), { abate: 0, credit: 99.9, netToPay: 139.9 });
  assert.deepEqual(previewExchange(99.9, 239.8, undefined), { abate: 0, credit: 99.9, netToPay: 139.9 });
  assert.deepEqual(previewExchange(99.9, 239.8, null), { abate: 0, credit: 99.9, netToPay: 139.9 });
});
t('prévia: caso da Fernanda, o devolvido abate as parcelas e as peças novas vão inteiras', () => {
  assert.deepEqual(previewExchange(99.9, 239.8, 199.8), { abate: 99.9, credit: 0, netToPay: 239.8 });
});
t('prévia: abate só o que falta receber e o resto vira crédito', () => {
  assert.deepEqual(previewExchange(100, 240, 50), { abate: 50, credit: 50, netToPay: 190 });
});
t('prévia: peça nova mais barata com crediário em aberto não dá diferença negativa', () => {
  assert.deepEqual(previewExchange(100, 60, 200), { abate: 100, credit: 0, netToPay: 60 });
  assert.deepEqual(previewExchange(100, 60, 0), { abate: 0, credit: 100, netToPay: -40 });
});
t('prévia: centavos não sobram em ponto flutuante', () => {
  const p = previewExchange(0.1 + 0.2, 0.3, 0);
  assert.equal(p.netToPay, 0);
  assert.equal(p.credit, 0.3);
});
t('prévia: teto negativo ou inválido vale zero', () => {
  assert.equal(previewExchange(50, 80, -10).abate, 0);
  assert.equal(previewExchange(50, 80, Number.NaN).abate, 0);
});

t('conta da troca nova fecha: peças novas, sem crédito que sobrou, igual ao resultado', () => {
  const a = exchangeAccount({ total_refund: 99.9, receivable_abated: 99.9, net_amount: 239.8 }, 239.8);
  assert.deepEqual(a, { net: 239.8, abated: 99.9, credit: 0, newTotal: 239.8, closes: true });
});
t('conta da troca antiga fecha: peças novas menos o valor devolvido', () => {
  const a = exchangeAccount({ total_refund: 99.9, receivable_abated: 0, net_amount: 139.9 }, 239.8);
  assert.equal(a.credit, 99.9);
  assert.equal(a.closes, true);
  assert.equal(exchangeAccount({ total_refund: 99.9, net_amount: 139.9 }, 239.8).closes, true);   // sem o campo = 0
});
t('conta com crédito parcial e com devolução da loja fecha', () => {
  assert.equal(exchangeAccount({ total_refund: 100, receivable_abated: 50, net_amount: 190 }, 240).closes, true);
  const neg = exchangeAccount({ total_refund: 99.9, receivable_abated: 0, net_amount: -40 }, 59.9);
  assert.equal(neg.closes, true);
  assert.equal(neg.net, -40);
});
t('conta que não fecha ou sem total das peças novas não mostra a conta', () => {
  assert.equal(exchangeAccount({ total_refund: 99.9, receivable_abated: 0, net_amount: 139.9 }, 250).closes, false);
  assert.equal(exchangeAccount({ total_refund: 99.9, receivable_abated: 0, net_amount: 139.9 }, null).closes, false);
  assert.equal(exchangeAccount({ total_refund: 99.9, receivable_abated: 0, net_amount: 139.9 }, undefined).closes, false);
});

t('venda da troca: crédito do que voltou é o total menos o que foi pago ou foi para o crediário', () => {
  assert.equal(exchangeCreditOnSale(239.8, [{ amount: 139.9 }]), 99.9);
  assert.equal(exchangeCreditOnSale(239.8, [{ amount: 100 }, { amount: 39.9 }]), 99.9);   // 239,80 - (100 + 39,90)
});
t('venda da troca nova já fecha: sem linha de crédito', () => {
  assert.equal(exchangeCreditOnSale(239.8, [{ amount: 239.8 }]), 0);
  assert.equal(exchangeCreditOnSale(239.8, []), 0);
  assert.equal(exchangeCreditOnSale(100, [{ amount: 100.004 }]), 0);
});

t('troca antiga: explica na venda original só enquanto ela tem parcela em aberto', () => {
  const rets = [{ total_refund: 99.9, receivable_abated: 0, exchange_sale_id: 172 }];
  assert.equal(legacyExchangeCredit(rets, 'open'), 99.9);
  assert.equal(legacyExchangeCredit(rets, 'overdue'), 99.9);
  assert.equal(legacyExchangeCredit(rets, 'paid'), 0);
  assert.equal(legacyExchangeCredit(rets, null), 0);
  assert.equal(legacyExchangeCredit(rets, undefined), 0);
});
t('troca nova (abateu as parcelas) e devolução seca não geram o aviso', () => {
  assert.equal(legacyExchangeCredit([{ total_refund: 99.9, receivable_abated: 99.9, exchange_sale_id: 172 }], 'open'), 0);
  assert.equal(legacyExchangeCredit([{ total_refund: 50, receivable_abated: 0, exchange_sale_id: null }], 'open'), 0);
  assert.equal(legacyExchangeCredit([], 'open'), 0);
});
t('duas trocas antigas na mesma venda somam', () => {
  const rets = [
    { total_refund: 30, receivable_abated: 0, exchange_sale_id: 5 },
    { total_refund: 20.5, receivable_abated: 0, exchange_sale_id: 6 },
    { total_refund: 10, receivable_abated: 0, exchange_sale_id: null },
  ];
  assert.equal(legacyExchangeCredit(rets, 'open'), 50.5);
});

console.log(`\n${passed} testes da conta da troca passaram`);
