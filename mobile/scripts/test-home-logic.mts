// node scripts/test-home-logic.mts
import assert from 'node:assert/strict';
import { todayLine, todaySub, shortcutIds, monthLines, monthNote, monthNameOf, stockPace, paceLabel, paceAdvice, soldUnitsText } from '../utils/homeLogic.ts';

let ok = 0;
const t = (nome: string, fn: () => void) => { fn(); ok++; console.log('ok', nome); };
const money = (v: number) => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const norm = (s: string) => s.replace(/ /g, ' ');

t('sem venda hoje vira convite, não um zero solto', () => {
  assert.equal(todayLine(0, 0, money), 'Hoje: nenhuma venda ainda');
});
t('1 venda no singular, várias no plural', () => {
  assert.equal(norm(todayLine(80, 1, money)), 'Hoje: R$ 80,00 em 1 venda');
  assert.equal(norm(todayLine(1234.5, 3, money)), 'Hoje: R$ 1.234,50 em 3 vendas');
});
t('contagem inválida não quebra', () => {
  assert.equal(todayLine(10, NaN as any, money), 'Hoje: nenhuma venda ainda');
});

const pct = (v: number) => v.toFixed(1).replace('.', ',') + '%';
const spct = (v: number) => (v > 0 ? '+' : '') + pct(v);
t('dia com devolução maior que a venda (caso real de 22/11/2026): diz o vendido e o devolvido, não uma venda negativa', () => {
  // vendeu R$ 450,00 (1 venda), devolveu R$ 712,14 de uma venda de outro dia: líquido -R$ 262,14
  assert.equal(norm(todayLine(-262.14, 1, money, 450, 712.14)), 'Hoje: R$ 450,00 em 1 venda · devolveu R$ 712,14');
  assert.equal(todaySub({ net: -262.14, refunds: 712.14, profit: -262.14, margin: 0, count: 1, trend: 0 }, money, pct, spct), null);   // sem lucro nem margem
});
t('dia sem venda mas com devolução: diz que não vendeu e quanto devolveu', () => {
  assert.equal(norm(todayLine(-50, 0, money, 0, 50)), 'Hoje: nenhuma venda · devolveu R$ 50,00');
  assert.equal(todayLine(0, 0, money, 0, 0), 'Hoje: nenhuma venda ainda');
});
t('dia normal continua igual: lucro, margem e variação; sem venda não há linha de baixo', () => {
  assert.equal(norm(todayLine(80, 1, money, 80, 0)), 'Hoje: R$ 80,00 em 1 venda');
  assert.equal(norm(todaySub({ net: 100, refunds: 0, profit: 40, margin: 40, count: 2, trend: 12.5 }, money, pct, spct)!), 'Lucro de hoje R$ 40,00 · margem 40,0% · +12,5% vs ontem');
  assert.equal(todaySub({ net: 0, refunds: 0, profit: 0, margin: 0, count: 0, trend: 0 }, money, pct, spct), null);
});
t('dia com líquido zero ou negativo sem devolução (venda abaixo do custo): lucro sem margem', () => {
  assert.equal(norm(todaySub({ net: 0, refunds: 0, profit: -5, margin: 0, count: 1, trend: 0 }, money, pct, spct)!), 'Lucro de hoje R$ -5,00');
});

t('atalhos: quem gerencia vê Entradas, Financeiro, Etiquetas e Consultar; quem vende não vê dinheiro nem entrada', () => {
  assert.deepEqual(shortcutIds('admin'), ['products', 'entries', 'finance', 'consult']);
  assert.deepEqual(shortcutIds('manager'), ['products', 'entries', 'expenses', 'consult']);
  assert.deepEqual(shortcutIds('seller'), ['consult', 'products', 'customers', 'conditional']);
  assert.deepEqual(shortcutIds('cashier'), ['consult', 'products', 'customers', 'cash']);
  assert.ok(!shortcutIds('seller').includes('finance' as any) && !shortcutIds('seller').includes('entries' as any));
});
t('são sempre quatro e sem repetir (cabem numa linha, sem rolar de lado)', () => {
  for (const m of ['admin', 'manager', 'seller', 'cashier'] as const) { const l = shortcutIds(m); assert.equal(l.length, 4); assert.equal(new Set(l).size, 4); }
});

