// Fila de tamanhos no Receber compra: escolhidos primeiro, e a linha "Mesma quantidade" só com 2+ tamanhos.
// Rodar: node scripts/test-size-chips.mts
import assert from 'node:assert/strict';
import { chipsSelectedFirst, showSameQtyRow } from '../utils/sizeChips.ts';

let n = 0;
const t = (nome: string, fn: () => void) => { fn(); n++; console.log('ok', nome); };

// a mesma ordem natural dos cartões (versão simples do sortSizes: P, M, G, GG, depois números)
const RANK = ['P', 'M', 'G', 'GG', 'G3'];
const natural = (xs: string[]) => [...xs].sort((a, b) => {
  const ra = RANK.indexOf(a), rb = RANK.indexOf(b);
  const va = ra >= 0 ? ra : 100 + Number(a), vb = rb >= 0 ? rb : 100 + Number(b);
  return va - vb;
});
const OPCOES = ['G3', 'ÚNICO', 'P', 'M', 'G', 'GG', '44'];

t('nada escolhido: tudo no resto, ordem original', () => {
  const r = chipsSelectedFirst(OPCOES, []);
  assert.deepEqual(r.chosen, []);
  assert.deepEqual(r.rest, OPCOES);
});

t('o 44 (que estava no fim) vai para o começo', () => {
  const r = chipsSelectedFirst(OPCOES, ['44']);
  assert.deepEqual(r.chosen, ['44']);
  assert.deepEqual(r.rest, ['G3', 'ÚNICO', 'P', 'M', 'G', 'GG']);
});

t('escolhidos na ordem natural (a dos cartões), mesmo marcados fora de ordem', () => {
  const r = chipsSelectedFirst(OPCOES, ['GG', '44', 'P'], natural);
  assert.deepEqual(r.chosen, ['P', 'GG', '44']);
  assert.deepEqual(r.rest, ['G3', 'ÚNICO', 'M', 'G']);
});

t('sem a função de ordem, vale a ordem da lista', () => {
  const r = chipsSelectedFirst(OPCOES, ['GG', '44', 'P']);
  assert.deepEqual(r.chosen, ['P', 'GG', '44']);
});

t('tudo escolhido: resto vazio (a tela não desenha o risco)', () => {
  const r = chipsSelectedFirst(OPCOES, [...OPCOES], natural);
  assert.equal(r.rest.length, 0);
  assert.equal(r.chosen.length, OPCOES.length);
});

t('escolhido que não existe nas opções é ignorado; repetido não duplica', () => {
  const r = chipsSelectedFirst(['P', 'M', 'P'], ['XG', 'M', 'M']);
  assert.deepEqual(r.chosen, ['M']);
  assert.deepEqual(r.rest, ['P']);
});

t('não muda as listas de entrada', () => {
  const op = [...OPCOES], se = ['44', 'P'];
  chipsSelectedFirst(op, se, natural);
  assert.deepEqual(op, OPCOES);
  assert.deepEqual(se, ['44', 'P']);
});

t('"Mesma quantidade": some com um tamanho só ou sem tamanho', () => {
  assert.equal(showSameQtyRow(['44']), false);
  assert.equal(showSameQtyRow(['—']), false);
  assert.equal(showSameQtyRow([]), false);
});

t('"Mesma quantidade": aparece com 2 ou mais tamanhos', () => {
  assert.equal(showSameQtyRow(['P', 'M']), true);
  assert.equal(showSameQtyRow(['P', 'M', 'G', '44']), true);
});

console.log(`${n} testes ok`);
