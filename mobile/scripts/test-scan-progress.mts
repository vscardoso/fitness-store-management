// Progresso da leitura da foto e foto menor. Rodar: node scripts/test-scan-progress.mts
import assert from 'node:assert/strict';
import { scanPercent } from '../utils/scanProgress.ts';
import { fitSize } from '../utils/imageFit.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

t('progresso só sobe: preparar < enviar < analisar < pronto', () => {
  assert.ok(scanPercent('prepare') < scanPercent('upload', 0));
  assert.ok(scanPercent('upload', 1) <= scanPercent('analyze', 0) + 1e-9);
  assert.ok(scanPercent('analyze', 0, 5) < scanPercent('analyze', 0, 20));
  assert.equal(scanPercent('done'), 1);
});
t('envio: 0% é 5% e 100% é 35% (medido de verdade)', () => {
  assert.equal(scanPercent('upload', 0), 0.05);
  assert.ok(Math.abs(scanPercent('upload', 1) - 0.35) < 1e-9);
  assert.ok(Math.abs(scanPercent('upload', 0.5) - 0.2) < 1e-9);
});
t('análise nunca passa de 92% antes da resposta, mesmo demorando minutos', () => {
  assert.ok(scanPercent('analyze', 0, 29) < 0.92);
  assert.ok(scanPercent('analyze', 0, 600) < 0.9201);
  assert.ok(scanPercent('analyze', 0, 600) > 0.9);
});
t('valores estranhos não quebram a barra', () => {
  assert.equal(scanPercent('upload', Number.NaN), 0.05);
  assert.equal(scanPercent('upload', 9), scanPercent('upload', 1));
  assert.equal(scanPercent('analyze', 0, -5), scanPercent('analyze', 0, 0));
});
t('foto menor: só diminui, mantém a proporção, nunca aumenta', () => {
  assert.deepEqual(fitSize(4032, 3024), { width: 1280, height: 960, scaled: true });
  assert.deepEqual(fitSize(3024, 4032), { width: 960, height: 1280, scaled: true });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600, scaled: false });
  assert.deepEqual(fitSize(1280, 1280), { width: 1280, height: 1280, scaled: false });
});
console.log(`${n} testes ok`);
