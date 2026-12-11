// Escolher as parcelas ao receber do Crediário. Rodar: node scripts/test-fiado-pick.mts
// Pedido do Victor (10/12/2026): a Érika pagou parcelas de 2 compras e o app abateu tudo da mais antiga.
import assert from 'node:assert/strict';
import { keepStillOpen, openParcels, parcelName, pickAllocations, pickTotal, purchaseCount, type PickParcel } from '../utils/fiadoPick.ts';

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

console.log(`${n} testes ok`);
