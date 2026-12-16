// Cartão e resumo da lista de vendas (node scripts/test-sale-list-view.mts)
import assert from 'node:assert/strict';
import { exchangeOriginText, piecesText, shortSaleNumber, summaryLine } from '../utils/saleListView.ts';
import { FLAG_CHIPS, FLAG_GROUPS, NO_FLAGS, activeChips, toggleChip } from '../utils/salesFilters.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }
const money = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;

t('número curto da venda', () => {
  assert.equal(shortSaleNumber('VENDA-20261208154941772-F89'), '#F89');
  assert.equal(shortSaleNumber('123'), '#123');
  assert.equal(shortSaleNumber(''), '');
  assert.equal(shortSaleNumber(null), '');
});
t('venda criada por troca mostra de qual venda veio', () => {
  assert.equal(exchangeOriginText('Troca da venda VENDA-20261210120412657-302'), 'Troca da #302');
  assert.equal(exchangeOriginText('  Troca da venda VENDA-20261210120412657-302  '), 'Troca da #302');
  assert.equal(exchangeOriginText('Cliente pediu embrulho'), '');
  assert.equal(exchangeOriginText(''), '');
  assert.equal(exchangeOriginText(null), '');
  assert.equal(exchangeOriginText(undefined), '');
});
t('peças da venda', () => {
  assert.equal(piecesText({ items: [{ quantity: 1 }] }), '1 peça');
  assert.equal(piecesText({ items: [{ quantity: 2 }, { quantity: 1 }] }), '3 peças');
  assert.equal(piecesText({ items: [] }), '');
  assert.equal(piecesText({}), '');
});
t('linha do resumo', () => {
  assert.equal(summaryLine({ sales_count: 38, average_ticket: 238.24, returns_count: 0, refunds: 0 }, money), '38 vendas · ticket médio R$ 238,24');
  assert.equal(summaryLine({ sales_count: 1, average_ticket: 99.9, returns_count: 1, refunds: 39.9 }, money), '1 venda · ticket médio R$ 99,90 · 1 devolução (R$ 39,90)');
  assert.equal(summaryLine({ sales_count: 0, average_ticket: 0, returns_count: 0, refunds: 0 }, money), '0 vendas');
});
t('folha de filtros cobre todos os filtros, uma vez cada', () => {
  const ids = FLAG_GROUPS.flatMap((g) => g.ids).sort();
  assert.deepEqual(ids, FLAG_CHIPS.map((c) => c.id).sort());
});
t('filtros ligados na ordem da folha', () => {
  let f = toggleChip(NO_FLAGS, FLAG_CHIPS.find((c) => c.id === 'pay-pix')!);
  f = toggleChip(f, FLAG_CHIPS.find((c) => c.id === 'fiado-overdue')!);
  assert.deepEqual(activeChips(f).map((c) => c.id), ['fiado-overdue', 'pay-pix']);
  assert.deepEqual(activeChips(NO_FLAGS), []);
});

console.log(`\n${passed} testes da lista de vendas passaram`);
