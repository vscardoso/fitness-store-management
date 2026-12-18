// Linha de cada vendedor nos relatórios de vendas (node scripts/test-seller-line.mts)
import assert from 'node:assert/strict';
import { sellerLine } from '../utils/sellerLine.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }
const money = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;

t('vendedor com vendas: como sempre', () => {
  assert.equal(sellerLine({ sales: 110, average_ticket: 231.61 }, money), '110 vendas · ticket médio R$ 231,61');
  assert.equal(sellerLine({ sales: 1, exchanges: 0, average_ticket: 99.9 }, money), '1 venda · ticket médio R$ 99,90');
});

t('só troca no período (caso do Victor, 18/12/2026): diz que é troca e não mostra ticket médio de zero venda', () => {
  const s = sellerLine({ sales: 0, exchanges: 1, average_ticket: 0 }, money);
  assert.equal(s, '0 vendas · 1 troca');
  assert.ok(!s.includes('ticket'));
});

t('venda e troca juntas: as duas aparecem, plural certo', () => {
  assert.equal(sellerLine({ sales: 19, exchanges: 2, average_ticket: 172.53 }, money), '19 vendas · 2 trocas · ticket médio R$ 172,53');
  assert.equal(sellerLine({ sales: 3, exchanges: 1, average_ticket: 10 }, money), '3 vendas · 1 troca · ticket médio R$ 10,00');
});

t('servidor antigo sem o campo de trocas (undefined ou null) funciona como zero troca', () => {
  assert.equal(sellerLine({ sales: 5, average_ticket: 20 }, money), '5 vendas · ticket médio R$ 20,00');
  assert.equal(sellerLine({ sales: 5, exchanges: null, average_ticket: 20 }, money), '5 vendas · ticket médio R$ 20,00');
});

t('sem nenhuma venda nem troca: só "0 vendas"', () => {
  assert.equal(sellerLine({ sales: 0, average_ticket: 0 }, money), '0 vendas');
});

t('sem "(s)" e sem travessão', () => {
  for (const x of [sellerLine({ sales: 1, exchanges: 1, average_ticket: 1 }, money), sellerLine({ sales: 2, exchanges: 2, average_ticket: 1 }, money)]) {
    assert.ok(!/\(s\)|—|–/.test(x), x);
  }
});

console.log(`\n${passed} testes da linha de vendedor passaram`);