t('conta do mês: as linhas somam o "sobrou" (vendeu - custo - gastos - brindes)', () => {
  const r = { revenue: 1000, cmv: 400, total_expenses: 150.5, gifts_total: 20 };
  const l = monthLines(r);
  assert.deepEqual(l.map((x) => x.id), ['revenue', 'cmv', 'expenses', 'gifts']);
  const soma = l.reduce((s, x) => s + x.sign * x.value, 0);
  assert.equal(Math.round(soma * 100), Math.round((1000 - 400 - 150.5 - 20) * 100));
});
t('brinde zerado ou ausente não vira linha (só admin tem; para os outros o servidor já soma nos gastos)', () => {
  assert.equal(monthLines({ revenue: 10, cmv: 4, total_expenses: 1, gifts_total: 0 }).length, 3);
  assert.equal(monthLines({ revenue: 10, cmv: 4, total_expenses: 1, gifts_total: null }).length, 3);
  assert.equal(monthLines({ revenue: 10, cmv: 4, total_expenses: 1 }).length, 3);
});
t('vale-compras vira linha própria no fim e a conta fecha (só admin recebe; zero não aparece)', () => {
  const r = { revenue: 159.9, cmv: 76.66, total_expenses: 0, gifts_total: 0, vouchers_total: 100 };
  const l = monthLines(r);
  assert.deepEqual(l.map((x) => x.id), ['revenue', 'cmv', 'expenses', 'vouchers']);
  const soma = l.reduce((s, x) => s + x.sign * Math.round(x.value * 100), 0);
  assert.equal(soma, Math.round((159.9 - 76.66 - 100) * 100));   // -16,76
  assert.equal(monthLines({ revenue: 10, cmv: 4, total_expenses: 1, vouchers_total: 0 }).length, 3);
  assert.equal(monthLines({ revenue: 10, cmv: 4, total_expenses: 1, vouchers_total: null }).length, 3);
});
t('valor que vem como texto do servidor é lido como número', () => {
  const l = monthLines({ revenue: '419.60' as any, cmv: '134.50' as any, total_expenses: '0.00' as any });
  assert.equal(l[0].value, 419.6);
});
t('frase do mês: lucro positivo diz que não é o dinheiro das contas', () => {
  const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;
  const txt = monthNote({ revenue: 1000, cmv: 400, total_expenses: 100, net_profit: 500 }, brl);
  assert.match(txt, /^Lucro: o que as vendas deixaram/);
  assert.match(txt, /Não é o dinheiro das contas: ele está em Financeiro\.$/);
});
t('frase do mês negativo (caso real, nov/2026): explica que os gastos passaram do que as vendas deixaram', () => {
  const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;
  const txt = monthNote({ revenue: 19907.35, cmv: 11103.43, total_expenses: 10379.55, gifts_total: 422, net_profit: -1997.63 }, brl);
  assert.match(txt, /Os gastos e brindes do mês \(R\$ 10801,55\) passaram do que as vendas deixaram depois do custo das peças \(R\$ 8803,92\)/);
  assert.match(txt, /Financeiro\.$/);
  assert.ok(!/brindes/.test(monthNote({ revenue: 10, cmv: 8, total_expenses: 5, net_profit: -3 }, brl)));   // sem brinde, a frase não fala de brinde
  assert.ok(!/—|--/.test(txt));                                                                          // sem travessão
});
t('frase do mês negativo cita só o que o bloco mostra: gastos, brindes e vales', () => {
  const brl = (n: number) => `R$ ${n.toFixed(2).replace('.', ',')}`;
  const base = { revenue: 159.9, cmv: 76.66, total_expenses: 0, net_profit: -16.76 };
  assert.match(monthNote({ ...base, vouchers_total: 100 }, brl), /^Os gastos e vales do mês \(R\$ 100,00\) passaram do que as vendas deixaram depois do custo das peças \(R\$ 83,24\)/);
  assert.match(monthNote({ ...base, gifts_total: 10, vouchers_total: 100 }, brl), /^Os gastos, brindes e vales do mês \(R\$ 110,00\)/);
  assert.match(monthNote({ ...base, gifts_total: 10 }, brl), /^Os gastos e brindes do mês \(R\$ 10,00\)/);
  assert.ok(!/vales/.test(monthNote({ ...base, vouchers_total: 0 }, brl)));   // sem vale, a frase não fala de vale
});
t('nome do mês em português e minúsculo', () => {
  assert.equal(monthNameOf(new Date(2026, 10, 12)), 'novembro');
  assert.equal(monthNameOf(new Date(2026, 2, 3)), 'março');
});

t('giro com poucas vendas não vira "crítico" nem manda fazer promoção agressiva', () => {
  assert.equal(stockPace(12, 47), 'critical');
  assert.equal(stockPace(0.8, 3), 'few');
  assert.equal(stockPace(0, 0), 'few');
  assert.equal(paceLabel('few'), 'Poucas vendas');
  assert.ok(!/agressiv|cr[ií]tic/i.test(paceAdvice('few') + paceAdvice('critical') + paceLabel('critical')));
});
t('giro com vendas suficientes segue as faixas 70 e 40', () => {
  assert.equal(stockPace(80, 100), 'excellent');
  assert.equal(stockPace(40, 100), 'moderate');
  assert.equal(stockPace(39.9, 100), 'critical');
  assert.equal(stockPace(90, 9), 'few');
});
t('unidades vendidas no singular e no plural', () => {
  assert.equal(soldUnitsText(1), '1 un vendida');
  assert.equal(soldUnitsText(2), '2 un vendidas');
});

console.log(`${ok} testes de regras da Home passaram`);
