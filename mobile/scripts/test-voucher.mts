// Regras do Vale-compras no checkout. Rodar: node scripts/test-voucher.mts
import assert from 'node:assert/strict';
import { maskCurrencyBR, unmaskCurrency } from '../utils/priceFormatter.ts';
import { VOUCHER_NOTE_MIN, voucherProblem } from '../utils/voucher.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

/** Digita tecla por tecla, como o campo faz: cada onChangeText recebe o texto anterior mais o dígito novo. */
const digita = (teclas: string) => teclas.split('').reduce((txt, k) => maskCurrencyBR(txt + k), '');

t('máscara de reais no campo do vale: cada dígito vira centavo', () => {
  assert.equal(digita('1'), '0,01');
  assert.equal(digita('10'), '0,10');
  assert.equal(digita('100'), '1,00');
  assert.equal(digita('10000'), '100,00');          // R$ 100 do caso da Aline
  assert.equal(digita('15990'), '159,90');
  assert.equal(digita('123456'), '1.234,56');
});
t('o valor mascarado volta como número em reais, sem erro de ponto flutuante', () => {
  assert.equal(unmaskCurrency(digita('10000')), 100);
  assert.equal(unmaskCurrency(digita('15990')), 159.9);
  assert.equal(unmaskCurrency(digita('123456')), 1234.56);
  assert.equal(unmaskCurrency(''), 0);
});
t('apagar tudo deixa o campo vazio e o valor 0 (nunca NaN)', () => {
  assert.equal(maskCurrencyBR(''), '');
  assert.equal(maskCurrencyBR('abc'), '');
  assert.equal(unmaskCurrency(maskCurrencyBR('')), 0);
});
t('apagar o último dígito volta o valor anterior', () => {
  const txt = digita('10000');                       // 100,00
  assert.equal(maskCurrencyBR(txt.slice(0, -1)), '10,00');
});
t('o caso da Aline: vale de R$ 100 numa compra de R$ 159,90 com motivo é aceito', () => {
  assert.equal(voucherProblem(unmaskCurrency(digita('10000')), 'Sorteio de dezembro', 159.9), null);
});
t('vale do tamanho exato do que falta pagar é aceito (cobre a venda inteira)', () => {
  assert.equal(voucherProblem(unmaskCurrency(digita('15990')), 'Sorteio', 159.9), null);
});
t('um centavo acima do que falta pagar é recusado, dizendo o limite', () => {
  assert.match(voucherProblem(unmaskCurrency(digita('15991')), 'Sorteio', 159.9)!, /não pode passar do que falta pagar \(R\$ 159,90\)/);
});
t('sem valor ou sem motivo é recusado com a frase certa', () => {
  assert.equal(voucherProblem(0, 'Sorteio', 100), 'Digite o valor do vale.');
  assert.match(voucherProblem(10, '', 100)!, /motivo/);
  assert.match(voucherProblem(10, ' a ', 100)!, /motivo/);                         // espaços não contam
  assert.equal(voucherProblem(10, 'a'.repeat(VOUCHER_NOTE_MIN), 100), null);
});
t('total zerado ou negativo não aceita vale', () => {
  assert.notEqual(voucherProblem(1, 'Sorteio', 0), null);
  assert.notEqual(voucherProblem(1, 'Sorteio', -5), null);
});
t('as frases não usam travessão', () => {
  for (const p of [voucherProblem(0, '', 10), voucherProblem(50, 'Sorteio', 10), voucherProblem(5, '', 10)]) assert.ok(!/—|--/.test(String(p)));
});
console.log(`${n} testes passaram`);
