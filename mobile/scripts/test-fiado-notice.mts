// Aviso e data na hora do Crediário (node scripts/test-fiado-notice.mts)
import assert from 'node:assert/strict';
import { brDay, byDueDate, dueChangedNotice, receivedNotice, withNewDueDate } from '../utils/fiadoNotice.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }
const money = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;

t('brDay lê pelas partes, sem passar por Date (nunca vira o dia anterior)', () => {
  assert.equal(brDay('2026-12-20'), '20/12/2026');
  assert.equal(brDay('2027-01-10'), '10/01/2027');
  assert.equal(brDay('2026-12-20T00:00:00'), '20/12/2026');
  assert.equal(brDay('texto'), 'texto');
  assert.equal(brDay(undefined as unknown as string), '');
});

t('aviso de vencimento diz quem, qual parcela, de que dia para que dia e que o valor não mudou', () => {
  const n = dueChangedNotice({ id: 40, who: 'Luzia Escola', label: '#91 · Parcela única', before: '2026-12-24', after: '2026-12-20' });
  assert.equal(n.text, 'Vencimento mudou: Luzia Escola, #91 · Parcela única. Era 24/12/2026, agora é 20/12/2026. O valor continua o mesmo.');
  assert.deepEqual(n.ids, [40]);
});

t('aviso de vencimento sem nome da cliente não deixa vírgula solta', () => {
  const n = dueChangedNotice({ id: 1, who: null, label: 'Parcela 1 de 2', before: '2026-12-25', after: '2027-01-05' });
  assert.equal(n.text, 'Vencimento mudou: Parcela 1 de 2. Era 25/12/2026, agora é 05/01/2027. O valor continua o mesmo.');
});

t('aviso de recebimento: valor, cliente, quantas parcelas (singular e plural) e a forma', () => {
  assert.equal(receivedNotice({ ids: [86], who: 'Cliente 20', total: 289.9, method: 'PIX' }, money).text, 'Recebido R$ 289,90 de Cliente 20 em 1 parcela (PIX).');
  const n = receivedNotice({ ids: [66, 67, 68, 69], who: 'Cliente 123', total: 279.7, method: 'Dinheiro' }, money);
  assert.equal(n.text, 'Recebido R$ 279,70 de Cliente 123 em 4 parcelas (Dinheiro).');
  assert.deepEqual(n.ids, [66, 67, 68, 69]);
  assert.equal(receivedNotice({ ids: [1], total: 10, method: 'PIX' }, money).text, 'Recebido R$ 10,00 em 1 parcela (PIX).');
});

const rows = [
  { id: 1, due_date: '2026-12-25', overdue: false, status: 'open' },
  { id: 2, due_date: '2026-12-11', overdue: true, status: 'open' },
  { id: 3, due_date: '2026-12-30', overdue: false, status: 'partial' },
];

t('data nova entra só na parcela escolhida e as outras ficam como estavam', () => {
  const out = withNewDueDate(rows, 1, '2026-12-28', '2026-12-15');
  assert.equal(out[0].due_date, '2026-12-28');
  assert.equal(out[0].overdue, false);
  assert.deepEqual(out[1], rows[1]);
  assert.deepEqual(out[2], rows[2]);
  assert.equal(rows[0].due_date, '2026-12-25', 'a lista original não muda');
});

t('parcela vencida que ganha data futura deixa de estar vencida; data já passada marca vencida (só aberta ou parcial)', () => {
  assert.equal(withNewDueDate(rows, 2, '2026-12-20', '2026-12-15')[1].overdue, false);
  assert.equal(withNewDueDate(rows, 3, '2026-12-10', '2026-12-15')[2].overdue, true);
  assert.equal(withNewDueDate(rows, 1, '2026-12-15', '2026-12-15')[0].overdue, false, 'vence hoje ainda não venceu');
  const paid = [{ id: 9, due_date: '2026-12-01', overdue: false, status: 'paid' }];
  assert.equal(withNewDueDate(paid, 9, '2026-11-01', '2026-12-15')[0].overdue, false);
});

t('id que não existe na lista deixa tudo igual', () => {
  assert.deepEqual(withNewDueDate(rows, 99, '2026-12-28', '2026-12-15'), rows);
});

t('ordem por data: mais próxima primeiro, empate mantém a ordem que veio, lista original intacta', () => {
  const list = [
    { id: 1, due_date: '2026-12-28' }, { id: 2, due_date: '2026-12-20' }, { id: 3, due_date: '2026-12-20' }, { id: 4, due_date: '2027-01-05' },
  ];
  assert.deepEqual(byDueDate(list).map((r) => r.id), [2, 3, 1, 4]);
  assert.deepEqual(list.map((r) => r.id), [1, 2, 3, 4]);
  assert.deepEqual(byDueDate([]), []);
});

console.log(`${passed} testes do aviso do crediário passaram`);
