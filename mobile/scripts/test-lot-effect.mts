// Frases do efeito de um gasto de lote no custo das peças (node scripts/test-lot-effect.mts)
import assert from 'node:assert/strict';
import { accountEffectLine, lotEffectLines, lotEffectMessage } from '../utils/lotEffect.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

const money = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;
// o caso real de 16/12: BRÁS-12/12, 48 peças, 37 em estoque, 11 já saíram, gasto de 116,55
const real = { entry_code: 'BRÁS-12/12', amount: 116.55, units_total: 48, units_in_stock: 37, units_out: 11, in_stock_amount: 82.49, out_amount: 34.06, pct_of_goods: 4.95 };

t('lançar: as três frases do caso real, com a conta fechando (82,49 + 34,06 = 116,55)', () => {
  assert.deepEqual(lotEffectLines(real, 'add', money), [
    'BRÁS-12/12 tem 48 peças: 37 em estoque e 11 já saíram.',
    'O custo de 37 peças em estoque sobe R$ 82,49 no total (4,95% do custo de cada peça).',
    'R$ 34,06 ficam em 11 peças que já saíram e não entram no lucro: peça vendida guarda o custo da venda.',
  ]);
  assert.equal(Math.round((real.in_stock_amount + real.out_amount) * 100), Math.round(real.amount * 100));
});
t('apagar: o custo cai e o lucro das vendas já feitas não muda', () => {
  assert.deepEqual(lotEffectLines(real, 'remove', money), [
    'BRÁS-12/12 tem 48 peças: 37 em estoque e 11 já saíram.',
    'O custo de 37 peças em estoque cai R$ 82,49 no total.',
    'R$ 34,06 eram de 11 peças que já saíram: o lucro dessas vendas não muda.',
  ]);
});
t('nenhuma peça saiu: sem a linha das que já saíram', () => {
  const l = lotEffectLines({ ...real, units_in_stock: 48, units_out: 0, in_stock_amount: 116.55, out_amount: 0 }, 'add', money);
  assert.equal(l.length, 2); assert.equal(l[0], 'BRÁS-12/12 tem 48 peças: todas em estoque.'); assert.match(l[1], /sobe R\$ 116,55/);
});
t('todas as peças já saíram: o gasto não muda o custo de nenhuma peça em estoque', () => {
  const l = lotEffectLines({ ...real, units_total: 5, units_in_stock: 0, units_out: 5, in_stock_amount: 0, out_amount: 116.55 }, 'add', money);
  assert.equal(l.length, 2); assert.equal(l[0], 'BRÁS-12/12 tem 5 peças: todas já saíram.');
  assert.match(l[1], /^R\$ 116,55 ficam em 5 peças que já saíram e não entram no lucro/);
  assert.ok(!l.some((x) => /sobe/.test(x)));
});
t('uma peça só: singular certo', () => {
  const dentro = lotEffectLines({ ...real, units_total: 1, units_in_stock: 1, units_out: 0, in_stock_amount: 10, out_amount: 0, pct_of_goods: 5 }, 'add', money);
  assert.equal(dentro[0], 'BRÁS-12/12 tem 1 peça: ela está em estoque.');
  assert.equal(dentro[1], 'O custo de 1 peça em estoque sobe R$ 10,00 no total (5,00% do custo de cada peça).');
  const fora = lotEffectLines({ ...real, units_total: 1, units_in_stock: 0, units_out: 1, in_stock_amount: 0, out_amount: 10 }, 'remove', money);
  assert.equal(fora[0], 'BRÁS-12/12 tem 1 peça: ela já saiu.');
  assert.equal(fora[1], 'R$ 10,00 eram de 1 peça que já saiu: o lucro dessas vendas não muda.');
});
t('mercadoria de custo zero: sem a porcentagem (não existe "% do custo")', () => {
  const l = lotEffectLines({ ...real, pct_of_goods: null }, 'add', money);
  assert.equal(l[1], 'O custo de 37 peças em estoque sobe R$ 82,49 no total.');
});
t('lote sem peça nenhuma', () => {
  assert.deepEqual(lotEffectLines({ ...real, units_total: 0, units_in_stock: 0, units_out: 0, in_stock_amount: 0, out_amount: 0 }, 'add', money),
    ['O lote BRÁS-12/12 não tem peças: este gasto não muda o custo de nenhuma.']);
});
t('saldo da conta: lançar com conta, lançar sem conta, apagar com e sem conta, Financeiro desligado', () => {
  assert.equal(accountEffectLine('add', 'Santander', 116.55, money, true), 'O saldo de Santander cai R$ 116,55.');
  assert.equal(accountEffectLine('add', null, 116.55, money, true), 'Sem conta escolhida: o saldo das contas não muda.');
  assert.equal(accountEffectLine('add', undefined, 116.55, money, true), 'Sem conta escolhida: o saldo das contas não muda.');
  assert.equal(accountEffectLine('remove', 'Santander', 116.55, money, true), 'O saldo de Santander volta a subir R$ 116,55.');
  assert.equal(accountEffectLine('remove', null, 116.55, money, true), null);
  assert.equal(accountEffectLine('remove', 'Santander', 116.55, money, true, true),
    'Como saiu de banco, o saldo de Santander só volta a subir R$ 116,55 depois que os administradores aprovarem o pedido.');
  assert.equal(accountEffectLine('add', 'Santander', 116.55, money, true, true), 'O saldo de Santander cai R$ 116,55.');
  assert.equal(accountEffectLine('add', 'Santander', 116.55, money, false), null);
  assert.equal(accountEffectLine('add', null, 116.55, money, false), null);
});
t('texto da janela de confirmação: tudo numa frase só, sem sobrar espaço nem "null"', () => {
  const m = lotEffectMessage(real, 'remove', money, accountEffectLine('remove', 'Santander', 116.55, money, true));
  assert.match(m, /^BRÁS-12\/12 tem 48 peças/); assert.match(m, /Santander volta a subir R\$ 116,55\.$/);
  assert.ok(!/null|undefined|NaN/.test(m));
  const semConta = lotEffectMessage(real, 'remove', money, null);
  assert.ok(semConta.endsWith('o lucro dessas vendas não muda.')); assert.ok(!/\s$/.test(semConta));
});
t('nenhum texto usa travessão', () => {
  const todos = [...lotEffectLines(real, 'add', money), ...lotEffectLines(real, 'remove', money), accountEffectLine('add', null, 1, money, true)!];
  for (const x of todos) assert.ok(!/[—–]|--/.test(x), x);
});
console.log(`${passed} testes passaram`);
