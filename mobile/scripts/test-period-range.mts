// Testes dos períodos de datas. Rodar: node scripts/test-period-range.mts
import assert from 'node:assert/strict';
import {
  checkRange, customRangeShortText, customRangeText, isoToBr, parseBr, periodDates, periodLabelFor, periodPhrase, PERIOD_LABELS, rangeFor,
} from '../utils/periodRange.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const hoje = new Date(2026, 10, 15, 22, 30);   // 15/11/2026 às 22:30 (depois das 21h: o UTC já seria dia 16)

t('atalhos: hoje, ontem, 7 dias contando hoje, 30 dias, este mês', () => {
  assert.deepEqual(rangeFor('today', hoje), { start: '2026-11-15', end: '2026-11-15' });
  assert.deepEqual(rangeFor('yesterday', hoje), { start: '2026-11-14', end: '2026-11-14' });
  assert.deepEqual(rangeFor('last_7_days', hoje), { start: '2026-11-09', end: '2026-11-15' });
  assert.deepEqual(rangeFor('last_30_days', hoje), { start: '2026-10-17', end: '2026-11-15' });
  assert.deepEqual(rangeFor('this_month', hoje), { start: '2026-11-01', end: '2026-11-15' });
});
t('virada de mês e de ano', () => {
  assert.deepEqual(rangeFor('yesterday', new Date(2026, 0, 1)), { start: '2025-12-31', end: '2025-12-31' });
  assert.deepEqual(rangeFor('last_7_days', new Date(2026, 2, 3)), { start: '2026-02-25', end: '2026-03-03' });
});
t('data digitada: existe ou vira vazio', () => {
  assert.equal(parseBr('01/11/2026'), '2026-11-01');
  assert.equal(parseBr('29/02/2028'), '2028-02-29');
  assert.equal(parseBr('29/02/2026'), '');
  assert.equal(parseBr('1/11/2026'), '');
  assert.equal(parseBr(''), '');
  assert.equal(isoToBr('2026-11-05'), '05/11/2026');
});
t('período digitado: certo, invertido, no futuro, longo demais', () => {
  assert.deepEqual(checkRange('01/11/2026', '10/11/2026', hoje), { ok: true, start: '2026-11-01', end: '2026-11-10' });
  assert.deepEqual(checkRange('01/11/2026', '30/11/2026', hoje), { ok: true, start: '2026-11-01', end: '2026-11-15' });   // final no futuro vira hoje
  assert.deepEqual(checkRange('15/11/2026', '15/11/2026', hoje), { ok: true, start: '2026-11-15', end: '2026-11-15' });
  assert.equal(checkRange('10/11/2026', '01/11/2026', hoje).ok, false);
  assert.equal(checkRange('20/11/2026', '25/11/2026', hoje).ok, false);
  assert.equal(checkRange('01/01/2025', '15/11/2026', hoje).ok, false);
  assert.equal(checkRange('31/02/2026', '10/11/2026', hoje).ok, false);
  assert.equal(checkRange('01/11/2026', '', hoje).ok, false);
  const longo = checkRange('01/01/2025', '15/11/2026', hoje);
  assert.ok(!longo.ok && /1 ano/.test(longo.error));
});

// ── Seletor "Selecionar período" (Vendas, Início, Despesas, Perdas): as datas de cada opção ──
t('seletor: hoje, ontem, 7 e 15 dias contam hoje', () => {
  assert.deepEqual(periodDates('today', null, hoje), { start_date: '2026-11-15', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('yesterday', null, hoje), { start_date: '2026-11-14', end_date: '2026-11-14' });
  assert.deepEqual(periodDates('last_7_days', null, hoje), { start_date: '2026-11-09', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('last_15_days', null, hoje), { start_date: '2026-11-01', end_date: '2026-11-15' });
});
t('seletor: as opções de antes continuam com a mesma conta (nenhum número existente muda)', () => {
  assert.deepEqual(periodDates('this_month', null, hoje), { start_date: '2026-11-01', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('last_30_days', null, hoje), { start_date: '2026-10-16', end_date: '2026-11-15' });   // hoje menos 30, como as telas e o servidor sempre fizeram
  assert.deepEqual(periodDates('last_2_months', null, hoje), { start_date: '2026-09-15', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('last_3_months', null, hoje), { start_date: '2026-08-15', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('last_6_months', null, hoje), { start_date: '2026-05-15', end_date: '2026-11-15' });
  assert.deepEqual(periodDates('this_year', null, hoje), { start_date: '2026-01-01', end_date: '2026-11-15' });
});
t('seletor: depois das 21h o dia continua sendo o de hoje (nada de UTC)', () => {
  assert.equal(periodDates('today', null, new Date(2026, 10, 15, 23, 59)).end_date, '2026-11-15');
  assert.equal(periodDates('yesterday', null, new Date(2026, 0, 1, 23, 30)).start_date, '2025-12-31');
});
t('seletor: datas escolhidas valem como vieram; sem datas volta ao mês', () => {
  assert.deepEqual(periodDates('custom', { start: '2026-11-03', end: '2026-11-09' }, hoje), { start_date: '2026-11-03', end_date: '2026-11-09' });
  assert.deepEqual(periodDates('custom', null, hoje), { start_date: '2026-11-01', end_date: '2026-11-15' });
});
t('seletor: texto das datas escolhidas e nome do período', () => {
  assert.equal(customRangeText({ start: '2026-11-15', end: '2026-11-15' }), '15/11/2026');
  assert.equal(customRangeText({ start: '2026-11-01', end: '2026-11-15' }), '01/11 a 15/11/2026');
  assert.equal(customRangeText({ start: '2025-12-20', end: '2026-01-10' }), '20/12/2025 a 10/01/2026');
  assert.equal(customRangeText(null), '');
  assert.equal(customRangeShortText({ start: '2026-11-15', end: '2026-11-15' }), '15/11');
  assert.equal(customRangeShortText({ start: '2026-11-01', end: '2026-11-15' }), '01/11 a 15/11');
  assert.equal(customRangeShortText({ start: '2025-12-20', end: '2026-01-10' }), '20/12/25 a 10/01/26');
  assert.equal(customRangeShortText(undefined), '');
  assert.equal(periodLabelFor('last_7_days'), 'Últimos 7 dias');
  assert.equal(periodLabelFor('custom', { start: '2026-11-01', end: '2026-11-15' }), '01/11 a 15/11/2026');
  assert.equal(periodLabelFor('custom'), 'Escolher datas');
  assert.equal(Object.keys(PERIOD_LABELS).length, 10);
});
t('seletor: o período dentro de uma frase', () => {
  assert.equal(periodPhrase('Este Mês'), 'este mês');
  assert.equal(periodPhrase('Hoje'), 'hoje');
  assert.equal(periodPhrase('Ontem'), 'ontem');
  assert.equal(periodPhrase('Este Ano'), 'este ano');
  assert.equal(periodPhrase('Últimos 7 dias'), 'nos últimos 7 dias');
  assert.equal(periodPhrase('Últimos 6 meses'), 'nos últimos 6 meses');
  assert.equal(periodPhrase('15/11/2026'), 'em 15/11/2026');
  assert.equal(periodPhrase('01/11 a 15/11/2026'), 'de 01/11 a 15/11/2026');
});
t('sem travessão nos textos', () => {
  for (const l of Object.values(PERIOD_LABELS)) assert.ok(!/[—–]/.test(l));
});
console.log(`${n} testes passaram`);
