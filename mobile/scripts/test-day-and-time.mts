// Dia e hora da última contagem na faixa da Conferência de estoque (node scripts/test-day-and-time.mts)
import assert from 'node:assert/strict';
import { dayAndTime } from '../utils/dayAndTime.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

// "agora" é 18/12/2026 16:27 no fuso do aparelho; as datas do servidor são montadas no mesmo fuso, o teste vale em qualquer TZ
const agora = new Date(2026, 11, 18, 16, 27);
const iso = (y: number, m: number, d: number, h: number, mi: number) => new Date(y, m - 1, d, h, mi).toISOString();

t('hoje: diz "hoje" com a hora', () => {
  assert.equal(dayAndTime(iso(2026, 12, 18, 16, 22), agora), 'hoje às 16:22');
  assert.equal(dayAndTime(iso(2026, 12, 18, 0, 5), agora), 'hoje às 00:05');
});

t('ontem: diz "ontem"', () => {
  assert.equal(dayAndTime(iso(2026, 12, 17, 23, 59), agora), 'ontem às 23:59');
});

t('caso real de 18/12/2026: conferência contada em 28/11 não parece de hoje', () => {
  const s = dayAndTime(iso(2026, 11, 28, 14, 31), agora);
  assert.equal(s, 'em 28/11 às 14:31');
  assert.ok(!s.includes('hoje'));
});

t('outro ano mostra o ano', () => {
  assert.equal(dayAndTime(iso(2025, 12, 31, 9, 0), agora), 'em 31/12/2025 às 09:00');
});

t('virada de mês: ontem é 30/11 quando hoje é 01/12', () => {
  const hoje = new Date(2026, 11, 1, 8, 0);
  assert.equal(dayAndTime(iso(2026, 11, 30, 20, 10), hoje), 'ontem às 20:10');
});

t('data do servidor sem fuso vale como UTC (igual ao parseApiDate)', () => {
  const d = new Date(2026, 11, 18, 16, 22);
  const semFuso = d.toISOString().replace('Z', '');          // "2026-12-18T19:22:00.000" em Brasília
  assert.equal(dayAndTime(semFuso, agora), 'hoje às 16:22');
  assert.equal(dayAndTime(d.toISOString(), agora), 'hoje às 16:22');
});

t('vazio ou inválido: devolve texto vazio, a faixa não mostra o trecho', () => {
  assert.equal(dayAndTime(null, agora), '');
  assert.equal(dayAndTime(undefined, agora), '');
  assert.equal(dayAndTime('', agora), '');
  assert.equal(dayAndTime('lixo', agora), '');
});

console.log(`${passed} testes de dia e hora passaram`);
