// Escolher as parcelas ao receber do Crediário. Rodar: node scripts/test-fiado-pick.mts
// Pedido do Victor (10/12/2026): a Érika pagou parcelas de 2 compras e o app abateu tudo da mais antiga.
import assert from 'node:assert/strict';
import {
  groupByContract, hasPickProblem, keepStillOpen, openParcels, partName, parcelName, pickAllocations, pickProblem, pickTotal, pickValue,
  purchaseCount, toggleContract, type PickParcel,
} from '../utils/fiadoPick.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

const p = (id: number, sale: string | null, nth: number, of: number, due: string, outstanding: number, over: Partial<PickParcel> = {}): PickParcel => ({
  id, status: 'open', outstanding, due_date: due, installment_number: nth, installments_total: of,
  origin: sale ? 'sale' : 'opening', sale_number: sale, description: null, ...over,
});

// o caso real da Érika (10/12/2026): #32F com 8 parcelas semanais e #349 com 6 mensais
const erika: PickParcel[] = [
  p(17, 'VENDA-20261111091500-32F', 7, 8, '2026-12-30', 49.97, { status: 'partial' }),
  p(52, 'VENDA-20261128104500-349', 2, 6, '2027-01-01', 28.31),
  p(14, 'VENDA-20261111091500-32F', 4, 8, '2026-12-09', 49.91, { status: 'partial' }),
  p(15, 'VENDA-20261111091500-32F', 5, 8, '2026-12-16', 49.97),
  p(53, 'VENDA-20261128104500-349', 3, 6, '2027-02-01', 28.31),
  p(13, 'VENDA-20261111091500-32F', 3, 8, '2026-12-02', 0, { status: 'paid' }),
  p(99, 'VENDA-20261111091500-32F', 1, 8, '2026-11-11', 49.97, { status: 'canceled' }),
];

t('openParcels: só o que falta receber, por vencimento (paga e cancelada saem)', () => {
  assert.deepEqual(openParcels(erika).map((r) => r.id), [14, 15, 17, 52, 53]);
  assert.deepEqual(openParcels(undefined), []);
});

t('openParcels: empate de vencimento fica na ordem do id', () => {
  const two = [p(9, 'A-1', 1, 2, '2026-12-10', 10), p(5, 'A-2', 1, 2, '2026-12-10', 10)];
  assert.deepEqual(openParcels(two).map((r) => r.id), [5, 9]);
});

t('purchaseCount: compras diferentes; crediário antigo conta uma só', () => {
  assert.equal(purchaseCount(openParcels(erika)), 2);
  assert.equal(purchaseCount([p(1, 'X-1', 1, 2, '2026-12-01', 5), p(2, 'X-1', 2, 2, '2027-01-01', 5)]), 1);
  assert.equal(purchaseCount([p(1, null, 1, 2, '2026-12-01', 5), p(2, null, 2, 2, '2027-01-01', 5)]), 1);
  assert.equal(purchaseCount([p(1, null, 1, 1, '2026-12-01', 5), p(2, 'X-1', 1, 1, '2027-01-01', 5)]), 2);
});

t('parcelName: código curto da venda, crediário antigo e parcela única', () => {
  assert.equal(parcelName(erika[0]), '#32F · Parcela 7 de 8');
  assert.equal(parcelName(p(1, null, 1, 2, '2026-12-01', 5, { description: 'planilha de outubro' })), 'planilha de outubro · Parcela 1 de 2');
  assert.equal(parcelName(p(1, null, 1, 2, '2026-12-01', 5)), 'Crediário antigo · Parcela 1 de 2');
  assert.equal(parcelName(p(1, 'VENDA-1-ABC', 1, 1, '2026-12-01', 5)), '#ABC · Parcela única');
  assert.equal(parcelName(p(1, undefined as any, 1, 1, '2026-12-01', 5, { origin: 'sale' })), 'Venda · Parcela única');
});

t('pickTotal: duas de cada compra soma em centavos, sem erro de ponto flutuante', () => {
  const list = openParcels(erika);
  assert.equal(pickTotal(list, new Set([14, 15, 52, 53])), 156.5);
  assert.equal(pickTotal(list, new Set()), 0);
  assert.equal(pickTotal(list, new Set([999])), 0);
  // 0,1 + 0,2 em ponto flutuante dá 0,30000000000000004: em centavos tem que dar 0,3
  assert.equal(pickTotal([p(1, 'A-1', 1, 2, '2026-12-01', 0.1), p(2, 'A-1', 2, 2, '2026-12-02', 0.2)], new Set([1, 2])), 0.3);
});

t('pickAllocations: uma entrada por parcela escolhida, com o que falta, na ordem do vencimento', () => {
  const list = openParcels(erika);
  assert.deepEqual(pickAllocations(list, new Set([53, 14, 52, 15])), [
    { receivable_id: 14, amount: 49.91 }, { receivable_id: 15, amount: 49.97 },
    { receivable_id: 52, amount: 28.31 }, { receivable_id: 53, amount: 28.31 },
  ]);
  assert.deepEqual(pickAllocations(list, new Set()), []);
});

