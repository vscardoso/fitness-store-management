/** Barra do relatório mensal: em mês de prejuízo as porcentagens são sobre o faturamento e o prejuízo aparece com o valor. */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { monthParts, shareText } from '../utils/monthBar.ts';

const soma = (xs: { amount: number }[]) => Math.round(xs.reduce((t, x) => t + x.amount, 0) * 100) / 100;

// lucro: as fatias somam o faturamento e a última é o lucro
const bom = { revenue: 1000, cost: 400, expenses: 250, gifts: 30, vouchers: 20, net_profit: 300 };
assert.equal(soma(monthParts(bom)), 1000);
assert.deepEqual(monthParts(bom).map((p) => p.key), ['cost', 'expenses', 'gifts', 'vouchers', 'result']);
assert.equal(monthParts(bom).at(-1)!.label, 'Lucro do mês');
assert.equal(shareText(400, bom.revenue, 'do faturamento'), '40% do faturamento');

// prejuízo: 285,31 vendidos e 48.000 de despesa. Antes: "Lucro do mês R$ 0,00" e porcentagem sobre a soma dos gastos
const ruim = { revenue: 285.31, cost: 100.31, expenses: 48000, net_profit: -47815 };
const partes = monthParts(ruim);
assert.equal(soma(partes), 285.31);
assert.deepEqual(partes.map((p) => p.key), ['cost', 'expenses', 'result']);
assert.deepEqual({ ...partes.at(-1)! }, { key: 'result', label: 'Prejuízo do mês', amount: -47815 });
assert.equal(shareText(100.31, ruim.revenue, 'do faturamento'), '35% do faturamento');
assert.equal(shareText(48000, ruim.revenue, 'do faturamento'), '16.824% do faturamento');
assert.equal(shareText(-47815, ruim.revenue, 'do faturamento'), '');
assert.equal(shareText(10, 0, 'do faturamento'), '');
assert.equal(shareText(26.97, 30296.13, 'das vendas'), 'menos de 1% das vendas');
assert.equal(shareText(0, 30296.13, 'das vendas'), '0% das vendas');

// Trava: services/api.ts entrega um Error com `.status` e a frase do servidor em `.message`, SEM `.response`. Ler o motivo por
// `error.response.data.detail` sempre dá vazio (a tela mostrava "Erro ao ..." no lugar do motivo) e `error.response.status` também
// (a conferência com duas pessoas não reconhecia o 409). Use parseApiError(error) e errorStatus(error).
const raiz = join(import.meta.dirname, '..');
const ruins: string[] = [];
const andar = (dir: string) => {
  for (const nome of readdirSync(dir)) {
    const p = join(dir, nome);
    if (statSync(p).isDirectory()) { andar(p); continue; }
    if (!/\.tsx?$/.test(nome) || /services[\\/]api\.ts$|utils[\\/](apiError|friendlyError)\.ts$/.test(p)) continue;
    readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/response\??\.(data\??\.detail|status\b)/.test(l)) ruins.push(`${p.slice(raiz.length + 1)}:${i + 1}`); });
  }
};
for (const d of ['app', 'components', 'hooks', 'services', 'utils', 'store']) andar(join(raiz, d));
assert.deepEqual(ruins, [], `use parseApiError(error) ou errorStatus(error) em: ${ruins.join(', ')}`);

console.log('test-month-bar ok');
