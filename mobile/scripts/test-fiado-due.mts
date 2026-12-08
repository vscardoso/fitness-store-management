// Frases de vencimento do Crediário. Rodar: node scripts/test-fiado-due.mts
// Pedido do Victor (08/12/2026): melhorar o UX da tela do Crediário (data sem ano, "em N dias", pago no prazo/atrasado).
import assert from 'node:assert/strict';
import { daysUntil, dueInfo, groupSummary, lastPaidDay, payLine, shortDay, todayIso } from '../utils/fiadoDue.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const hoje = '2026-12-08';
const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;
const open = (due: string, overdue = false) => ({ status: 'open' as const, overdue, due_date: due });

t('todayIso usa o dia do aparelho, com zero à esquerda', () => {
  assert.equal(todayIso(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
});

t('daysUntil conta dias de calendário (virada de mês e de ano)', () => {
  assert.equal(daysUntil('2026-12-14', hoje), 6);
  assert.equal(daysUntil('2027-01-07', hoje), 30);
  assert.equal(daysUntil('2026-12-01', hoje), -7);
  assert.equal(daysUntil('lixo', hoje), null);
});

t('shortDay tira o ano do ano corrente e mantém em outro ano', () => {
  assert.equal(shortDay('2026-12-14', hoje), '14/12');
  assert.equal(shortDay('2027-01-07', hoje), '07/01/2027');
});

t('a vencer: hoje, amanhã, até 7 dias (aviso) e depois (calmo)', () => {
  assert.deepEqual(dueInfo(open('2026-12-08'), hoje), { text: 'Vence hoje', tone: 'soon' });
  assert.deepEqual(dueInfo(open('2026-12-09'), hoje), { text: 'Vence amanhã · 09/12', tone: 'soon' });
  assert.deepEqual(dueInfo(open('2026-12-14'), hoje), { text: 'Vence dia 14/12 · em 6 dias', tone: 'soon' });
  assert.deepEqual(dueInfo(open('2026-12-15'), hoje), { text: 'Vence dia 15/12 · em 7 dias', tone: 'soon' });
  assert.deepEqual(dueInfo(open('2027-01-07'), hoje), { text: 'Vence dia 07/01/2027 · em 30 dias', tone: 'later' });
});

t('vencida: há quantos dias, com a data; o servidor manda (flag overdue)', () => {
  assert.deepEqual(dueInfo(open('2026-12-07', true), hoje), { text: 'Venceu há 1 dia · 07/12', tone: 'late' });
  assert.deepEqual(dueInfo(open('2026-12-01', true), hoje), { text: 'Venceu há 7 dias · 01/12', tone: 'late' });
  // relógio do aparelho discorda do servidor: não inventa "há -1 dia"
  assert.deepEqual(dueInfo(open('2026-12-08', true), hoje), { text: 'Venceu em 08/12', tone: 'late' });
});

t('paga: no prazo ou com N dias de atraso (compara último recebimento com o vencimento)', () => {
  const paga = (due: string, on: string | null) => ({ status: 'paid' as const, overdue: false, due_date: due, last_received_on: on });
  assert.deepEqual(dueInfo(paga('2026-12-05', '2026-12-05'), hoje), { text: 'Paga no prazo', tone: 'paid' });
  assert.deepEqual(dueInfo(paga('2026-12-05', '2026-12-01'), hoje), { text: 'Paga no prazo', tone: 'paid' });
  assert.deepEqual(dueInfo(paga('2026-12-05', '2026-12-06'), hoje), { text: 'Paga com 1 dia de atraso', tone: 'paid' });
  assert.deepEqual(dueInfo(paga('2026-12-05', '2026-12-10'), hoje), { text: 'Paga com 5 dias de atraso', tone: 'paid' });
  assert.deepEqual(dueInfo(paga('2026-12-05', null), hoje), { text: 'Paga', tone: 'paid' });
});

t('cancelada: abatida por devolução ou cancelada, sem tom de alerta', () => {
  assert.deepEqual(dueInfo({ status: 'canceled', overdue: false, due_date: '2026-12-05', abated_amount: 10 }, hoje), { text: 'Abatida por devolução', tone: 'muted' });
  assert.deepEqual(dueInfo({ status: 'canceled', overdue: false, due_date: '2026-12-05' }, hoje), { text: 'Cancelada', tone: 'muted' });
});

t('payLine: dia, forma e valor, sempre nessa ordem', () => {
  assert.equal(payLine({ received_on: '2026-12-05', method_label: 'PIX', amount: 99.9 }, hoje, brl), '05/12 · PIX · R$ 99,90');
  assert.equal(payLine({ received_on: '2025-12-30', method_label: 'Dinheiro', amount: 5 }, hoje, brl), '30/12/2025 · Dinheiro · R$ 5,00');
});

t('groupSummary: deve (com a conta de parcelas), quitado ou nada a receber', () => {
  const p = (outstanding: number, received_amount: number) => ({ outstanding, received_amount, status: 'open' as const });
  assert.equal(groupSummary([p(24.95, 0), p(24.95, 0)], brl), 'Deve R$ 49,90 · 2 parcelas');
  assert.equal(groupSummary([p(96.41, 0)], brl), 'Deve R$ 96,41 · 1 parcela');
  assert.equal(groupSummary([p(0, 99.9), p(0, 99.9)], brl), 'Quitado · pagou R$ 199,80');
  assert.equal(groupSummary([p(0, 0)], brl), 'Nada a receber');
  // parcela em aberto + parcela já paga: só conta o que falta
  assert.equal(groupSummary([p(0, 50), p(30, 0)], brl), 'Deve R$ 30,00 · 1 parcela');
});

t('lastPaidDay: o recebimento mais recente do grupo (vazio se nunca pagou)', () => {
  assert.equal(lastPaidDay([{ outstanding: 0, received_amount: 1, status: 'paid', last_received_on: '2026-12-05' }, { outstanding: 0, received_amount: 1, status: 'paid', last_received_on: '2026-12-07' }]), '2026-12-07');
  assert.equal(lastPaidDay([{ outstanding: 5, received_amount: 0, status: 'open' }]), '');
});
console.log(`${n} testes ok`);
