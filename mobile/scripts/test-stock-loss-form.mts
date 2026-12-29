// Teste de utils/stockLossForm.ts: node scripts/test-stock-loss-form.mts
import assert from 'node:assert/strict';
import { lossEffect, lossMissing, lossReady, overStock, overStockText, undoLossEffect, type LossForm } from '../utils/stockLossForm.ts';

const ok: LossForm = { hasProduct: true, needsVariant: false, quantity: 2, unitCost: 45, validDate: true, takeFromStock: true, inStock: 3 };
assert.deepEqual(lossMissing(ok), []);
assert.equal(lossReady(ok), true);
console.log('ok completo');

assert.deepEqual(lossMissing({ ...ok, hasProduct: false, quantity: 0, unitCost: 0, validDate: false }),
  ['a peça', 'quantas peças se perderam', 'o custo de cada peça', 'o dia']);
assert.deepEqual(lossMissing({ ...ok, needsVariant: true }), ['a cor e o tamanho']);
assert.equal(lossReady({ ...ok, needsVariant: true }), false);
console.log('ok diz o que falta');

// passa do estoque: trava só se for tirar do estoque
assert.equal(overStock({ ...ok, quantity: 4 }), true);
assert.equal(lossReady({ ...ok, quantity: 4 }), false);
assert.match(overStockText({ ...ok, quantity: 4 })!, /só 3 peças/);
assert.match(overStockText({ ...ok, inStock: 1 })!, /só 1 peça desta/);
assert.match(overStockText({ ...ok, inStock: 0 })!, /zerada/);
assert.equal(lossReady({ ...ok, quantity: 4, takeFromStock: false }), true);
assert.equal(overStockText(ok), null);
assert.equal(lossReady({ ...ok, inStock: null }), true);   // saldo ainda carregando: quem decide é o servidor
console.log('ok estoque');

assert.equal(lossEffect(ok, 'R$ 90,00'), 'R$ 90,00 entram como gasto da loja e 2 peças saem do estoque.');
assert.equal(lossEffect({ ...ok, quantity: 1 }, 'R$ 45,00'), 'R$ 45,00 entram como gasto da loja e 1 peça sai do estoque.');
assert.equal(lossEffect({ ...ok, takeFromStock: false }, 'R$ 90,00'), 'R$ 90,00 entram como gasto da loja. O estoque não muda.');
assert.equal(undoLossEffect(1, 'R$ 45,00'), '1 peça volta ao estoque e o gasto de R$ 45,00 some do mês.');
assert.match(undoLossEffect(0, 'R$ 45,00'), /O estoque não muda/);
console.log('ok textos');
console.log('4 testes passaram');
