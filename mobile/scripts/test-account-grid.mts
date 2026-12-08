// Grade das contas em "Dinheiro agora". Rodar: node scripts/test-account-grid.mts
// Caso real (08/12/2026): no celular (309 px úteis) Gaveta e Maquininha ficavam lado a lado e o Nubank virava uma faixa
// inteira sozinha embaixo; no computador os três ficavam em colunas iguais.
import assert from 'node:assert/strict';
import { accountColumns, accountTileWidth } from '../utils/accountGrid.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

/** Linhas que a grade desenha: quantos quadros em cada uma. */
const linhas = (width: number, count: number) => {
  const cols = accountColumns(width, count);
  const out: number[] = [];
  for (let left = count; left > 0; left -= cols) out.push(Math.min(cols, left));
  return out;
};

t('celular (309 px) com 3 contas: as 3 lado a lado, nenhuma faixa sozinha', () => {
  assert.deepEqual(linhas(309, 3), [3]);
});

t('celular estreito (254 px) com 3 contas: 2 e 1 (o da última linha é centralizado pelo estilo)', () => {
  assert.deepEqual(linhas(254, 3), [2, 1]);
});

t('4 contas viram 2x2, não 3 + 1', () => {
  assert.deepEqual(linhas(309, 4), [2, 2]);
});

t('5 e 6 contas: 3 + 2 e 3 + 3', () => {
  assert.deepEqual(linhas(309, 5), [3, 2]);
  assert.deepEqual(linhas(309, 6), [3, 3]);
});

t('1 e 2 contas', () => {
  assert.deepEqual(linhas(309, 1), [1]);
  assert.deepEqual(linhas(309, 2), [2]);
  assert.deepEqual(linhas(309, 0), []);
});

t('antes da medida (largura 0) usa até 3 colunas', () => {
  assert.equal(accountColumns(0, 3), 3);
  assert.equal(accountColumns(0, 5), 3);
  assert.equal(accountColumns(Number.NaN, 4), 3);
});

t('largura de cada quadro: divide o que sobra do espaço entre as colunas', () => {
  assert.equal(accountTileWidth(309, 3), 97);                    // (309 - 2 x 8) / 3 = 97,67
  assert.ok(accountTileWidth(309, 3) * 3 + 2 * 8 <= 309, 'a soma nunca passa da linha');
});

t('tela larga: quadro não passa de 220 px (não estica)', () => {
  assert.equal(accountTileWidth(800, 3), 220);
  assert.deepEqual(linhas(800, 3), [3]);
});
console.log(`${n} testes ok`);