t('keepStillOpen: tira da escolha a parcela que já foi paga por outra pessoa', () => {
  const agora = openParcels(erika.filter((r) => r.id !== 15));
  assert.deepEqual([...keepStillOpen(agora, new Set([14, 15, 52]))].sort((a, b) => a - b), [14, 52]);
});

// Pedido do Victor (11/12/2026): receber por parcela ou por compra, nunca o total da cliente; ela pode pagar só uma parte ou negociar.
// Três compras vencidas da mesma cliente: #681 (3 x 70), #6FE (2 x 120) e #1C3 (1 x 95).
const carla: PickParcel[] = [
  p(1, 'VENDA-1-681', 1, 3, '2026-11-01', 70, { sale_id: 4 }), p(2, 'VENDA-1-681', 2, 3, '2026-11-16', 70, { sale_id: 4 }),
  p(4, 'VENDA-2-6FE', 1, 2, '2026-11-21', 120, { sale_id: 5 }), p(3, 'VENDA-1-681', 3, 3, '2026-12-01', 70, { sale_id: 4 }),
  p(5, 'VENDA-2-6FE', 2, 2, '2026-12-06', 120, { sale_id: 5 }), p(6, 'VENDA-3-1C3', 1, 1, '2026-12-08', 95, { sale_id: 6 }),
];

t('groupByContract: uma entrada por compra, a mais atrasada em cima, parcelas por vencimento, com o que falta', () => {
  const g = groupByContract(openParcels(carla));
  assert.deepEqual(g.map((c) => c.title), ['#681', '#6FE', '#1C3']);
  assert.deepEqual(g.map((c) => c.parcels.map((r) => r.id)), [[1, 2, 3], [4, 5], [6]]);
  assert.deepEqual(g.map((c) => c.outstanding), [210, 240, 95]);
});

t('groupByContract: lançamentos antigos com observação diferente ou número de parcelas diferente ficam separados', () => {
  const a = p(1, null, 1, 3, '2026-12-01', 30, { description: 'caderno' });
  const b = p(2, null, 1, 5, '2026-12-01', 200);
  const c = p(3, null, 2, 3, '2026-12-15', 30, { description: 'caderno' });
  const g = groupByContract(openParcels([a, b, c]));
  assert.deepEqual(g.map((x) => [x.title, x.parcels.map((r) => r.id)]), [['caderno', [1, 3]], ['Crediário antigo', [2]]]);
  assert.deepEqual(groupByContract([]), []);
});

t('partName: "Parcela n de m" e "Parcela única"', () => {
  assert.equal(partName(carla[0]), 'Parcela 1 de 3');
  assert.equal(partName(carla[5]), 'Parcela única');
});

t('pickValue e pickTotal: sem valor digitado é o que falta; digitado menor soma o digitado', () => {
  const list = openParcels(carla);
  assert.equal(pickValue(carla[0]), 70);
  assert.equal(pickValue(carla[0], 25.5), 25.5);
  assert.equal(pickValue(carla[0], null), 0);
  assert.equal(pickTotal(list, new Set([1, 4])), 190);                      // 70 + 120
  assert.equal(pickTotal(list, new Set([1, 4]), { 4: 50 }), 120);           // 70 + 50 negociado
  assert.equal(pickTotal(list, new Set([1, 4]), { 1: 0.1, 4: 0.2 }), 0.3);  // centavos, sem ponto flutuante
  assert.equal(pickTotal(list, new Set()), 0);
});

t('pickAllocations: valor digitado vai na parcela certa; as outras seguem com o que falta', () => {
  const list = openParcels(carla);
  assert.deepEqual(pickAllocations(list, new Set([2, 5, 6]), { 5: 40 }), [
    { receivable_id: 2, amount: 70 }, { receivable_id: 5, amount: 40 }, { receivable_id: 6, amount: 95 },
  ]);
});

t('pickProblem e hasPickProblem: vazio, zero e acima do que falta travam; igual ao que falta e menor passam', () => {
  assert.equal(pickProblem(carla[0]), '');
  assert.equal(pickProblem(carla[0], 70), '');
  assert.equal(pickProblem(carla[0], 0.01), '');
  assert.equal(pickProblem(carla[0], 70.01), 'over');
  assert.equal(pickProblem(carla[0], 0), 'invalid');
  assert.equal(pickProblem(carla[0], null), 'invalid');
  const list = openParcels(carla);
  assert.equal(hasPickProblem(list, new Set([1, 2]), { 2: 80 }), true);
  assert.equal(hasPickProblem(list, new Set([1]), { 2: 80 }), false);       // parcela com problema mas não marcada não trava
  assert.equal(hasPickProblem(list, new Set([1, 2]), { 2: 30 }), false);
});

t('toggleContract: marca todas da compra; se já estavam todas, desmarca; não mexe nas de outras compras', () => {
  assert.deepEqual([...toggleContract(new Set([5]), [1, 2, 3])].sort(), [1, 2, 3, 5]);
  assert.deepEqual([...toggleContract(new Set([1, 2, 3, 5]), [1, 2, 3])], [5]);
  assert.deepEqual([...toggleContract(new Set([1]), [1, 2, 3])].sort(), [1, 2, 3]);   // faltava marcar: completa
  assert.deepEqual([...toggleContract(new Set([7]), [])], [7]);
});

console.log(`${n} testes ok`);
