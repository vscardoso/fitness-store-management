// Conta da troca nas telas (node scripts/test-exchange-view.mts)
import assert from 'node:assert/strict';
import {
  exchangeAccount, exchangeCreditOnSale, exchangeLeftSentences, legacyExchangeCredit, moneyParts, previewExchange, refundParts,
  refundSentences, splitExchange,
} from '../utils/exchangeView.ts';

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

const money = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;
const P = (o: Record<string, number>) => Object.entries(o).map(([method, amount]) => ({ method, amount }));

t('o que volta: vale e pontos na proporção, o resto na forma em que entrou, e a soma fecha', () => {
  assert.deepEqual(refundParts(P({ cash: 50, voucher: 30, loyalty_points: 20 }), 100, 100), [
    { method: 'voucher', amount: 30 }, { method: 'loyalty_points', amount: 20 }, { method: 'cash', amount: 50 }]);
  assert.deepEqual(refundParts(P({ cash: 30, pix: 70 }), 100, 50), [{ method: 'cash', amount: 15 }, { method: 'pix', amount: 35 }]);
  for (let i = 1; i < 400; i++) {
    const paid = { cash: (i * 7) % 90 + 0.33, pix: (i * 13) % 50 + 0.19, voucher: i % 3 ? (i * 5) % 40 : 0, loyalty_points: i % 4 ? 0 : 3.47 };
    const total = Object.values(paid).reduce((s, v) => s + v, 0);
    const refund = Math.round(total * ((i % 10) + 1) * 10) / 100;
    const sum = refundParts(P(paid), total, refund).reduce((s, p) => s + p.amount, 0);
    assert.ok(Math.abs(sum - refund) < 0.006, `${i}: ${sum} x ${refund}`);
  }
});
t('o que volta: o que abateu o crediário sai antes; venda toda no crediário já paga devolve em dinheiro', () => {
  assert.deepEqual(refundParts([], 100, 100, 100), []);
  assert.deepEqual(refundParts([], 200, 100, 40), [{ method: 'cash', amount: 60 }]);
  assert.deepEqual(refundParts(undefined, undefined, 80), [{ method: 'cash', amount: 80 }]);
});
t('troca por peça mais barata: só sai em dinheiro o que entrou em dinheiro', () => {
  assert.equal(splitExchange(refundParts(P({ pix: 100 }), 100, 100), 70).net, -30);
  const vale = splitExchange(refundParts(P({ voucher: 100 }), 100, 100), 70);
  assert.deepEqual([vale.net, vale.voucherUsed, vale.voucherLost], [0, 70, 30]);
  const pontos = splitExchange(refundParts(P({ loyalty_points: 100 }), 100, 100), 60);
  assert.deepEqual([pontos.net, pontos.pointsUsed, pontos.pointsBack], [0, 60, 40]);
  assert.equal(splitExchange(refundParts(P({ voucher: 50, cash: 50 }), 100, 100), 70).net, -30);
});
t('troca por peça mais cara ou igual: a diferença é a de sempre', () => {
  assert.equal(splitExchange(refundParts(P({ voucher: 60, cash: 40 }), 100, 100), 130).net, 30);
  assert.equal(splitExchange(refundParts(P({ cash: 99.9 }), 99.9, 99.9), 99.9).net, 0);
  assert.equal(moneyParts(refundParts(P({ voucher: 60, cash: 40 }), 100, 100)).length, 1);
});
t('frases da devolução dizem quanto sai em cada forma e o que não volta', () => {
  assert.deepEqual(refundSentences(refundParts(P({ cash: 20, pix: 30, voucher: 40, loyalty_points: 10 }), 100, 100), 0, money), [
    'Você devolve R$ 20,00 em dinheiro e R$ 30,00 no PIX.', 'R$ 10,00 voltam para a cliente em pontos.',
    'R$ 40,00 eram de Vale-compras e não voltam em dinheiro.']);
  assert.deepEqual(refundSentences([], 100, money), ['R$ 100,00 abatem as parcelas que a cliente ainda deve desta venda.']);
  assert.deepEqual(exchangeLeftSentences({ pointsBack: 0, voucherLost: 0 }, money), []);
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
