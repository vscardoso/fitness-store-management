// Regra do projeto: conteúdo (cartão, botão, linha de lista, campo, texto) NUNCA tem altura fixa.
// Altura fixa corta texto quando o nome é longo, a fonte do aparelho é maior ou a tela é estreita
// (caso real: modal Ações Rápidas com aspectRatio + overflow hidden cortava "Condicional").
// Use `minHeight` (cresce com o conteúdo). Altura fixa só vale para coisa puramente visual (ícone, avatar, foto,
// ponto, barra, divisor...), reconhecida pelo NOME do estilo, ou com a exceção escrita no código:
//     height: 44, // altura-fixa-ok: motivo curto
//
// Como funciona: varre os `StyleSheet.create` de app/ e components/. Um estilo de CONTEÚDO com `height: N` ou
// `aspectRatio: N` numérico é violação. As violações que já existiam em 09/12/2026 ficam em
// sem-altura-fixa.baseline.json. O teste falha se aparecer violação NOVA e também se uma antiga for corrigida e continuar
// na lista (a lista só pode diminuir: rode `node scripts/test-sem-altura-fixa.mts --encolher` para tirá-la).
// Limite conhecido: só enxerga estilos em bloco (`nome: {` com `height:` numa linha própria); `style={{ height: 40 }}`
// inline não é lido.
// Rodar: node mobile/scripts/test-sem-altura-fixa.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = process.env.ALTURA_FIXA_RAIZ ? path.resolve(process.env.ALTURA_FIXA_RAIZ) : path.resolve(AQUI, '..');
const BASELINE = process.env.ALTURA_FIXA_BASELINE
  ? path.resolve(process.env.ALTURA_FIXA_BASELINE)
  : path.join(AQUI, 'sem-altura-fixa.baseline.json');

// Palavras do nome do estilo (separadas por maiúscula) que marcam algo puramente visual.
const VISUAL = new Set([
  'icon', 'avatar', 'image', 'img', 'photo', 'thumb', 'thumbnail', 'logo', 'dot', 'divider', 'separator', 'line', 'bar',
  'badge', 'circle', 'handle', 'indicator', 'skeleton', 'track', 'progress', 'fill', 'spacer', 'shadow', 'overlay',
  'backdrop', 'qr', 'camera', 'preview', 'swatch', 'color', 'marker', 'pin', 'check', 'radio', 'switch', 'knob', 'fab',
  'close', 'chevron', 'arrow',
]);

function ehVisual(nome: string): boolean {
  const palavras = nome.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_]+/);
  return palavras.some((p) => VISUAL.has(p) || VISUAL.has(p.replace(/s$/, '')));
}

const BLOCO = /^\s{2,8}([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\{\s*$/;
const ALTURA = /^\s+(height|aspectRatio)\s*:\s*([0-9.]+)\s*,?\s*(\/\/.*)?$/;
const EXCECAO = /altura-fixa-ok:\s*\S/;

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    if (n.name === 'node_modules' || n.name.startsWith('.')) continue;
    const p = path.join(dir, n.name);
    if (n.isDirectory()) walk(p, out); else if (p.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** `height`/`aspectRatio` numérico como propriedade DIRETA do estilo (não dentro de `shadowOffset: { height: 2 }` etc.). */
function temAlturaDireta(corpo: string[]): boolean {
  let prof = 0;
  for (const l of corpo) {
    if (prof === 0 && ALTURA.test(l)) return true;
    prof += (l.match(/\{/g) ?? []).length - (l.match(/\}/g) ?? []).length;
  }
  return false;
}

/** Violações encontradas hoje, como chaves "arquivo::estilo" (ordenadas). */
function achar(): string[] {
  const achados = new Set<string>();
  for (const raiz of ['app', 'components']) {
    for (const arq of walk(path.join(MOBILE, raiz))) {
      const rel = path.relative(MOBILE, arq).replace(/\\/g, '/');
      const linhas = fs.readFileSync(arq, 'utf8').split(/\r?\n/);
      let i = 0;
      while (i < linhas.length) {
        const m = BLOCO.exec(linhas[i]);
        if (!m) { i += 1; continue; }
        const nome = m[1];
        const corpo: string[] = [];
        let prof = 1;
        let j = i + 1;
        while (j < linhas.length && prof > 0) {
          prof += (linhas[j].match(/\{/g) ?? []).length - (linhas[j].match(/\}/g) ?? []).length;
          if (prof > 0) corpo.push(linhas[j]);
          j += 1;
        }
        const temAltura = temAlturaDireta(corpo);
        const temExcecao = EXCECAO.test(linhas[i]) || corpo.some((l) => EXCECAO.test(l));
        if (temAltura && !temExcecao && !nome.includes('shadowOffset') && !ehVisual(nome)) achados.add(`${rel}::${nome}`);
        i = j > i ? j : i + 1;
      }
    }
  }
  return [...achados].sort();
}

const hoje = achar();
const antigas: string[] = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : [];

if (process.argv.includes('--encolher')) {
  const restantes = antigas.filter((k) => hoje.includes(k));
  fs.writeFileSync(BASELINE, JSON.stringify(restantes, null, 2) + '\n');
  console.log(`baseline encolhida de ${antigas.length} para ${restantes.length} violações`);
  process.exit(0);
}
if (process.argv.includes('--criar-baseline')) {
  fs.writeFileSync(BASELINE, JSON.stringify(hoje, null, 2) + '\n');
  console.log(`baseline criada com ${hoje.length} violações`);
  process.exit(0);
}

const novas = hoje.filter((k) => !antigas.includes(k));
const corrigidas = antigas.filter((k) => !hoje.includes(k));

assert.deepEqual(
  novas,
  [],
  `altura fixa em conteúdo (corta texto em tela estreita). Troque height/aspectRatio por minHeight, ou, se for algo puramente visual, ` +
    `escreva "// altura-fixa-ok: motivo" na linha. Estilos: ${novas.join(', ')}`,
);
assert.deepEqual(
  corrigidas,
  [],
  `estas violações já foram corrigidas e ainda estão na lista; rode "node scripts/test-sem-altura-fixa.mts --encolher" para tirá-las: ${corrigidas.join(', ')}`,
);
console.log(`ok nenhuma altura fixa nova em conteúdo (${antigas.length} antigas na lista, só pode diminuir)`);
