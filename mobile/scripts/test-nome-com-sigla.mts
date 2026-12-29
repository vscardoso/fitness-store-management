/** Nome digitado: sigla curta fica como está, Caps Lock vira texto normal. Vale letra por letra, porque o campo roda a cada tecla. */
import assert from 'node:assert/strict';
import { capitalizeWords, titleCaseInput } from '../utils/titleCase.ts';

const typed = (text: string, fn: (t: string) => string) => [...text].reduce((cur, ch) => fn(cur + ch), '');

for (const [input, want] of [
  ['QA L Regata Editada', 'QA L Regata Editada'],
  ['legging feminina', 'Legging Feminina'],
  ['regata PP', 'Regata PP'],
  ['proteção UV 50', 'Proteção UV 50'],
  ['LEGGING DE ACADEMIA', 'Legging De Academia'],
  ['TOP FITNESS', 'Top Fitness'],
  ['conjunto DA moda', 'Conjunto Da Moda'],
  ['calção ÁGUA', 'Calção Água'],
] as const) {
  assert.equal(capitalizeWords(input), want, input);
  assert.equal(typed(input, capitalizeWords), want, `${input} letra por letra`);
}
assert.equal(titleCaseInput('top  sem-costura/GG'), 'Top Sem-Costura/GG');
assert.equal(titleCaseInput('bermuda '), 'Bermuda ');   // o espaço do fim fica, para continuar escrevendo
assert.equal(capitalizeWords(''), '');
console.log('ok nome com sigla');
