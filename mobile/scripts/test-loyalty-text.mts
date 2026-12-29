// node scripts/test-loyalty-text.mts
import assert from 'node:assert/strict';
import { describeLoyalty, formatPoints } from '../utils/loyaltyText.ts';
import { parseNumberBr } from '../utils/cashMoney.ts';

let ok = 0;
const t = (nome: string, fn: () => void) => { fn(); ok++; console.log('ok', nome); };
t('regra de hoje: 1 ponto a cada R$ 10, ponto vale R$ 0,10 = 1% de cashback, sem validade', () => {
  assert.equal(describeLoyalty({ enabled: true, spend_per_point: 10, point_value: 0.1, min_redeem: 0, expiry_days: null }),
    'A cada R$ 10,00 em compras, a cliente ganha 1 ponto. Cada ponto vale R$ 0,10 de desconto (é como 1,0% de cashback). Os pontos não vencem.');
});
t('com validade e mínimo', () => {
  const s = describeLoyalty({ enabled: true, spend_per_point: 20, point_value: 0.5, min_redeem: 50, expiry_days: 90 });
  assert.ok(s.includes('vencem 90 dias depois da compra') && s.includes('a partir de 50 pontos') && s.includes('2,5% de cashback'));
});
t('desligado', () => {
  assert.equal(describeLoyalty({ enabled: false, spend_per_point: 10, point_value: 0.1, min_redeem: 0, expiry_days: null }),
    'Programa desligado: ninguém ganha nem usa pontos.');
});
t('pontos escritos: milhar com ponto, saldo quebrado sem arredondar', () => {
  assert.deepEqual([0, 7, 314.99, 1500, 1234567.5, -1500].map(formatPoints), ['0', '7', '314,99', '1.500', '1.234.567,5', '-1.500']);
  assert.ok(describeLoyalty({ enabled: true, spend_per_point: 10, point_value: 0.1, min_redeem: 1000, expiry_days: null }).includes('a partir de 1.000 pontos'));
});
t('pontos digitados: "1.500" é mil e quinhentos, não 1,5', () => {
  const casos: [string, number][] = [['1500', 1500], ['1.500', 1500], ['-1.500', -1500], ['1.500,50', 1500.5], ['0,10', 0.1], ['0.100', 0.1], ['12.5', 12.5], ['-3', -3], ['12.345.678', 12345678]];
  for (const [txt, n] of casos) assert.equal(parseNumberBr(txt), n, txt);
  for (const ruim of ['', '-', ',', '1-2', '1,2,3', 'abc']) assert.ok(Number.isNaN(parseNumberBr(ruim)), ruim);
});
console.log(`${ok} testes OK`);
