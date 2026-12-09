// Gerar e entregar num toque só: o compartilhar é tentado logo depois de gerar e nunca derruba a tela. Rodar: node scripts/test-pdf-auto-deliver.mts
import assert from 'node:assert/strict';
import { tryDeliverNow } from '../utils/pdfAutoDeliver.ts';

let n = 0;
const t = async (name: string, fn: () => Promise<void>) => { await fn(); n += 1; console.log('ok', name); };

await t('chama o compartilhar uma vez, no modo auto, e devolve o resultado', async () => {
  const calls: (string | undefined)[] = [];
  const r = await tryDeliverNow({ deliver: async (m) => { calls.push(m); return 'shared'; } });
  assert.equal(r, 'shared');
  assert.deepEqual(calls, ['auto']);   // 'auto' decide sozinho: compartilha, ou abre o PDF, ou (iPhone) devolve blocked
});
await t('iPhone recusou (toque expirou): devolve blocked, a tela cai no botão', async () => {
  assert.equal(await tryDeliverNow({ deliver: async () => 'blocked' }), 'blocked');
});
await t('a pessoa fechou o compartilhar: devolve cancelled, sem erro', async () => {
  assert.equal(await tryDeliverNow({ deliver: async () => 'cancelled' }), 'cancelled');
});
await t('falha inesperada não lança: devolve null (o PDF já está gerado e salvo)', async () => {
  assert.equal(await tryDeliverNow({ deliver: async () => { throw new Error('sem rede'); } }), null);
  assert.equal(await tryDeliverNow({ deliver: () => { throw new Error('síncrono'); } }), null);
});
console.log(`${n} testes de entrega automática do PDF passaram`);
