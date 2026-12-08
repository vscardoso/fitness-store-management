// Saldo do pagamento em centavos exatos. Rodar: node scripts/test-payment-balance.mts
// Caso real (07/12/2026): total 239,60, crédito 2x de 100,00 = 200,00, o lojista digita 39,60 no débito e o app
// dizia "Valor excede total" porque 239.6 - 200 = 39.599999999999994 em ponto flutuante.
import assert from 'node:assert/strict';
import { balanceToPay, coversTotal, exceedsBalance, sumPaid } from '../utils/paymentBalance.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

t('prova do problema: a conta solta em ponto flutuante erra', () => {
  assert.notEqual(239.6 - 200, 39.6);
  assert.ok(39.6 > 239.6 - 200, 'sem centavos exatos o valor certo parecia exceder');
});

t('caso do print: falta 39,60 e digitar 39,60 NÃO excede', () => {
  const restante = balanceToPay(239.6, 200);
  assert.equal(restante, 39.6);
  assert.equal(exceedsBalance(39.6, restante), false);
});

t('digitar 1 centavo a mais excede, 1 centavo a menos não', () => {
  const restante = balanceToPay(239.6, 200);
  assert.equal(exceedsBalance(39.61, restante), true);
  assert.equal(exceedsBalance(39.59, restante), false);
});

t('soma dos pagamentos em centavos exatos', () => {
  assert.equal(sumPaid([100, 100, 39.6]), 239.6);
  assert.equal(sumPaid([0.1, 0.2]), 0.3);
  assert.equal(sumPaid([]), 0);
  assert.equal(sumPaid([33.33, 33.33, 33.34]), 100);
});

t('cobre o total quando a soma fecha, sem o erro de 1 centavo fantasma', () => {
  assert.equal(coversTotal(239.6, sumPaid([100, 100, 39.6])), true);
  assert.equal(coversTotal(0.3, sumPaid([0.1, 0.2])), true);
  assert.equal(coversTotal(239.6, sumPaid([100, 100, 39.59])), false);
});

t('passou do total: o saldo vira troco (negativo), zero quando fecha', () => {
  assert.equal(balanceToPay(100, 100), 0);
  assert.equal(balanceToPay(100, 150), -50);
  assert.equal(balanceToPay(54.9, 60), -5.1);
});

t('varredura: qualquer total e divisão em duas partes fecha sem sobrar nem faltar centavo', () => {
  let ruins = 0;
  for (let c = 1; c <= 100000; c += 37) {
    const total = c / 100;
    const primeira = Math.round(c / 3) / 100;
    const restante = balanceToPay(total, primeira);
    if (exceedsBalance(restante, restante)) ruins += 1;
    if (!coversTotal(total, sumPaid([primeira, restante]))) ruins += 1;
  }
  assert.equal(ruins, 0);
});

console.log(`${n} testes ok`);
