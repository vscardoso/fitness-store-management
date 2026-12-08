// Testes da venda das peças que ficaram num condicional. Rodar: node scripts/test-conditional-checkout.mts
import assert from 'node:assert/strict';
import {
  allPiecesDecided, cartProductFor, checkoutNote, decisionCounts, keptLines, keptTotals, pieceStatus, returnItems, variantLabel,
} from '../utils/conditionalCheckout.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

const piece = (o: Record<string, unknown> = {}) => ({
  id: 1, product_id: 10, variant_id: 100, quantity_sent: 3, unit_price: 59.9,
  product_name: 'Bermuda Bolso', product_sku: 'BER', variant_sku: 'BER-AM-G', variant_size: 'G', variant_color: 'Amarelo', variant_code: '#001-3',
  ...o,
}) as any;
const draft = (k = 0, r = 0, d = 0, l = 0, notes = '') => ({ quantity_kept: k, quantity_returned: r, quantity_damaged: d, quantity_lost: l, notes });

t('rótulo da variação: tamanho / cor, ou nada quando não há', () => {
  assert.equal(variantLabel({ variant_size: 'G', variant_color: 'Amarelo' }), 'G / Amarelo');
  assert.equal(variantLabel({ variant_size: 'G', variant_color: null }), 'G');
  assert.equal(variantLabel({}), undefined);
});

t('só entra no carrinho o que ficou, na ordem do envio', () => {
  const pieces = [piece({ id: 1 }), piece({ id: 2, product_id: 11, variant_id: 101 }), piece({ id: 3, product_id: 12, variant_id: 102 })];
  const lines = keptLines(pieces, { 1: draft(2, 1), 2: draft(0, 3), 3: draft(1, 0, 1, 1) });
  assert.deepEqual(lines.map((l) => [l.piece.id, l.quantity]), [[1, 2], [3, 1]]);
});

t('peça sem rascunho fica de fora (nunca vira venda)', () => {
  assert.equal(keptLines([piece()], {}).length, 0);
});

t('total em centavos exatos, sem 359.5999 de ponto flutuante', () => {
  const pieces = [piece({ id: 1, unit_price: 59.9 }), piece({ id: 2, unit_price: 99.9 })];
  const r = keptTotals(pieces, { 1: draft(3), 2: draft(1) });
  assert.equal(r.count, 4);
  assert.equal(r.totalCents, 5990 * 3 + 9990);
});

t('nada ficou: total zero e nenhuma linha', () => {
  const r = keptTotals([piece()], { 1: draft(0, 3) });
  assert.deepEqual(r, { count: 0, totalCents: 0 });
});

t('só está pronto quando TODAS as peças foram decididas por inteiro', () => {
  const pieces = [piece({ id: 1, quantity_sent: 2 }), piece({ id: 2, quantity_sent: 1 })];
  assert.equal(allPiecesDecided(pieces, { 1: draft(1, 1), 2: draft(0, 1) }), true);
  assert.equal(allPiecesDecided(pieces, { 1: draft(1, 0), 2: draft(0, 1) }), false);   // falta 1 da peça 1
  assert.equal(allPiecesDecided(pieces, { 1: draft(1, 1) }), false);                  // peça 2 sem rascunho
  assert.equal(allPiecesDecided(pieces, { 1: draft(2, 1), 2: draft(0, 1) }), false);  // passou do enviado
});

t('destino principal da peça', () => {
  assert.equal(pieceStatus(draft(1, 2)), 'KEPT');
  assert.equal(pieceStatus(draft(0, 2)), 'RETURNED');
  assert.equal(pieceStatus(draft(0, 0, 1)), 'DAMAGED');
  assert.equal(pieceStatus(draft(0, 0, 0, 1)), 'LOST');
  assert.equal(pieceStatus(draft()), 'SENT');
});

t('process-return leva TODAS as peças do envio (o que voltou também), com as quantidades e a observação', () => {
  const pieces = [piece({ id: 1 }), piece({ id: 2, product_id: 11 })];
  const items = returnItems(pieces, { 1: draft(2, 1, 0, 0, 'ficou com a cor errada'), 2: draft(0, 3) });
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { id: 1, quantity_kept: 2, quantity_returned: 1, quantity_damaged: 0, quantity_lost: 0, status: 'KEPT', notes: 'ficou com a cor errada' });
  assert.deepEqual(items[1], { id: 2, quantity_kept: 0, quantity_returned: 3, quantity_damaged: 0, quantity_lost: 0, status: 'RETURNED', notes: undefined });
});

t('a soma do que ficou, voltou, estragou e perdeu fecha com o enviado em cada linha', () => {
  const pieces = [piece({ id: 1, quantity_sent: 4 })];
  const [it] = returnItems(pieces, { 1: draft(1, 1, 1, 1) });
  assert.equal(it.quantity_kept + it.quantity_returned + it.quantity_damaged + it.quantity_lost, 4);
});

t('produto do carrinho: nome, código da etiqueta, preço do envio e a variação (cart_key v_<id>)', () => {
  const [line] = keptLines([piece({ unit_price: 49.9 })], { 1: draft(2) });
  const p = cartProductFor(line);
  assert.equal(p.id, 10);
  assert.equal(p.name, 'Bermuda Bolso');
  assert.equal(p.sku, 'BER-AM-G');
  assert.equal(p.display_code, '#001-3');
  assert.equal(p.price, 49.9);
  assert.equal(p.variant_id, 100);
  assert.equal(p.variant_label, 'G / Amarelo');
});

t('peça sem variação nem nome: usa o que há, sem quebrar', () => {
  const [line] = keptLines([piece({ variant_id: null, variant_sku: null, variant_size: null, variant_color: null, variant_code: null, product_name: null })], { 1: draft(1) });
  const p = cartProductFor(line);
  assert.equal(p.name, 'Produto #10');
  assert.equal(p.sku, 'BER');
  assert.equal(p.variant_id, undefined);
  assert.equal(p.variant_label, undefined);
  assert.equal(p.display_code, undefined);
});

t('contagem por destino soma todas as linhas', () => {
  const pieces = [piece({ id: 1, quantity_sent: 4 }), piece({ id: 2, quantity_sent: 2 }), piece({ id: 3 })];
  const c = decisionCounts(pieces, { 1: draft(1, 1, 1, 1), 2: draft(2) });
  assert.deepEqual(c, { kept: 3, returned: 1, damaged: 1, lost: 1 });
});

t('frase do checkout: singular, plural e só o que existe', () => {
  assert.equal(checkoutNote({ kept: 1, returned: 0, damaged: 0, lost: 0 }), 'Ficou com 1 peça.');
  assert.equal(checkoutNote({ kept: 3, returned: 2, damaged: 0, lost: 0 }), 'Ficou com 3 peças. As outras 2 voltam ao estoque quando você concluir.');
  assert.equal(checkoutNote({ kept: 2, returned: 1, damaged: 0, lost: 0 }), 'Ficou com 2 peças. A outra volta ao estoque quando você concluir.');
  assert.equal(checkoutNote({ kept: 2, returned: 0, damaged: 1, lost: 0 }), 'Ficou com 2 peças. 1 peça danificada ou perdida vira prejuízo.');
  assert.equal(checkoutNote({ kept: 2, returned: 0, damaged: 1, lost: 2 }), 'Ficou com 2 peças. 3 peças danificadas ou perdidas viram prejuízo.');
  assert.ok(!/—|--/.test(checkoutNote({ kept: 2, returned: 3, damaged: 1, lost: 1 })));
});

console.log(`${n} testes ok`);
