/**
 * Grade das contas em "Dinheiro agora" (Financeiro): colunas iguais pela largura medida, sem deixar uma conta
 * sozinha numa linha larga. 3 contas = 3 colunas; 4 = 2x2; 5 = 3 + 2 (a última linha fica centralizada).
 * Antes cada quadro crescia para ocupar a linha e, no celular, o terceiro virava uma faixa inteira à parte.
 */
export const ACCOUNT_GAP = 8;
const MIN_TILE = 96;     // abaixo disso o valor em R$ já não cabe nem encolhendo a fonte
const MAX_TILE = 220;    // em tela larga os quadros não esticam: ficam do mesmo tamanho e centralizados

/** Quantas colunas usar para `count` contas numa linha de `width` px. Sem medida ainda: até 3 lado a lado. */
export function accountColumns(width: number, count: number, minTile = MIN_TILE, gap = ACCOUNT_GAP): number {
  if (count <= 1) return 1;
  if (!(width > 0)) return Math.min(count, 3);
  const maxCols = Math.max(1, Math.floor((width + gap) / (minTile + gap)));
  const rows = Math.ceil(count / maxCols);
  return Math.ceil(count / rows);
}

/** Largura de cada quadro (px), limitada para não esticar demais em tela larga. */
export function accountTileWidth(width: number, cols: number, gap = ACCOUNT_GAP, maxTile = MAX_TILE): number {
  const w = Math.floor((width - gap * (cols - 1)) / cols);
  return Math.max(0, Math.min(w, maxTile));
}
