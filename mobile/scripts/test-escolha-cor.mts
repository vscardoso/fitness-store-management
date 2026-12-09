// Escolha de cor em lista (ColorPicker) e tamanho do produto. Rodar: node scripts/test-escolha-cor.mts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normColor, titleCaseColor, resolveColor as resolver, colorExists as existe } from '../utils/colorChoice.ts';
import { DEFAULT_COLORS } from '../types/productVariant.ts';

const PALETA = DEFAULT_COLORS.map((c) => c.value);   // a mesma paleta que o app usa
const resolveColor = (typed: string, own: string[] = []) => resolver(typed, PALETA, own);
const colorExists = (typed: string, own: string[] = []) => existe(typed, PALETA, own);

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const raiz = join(import.meta.dirname, '..');
const ler = (p: string) => readFileSync(join(raiz, p), 'utf8');

t('normColor ignora acento, maiúscula e espaço duplicado', () => {
  assert.equal(normColor('  Verde   LIMÃO '), 'verde limao');
  assert.equal(normColor(null), '');
});
t('titleCaseColor: inicial de cada palavra em maiúscula', () => {
  assert.equal(titleCaseColor('verde  limão'), 'Verde Limão');
  assert.equal(titleCaseColor('PRETO'), 'Preto');
});
t('a paleta do sistema existe e não tem nome repetido', () => {
  assert.ok(PALETA.length > 20);
  const keys = PALETA.map(normColor);
  assert.equal(new Set(keys).size, keys.length);
});
t('cor digitada que existe na paleta vira a grafia da paleta (não cria "preto" ao lado de "Preto")', () => {
  assert.deepEqual(resolveColor('preto'), { name: 'Preto', isNew: false });
  assert.deepEqual(resolveColor('  PRETO '), { name: 'Preto', isNew: false });
});
t('a grafia do PRODUTO vence a da paleta', () => {
  assert.deepEqual(resolveColor('verde limao', ['Verde Limão']), { name: 'Verde Limão', isNew: false });
  assert.deepEqual(resolveColor('preto', ['PRETO']), { name: 'PRETO', isNew: false });
});
t('cor que não existe em lugar nenhum é cor NOVA, com iniciais maiúsculas', () => {
  assert.deepEqual(resolveColor('azul bebê turquesa glacial'), { name: 'Azul Bebê Turquesa Glacial', isNew: true });
  assert.equal(colorExists('azul bebê turquesa glacial'), false);
});
t('colorExists: vazio nunca existe; do produto ou da paleta existe', () => {
  assert.equal(colorExists(''), false);
  assert.equal(colorExists('   '), false);
  assert.equal(colorExists('Preto'), true);
  assert.equal(colorExists('cor so do produto', ['Cor só do Produto']), true);   // cor que só o produto tem, sem acento
  assert.equal(colorExists('cor so do produto'), false);                          // sem o produto, não está na paleta
});
t('as duas telas que lançam variação usam a lista, não campo de texto livre', () => {
  for (const f of ['components/entries/AddVariantModal.tsx', 'app/entries/add.tsx']) {
    const src = ler(f);
    assert.match(src, /<ColorPicker/, `${f} sem ColorPicker`);
    assert.match(src, /<SizePicker/, `${f} sem SizePicker`);
    assert.doesNotMatch(src, /label="Cor \(ex\.: Preto\)"/, `${f} ainda tem o campo de cor digitado`);
    assert.doesNotMatch(src, /label="Tamanho \(ex\.: G\)"/, `${f} ainda tem o campo de tamanho digitado`);
    assert.match(src, /resolveColor\(/, `${f} não normaliza a cor antes de enviar`);
  }
});
console.log(`${n} testes de escolha de cor passaram`);
