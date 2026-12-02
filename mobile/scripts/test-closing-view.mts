// node scripts/test-closing-view.mts
// Lógica da tela de Fechamento do mês: fase do mês, conta da contagem e mês anterior.
import assert from 'node:assert/strict';
import { closingPhase, countDiffs, dayAfter, lowerFirst, previousMonth, rowState } from '../utils/closingView.ts';
import { differenceText, parseSignedMoney } from '../utils/cashMoney.ts';

let n = 0;
const ok = (fn: () => void) => { fn(); n += 1; };

// ── fase do mês ──
ok(() => assert.equal(closingPhase(null, false), 'running'));
ok(() => assert.equal(closingPhase(undefined, false), 'running'));
ok(() => assert.equal(closingPhase(null, true), 'to_close'));
ok(() => assert.equal(closingPhase({ id: 1 }, true), 'closed'));
ok(() => assert.equal(closingPhase({ id: 1 }, false), 'closed'));

// ── dia em que o botão de fechar aparece ──
ok(() => assert.equal(dayAfter('2026-12-31'), '01/01/2027'));
ok(() => assert.equal(dayAfter('2026-11-30'), '01/12/2026'));
ok(() => assert.equal(dayAfter('2028-02-29'), '01/03/2028'));   // ano bissexto
ok(() => assert.equal(dayAfter('2027-02-28'), '01/03/2027'));
ok(() => assert.equal(dayAfter('2026-12-31T00:00:00'), '01/01/2027'));

// ── contagem: o caso real do fechamento de novembro/2026 (loja 2) ──
const nov = [{ id: 1, expected: 866.1 }, { id: 2, expected: 0 }, { id: 3, expected: 8526.87 }];
const parse = parseSignedMoney;

const empty = countDiffs(nov, {}, parse);
ok(() => assert.equal(empty.filled, 0));
ok(() => assert.equal(empty.ok, false));
ok(() => assert.equal(empty.total, 0));
ok(() => assert.equal(empty.countedTotal, 0));

const two = countDiffs(nov, { 1: '866,10', 3: '8.526,87' }, parse);
ok(() => assert.equal(two.filled, 2));
ok(() => assert.equal(two.ok, false));                           // falta a Maquininha
ok(() => assert.equal(two.countedTotal, 9392.97));

const all = countDiffs(nov, { 1: '866,10', 2: '0,00', 3: '8.526,87' }, parse);
ok(() => assert.equal(all.ok, true));
ok(() => assert.equal(all.total, 0));
ok(() => assert.equal(all.countedTotal, 9392.97));
ok(() => assert.deepEqual(all.per.map((p) => p.diff), [0, 0, 0]));

// faltou na gaveta, sobrou no banco: a soma das diferenças é o que o topo mostra
const diff = countDiffs(nov, { 1: '856,10', 2: '0,00', 3: '8.536,87' }, parse);
ok(() => assert.deepEqual(diff.per.map((p) => p.diff), [-10, 0, 10]));
ok(() => assert.equal(diff.total, 0));
ok(() => assert.equal(differenceText(diff.total, (v) => `R$ ${v}`).text, 'Bateu certinho'));
const short = countDiffs(nov, { 1: '800,00', 2: '0,00', 3: '8.526,87' }, parse);
ok(() => assert.equal(short.total, -66.1));                      // sem erro de ponto flutuante
ok(() => assert.equal(differenceText(short.total, (v) => `R$ ${v}`).text, 'Faltou R$ 66.1'));

// banco pode ficar negativo; gaveta não
ok(() => assert.equal(countDiffs([{ id: 3, expected: 10 }], { 3: '-5,00' }, parse).per[0].diff, -15));

// campo digitado mas inválido não conta como conferido
ok(() => assert.equal(countDiffs(nov, { 1: '-', 2: 'abc', 3: '' }, parse).filled, 0));

// ── estado de cada linha ──
ok(() => assert.equal(rowState(null, 0), 'empty'));
ok(() => assert.equal(rowState(0, 0), 'ok'));                    // conferiu e a conta deveria ter R$ 0,00
ok(() => assert.equal(rowState(10, 0.004), 'ok'));
ok(() => assert.equal(rowState(10, -0.01), 'diff'));

// ── mês anterior (lista do mais novo para o mais antigo) ──
const list = [
  { year: 2026, month: 12, label: 'Dezembro de 2026', closed: false, difference: null },
  { year: 2026, month: 11, label: 'Novembro de 2026', closed: true, difference: 0 },
];
ok(() => assert.equal(previousMonth(list, 2026, 12)?.label, 'Novembro de 2026'));
ok(() => assert.equal(previousMonth(list, 2026, 12)?.closed, true));
ok(() => assert.equal(previousMonth(list, 2026, 11), null));     // o mais antigo não tem anterior
ok(() => assert.equal(previousMonth(list, 2027, 1), null));      // mês fora da lista
ok(() => assert.equal(previousMonth([], 2026, 12), null));

// ── texto ──
ok(() => assert.equal(lowerFirst('Bateu certinho'), 'bateu certinho'));
ok(() => assert.equal(lowerFirst('Sobrou R$ 10,00'), 'sobrou R$ 10,00'));
ok(() => assert.equal(lowerFirst(''), ''));

console.log(`closing view: ${n} ok`);
