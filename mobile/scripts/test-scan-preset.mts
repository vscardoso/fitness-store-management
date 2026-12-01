// Scanner IA na Receber compra: a resposta da IA vira pré-preenchimento. Rodar: node scripts/test-scan-preset.mts
import assert from 'node:assert/strict';
import { matchColor, presetFromScan, confidentDuplicate, volumeOf } from '../utils/scanPreset.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const PALETA = ['Preto', 'Branco', 'Azul', 'Azul Marinho', 'Rosa', 'Rosa Claro', 'Verde Militar', 'Off-White', 'Terracota'];

t('cor: nome igual sem acento nem caixa', () => {
  assert.equal(matchColor('PRETO', PALETA), 'Preto');
  assert.equal(matchColor('terracôta', PALETA), 'Terracota');         // acento não atrapalha
  assert.equal(matchColor('teracota', PALETA), undefined);            // erro de grafia a IA não resolve: a pessoa escolhe
  assert.equal(matchColor('Terracota', PALETA), 'Terracota');
});
t('cor: o nome mais comprido ganha ("azul marinho escuro" é Azul Marinho, não Azul)', () => {
  assert.equal(matchColor('azul marinho escuro', PALETA), 'Azul Marinho');
  assert.equal(matchColor('azul bebê', PALETA), 'Azul');
  assert.equal(matchColor('rosa claro', PALETA), 'Rosa Claro');
});
t('cor: palavra que só existe dentro de outra não casa (rosado não é Rosa)', () => {
  assert.equal(matchColor('rosado', PALETA), undefined);
  assert.equal(matchColor('', PALETA), undefined);
  assert.equal(matchColor(null, PALETA), undefined);
  assert.equal(matchColor('estampado floral', PALETA), undefined);
});
t('pré-preenchimento: nome limpo, categoria, cor da paleta, custo e preço só se maiores que zero', () => {
  const p = presetFromScan({ name: '  Conjunto   Ciclista  Aberto ', color: 'Roxo', suggested_category_id: 4, suggested_cost_price: 0, suggested_sale_price: 169.9 }, [...PALETA, 'Roxo']);
  assert.deepEqual(p, { name: 'Conjunto Ciclista Aberto', categoryId: 4, color: 'Roxo', cost: undefined, price: 169.9, size: undefined, photoUri: undefined });
  const vazio = presetFromScan({}, PALETA);
  assert.equal(vazio.name, '');
  assert.equal(vazio.categoryId, undefined);
});
t('duplicada: só com confiança de 0,65 ou mais, e a mais parecida primeiro', () => {
  assert.equal(confidentDuplicate({ possible_duplicates: [] }), null);
  assert.equal(confidentDuplicate({ possible_duplicates: [{ product_id: 1, product_name: 'A', similarity_score: 0.6 }] }), null);
  const d = confidentDuplicate({ possible_duplicates: [{ product_id: 1, product_name: 'A', similarity_score: 0.7 }, { product_id: 2, product_name: 'B', similarity_score: 0.9 }] });
  assert.equal(d?.product_id, 2);
});
t('perfume: o volume lido na embalagem vira tamanho em ML; tamanho de roupa a IA não decide', () => {
  assert.equal(volumeOf('300ml'), '300 ML');
  assert.equal(volumeOf('50 ML'), '50 ML');
  assert.equal(volumeOf('1,5 l'), '1,5 L');
  assert.equal(volumeOf('M'), undefined);
  assert.equal(volumeOf('38'), undefined);
  assert.equal(volumeOf(null), undefined);
  const p = presetFromScan({ name: 'Body Splash Dourado', size: '300ml', color: 'Dourado' }, ['Dourado'], 'file:///foto.jpg');
  assert.equal(p.size, '300 ML');
  assert.equal(p.photoUri, 'file:///foto.jpg');
  assert.equal(presetFromScan({ name: 'Legging', size: 'G' }, []).size, undefined);
});
console.log(`${n} testes ok`);
