// Frases embaixo do saldo de cada conta no Financeiro. Rodar: node scripts/test-account-hint.mts
// Pedido do Victor (08/12/2026): "essas frases estão ruins" (dinheiro em espécie, cai terça, recebe o PIX, conferindo)
// e "Nubank já sabe que é conta": só entra frase que o nome e o ícone da conta não dizem.
import assert from 'node:assert/strict';
import { accountHint, hintForSpeech } from '../utils/accountHint.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const terca = { weekday: 'terça', expected_on: '2026-12-08' };

t('gaveta: só diz algo quando o caixa está aberto ("caixa aberto", não "conferindo")', () => {
  assert.equal(accountHint({ kind: 'cash' }, { cashOpen: true }), 'caixa aberto');
  assert.equal(accountHint({ kind: 'cash' }), '');
});

t('maquininha: diz para onde o dinheiro vai e quando, com a data em linha própria', () => {
  const dica = accountHint({ kind: 'card' }, { nextCard: terca });
  assert.equal(dica, 'cai no banco\nterça, 08/12');
  assert.equal(hintForSpeech(dica), 'cai no banco terça, 08/12');
});

t('maquininha sem data prevista: sem frase (o nome já diz "a receber")', () => {
  assert.equal(accountHint({ kind: 'card' }), '');
  assert.equal(accountHint({ kind: 'card' }, { nextCard: null }), '');
});

t('banco: só o que recebe o PIX tem frase; conta comum não diz que é conta', () => {
  assert.equal(accountHint({ kind: 'bank', receives_pix: true }), 'onde entra o PIX');
  assert.equal(accountHint({ kind: 'bank', receives_pix: false }), '');
  assert.equal(accountHint({ kind: 'bank' }), '');
});

t('nenhuma frase usa as palavras reprovadas nem repete "conta no banco"', () => {
  const todas = [
    accountHint({ kind: 'cash' }), accountHint({ kind: 'cash' }, { cashOpen: true }),
    accountHint({ kind: 'card' }), accountHint({ kind: 'card' }, { nextCard: terca }),
    accountHint({ kind: 'bank', receives_pix: true }), accountHint({ kind: 'bank' }),
  ].join(' | ');
  for (const ruim of ['espécie', 'conferindo', 'recebe o PIX', 'conta no banco', 'notas e moedas']) assert.ok(!todas.includes(ruim), `ainda tem "${ruim}"`);
});
console.log(`${n} testes ok`);
