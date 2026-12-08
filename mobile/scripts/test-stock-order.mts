// Ordem da lista de Produtos: zerados sempre no fim. Rodar: node scripts/test-stock-order.mts
// Caso real (08/12/2026): "Vestido Esgotado" aparecia por último só porque V vem depois de R, S e T. Um zerado com nome
// no começo do alfabeto aparecia no meio da lista.
import assert from 'node:assert/strict';
import { sortZeroStockLast, stockKind } from '../utils/stockOrder.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const p = (name: string, total_stock: number, has_sales = false) => ({ name, total_stock, has_sales });
const nomes = (l: { name: string }[]) => l.map((x) => x.name);

t('classifica: com estoque, esgotado (vendeu e zerou) e só catálogo', () => {
  assert.equal(stockKind(p('A', 3)), 'in_stock');
  assert.equal(stockKind(p('A', 3, true)), 'in_stock');
  assert.equal(stockKind(p('A', 0, true)), 'sold_out');
  assert.equal(stockKind(p('A', 0, false)), 'catalog');
  assert.equal(stockKind({}), 'catalog');                                   // dado faltando = zerado que nunca vendeu
  assert.equal(stockKind({ total_stock: null, has_sales: null }), 'catalog');
});

t('o caso do print: zerado com nome do começo do alfabeto vai para o fim, não fica no meio', () => {
  const lista = [p('Alô Zerado', 0, true), p('Regata Blusa Tule', 10), p('Short Saia', 9), p('Top Nadador', 28), p('Vestido Esgotado', 0, true)];
  assert.deepEqual(nomes(sortZeroStockLast(lista)), ['Regata Blusa Tule', 'Short Saia', 'Top Nadador', 'Alô Zerado', 'Vestido Esgotado']);
});

t('três grupos: estoque, esgotado, só catálogo; cada um mantém a ordem A a Z que veio', () => {
  const lista = [p('Aaa catálogo', 0), p('Bbb esgotado', 0, true), p('Ccc estoque', 2), p('Ddd catálogo', 0), p('Eee esgotado', 0, true), p('Fff estoque', 7)];
  assert.deepEqual(nomes(sortZeroStockLast(lista)), ['Ccc estoque', 'Fff estoque', 'Bbb esgotado', 'Eee esgotado', 'Aaa catálogo', 'Ddd catálogo']);
});

t('não muda a lista original e aceita lista vazia', () => {
  const lista = [p('A', 0, true), p('B', 1)];
  sortZeroStockLast(lista);
  assert.deepEqual(nomes(lista), ['A', 'B']);
  assert.deepEqual(sortZeroStockLast([]), []);
});

t('tudo com estoque ou tudo zerado: a ordem que veio não muda', () => {
  const com = [p('A', 1), p('B', 2), p('C', 3)];
  assert.deepEqual(nomes(sortZeroStockLast(com)), ['A', 'B', 'C']);
  const zero = [p('A', 0, true), p('B', 0, true)];
  assert.deepEqual(nomes(sortZeroStockLast(zero)), ['A', 'B']);
});
console.log(`${n} testes ok`);
