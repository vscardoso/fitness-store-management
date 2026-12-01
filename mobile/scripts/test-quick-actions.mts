// Botão + da Início: só o que a loja usa, apontando para os serviços novos. Rodar: node scripts/test-quick-actions.mts
import assert from 'node:assert/strict';
import { quickActionsFor } from '../utils/quickActions.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const ids = (o: { manager: boolean; receberCompra: boolean }) => quickActionsFor(o).map((a) => a.id);
const routes = (o: { manager: boolean; receberCompra: boolean }) => quickActionsFor(o).map((a) => a.route);

t('gerente com a tela nova: venda, receber compra, escanear, etiquetas, consultar, cliente', () => {
  assert.deepEqual(ids({ manager: true, receberCompra: true }), ['new-sale', 'receive', 'scan-piece', 'labels', 'consult', 'new-customer']);
});
t('novo produto e nova entrada não aparecem mais (viraram a Receber compra)', () => {
  const r = routes({ manager: true, receberCompra: true });
  assert.ok(!r.includes('/entries/add') && !r.includes('/products/wizard') && !r.some((x) => x.includes('wizard')));
  assert.ok(r.includes('/receber') && r.includes('/receber?scan=1') && r.includes('/etiquetas/fila'));
});
t('vendedora e caixa veem só o que podem usar: vender e consultar peça', () => {
  assert.deepEqual(ids({ manager: false, receberCompra: true }), ['new-sale', 'consult']);
  assert.deepEqual(ids({ manager: false, receberCompra: false }), ['new-sale', 'consult']);
});
t('com a chave desligada volta aos caminhos antigos (nada some do app)', () => {
  const r = routes({ manager: true, receberCompra: false });
  assert.ok(r.includes('/products/wizard') && r.includes('/entries/add') && !r.includes('/receber'));
});
t('toda ação tem título, texto, ícone, rota e cor; sem repetir id nem rota', () => {
  for (const o of [{ manager: true, receberCompra: true }, { manager: true, receberCompra: false }, { manager: false, receberCompra: true }]) {
    const list = quickActionsFor(o);
    for (const a of list) assert.ok(a.title && a.subtitle && a.icon && a.route.startsWith('/') && a.tone, a.id);
    assert.equal(new Set(list.map((a) => a.id)).size, list.length);
    assert.equal(new Set(list.map((a) => a.route)).size, list.length);
    assert.ok(list.length % 2 === 0, 'grade de 2 colunas sem sobrar card');
  }
});
console.log(`${n} testes ok`);
