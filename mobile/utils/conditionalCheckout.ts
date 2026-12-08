/**
 * Venda das peças que a cliente ficou num envio condicional, sem React (testado em scripts/test-conditional-checkout.mts).
 *
 * A tela do envio marca o que ficou, voltou, estragou ou se perdeu (rascunho em `conditionalProcessingStore`). Quando
 * ficou alguma peça, ela vira um carrinho e abre o MESMO checkout do PDV: formas de pagamento, parcelas, crediário, pontos e
 * troco são o código da venda comum. Este arquivo só traduz o rascunho em duas coisas:
 *  - as linhas do carrinho (só o que ficou, pelo preço combinado quando o envio saiu);
 *  - as linhas do `process-return` (TODAS as peças do envio, com o destino de cada uma), que é o que o servidor usa
 *    para devolver ao estoque o que não foi vendido e criar a venda numa única operação.
 */

import type { ProcessReturnItemDTO, ShipmentItemStatus } from '@/types/conditional';

/** O que a tela do envio decidiu para uma peça (o mesmo formato do rascunho). */
export interface PieceDraft {
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  notes?: string;
}

/** Campos do item do envio que esta conta usa. */
export interface ShipmentPiece {
  id: number;
  product_id: number;
  variant_id?: number | null;
  quantity_sent: number;
  unit_price: number;
  product_name?: string | null;
  product_sku?: string | null;
  variant_sku?: string | null;
  variant_size?: string | null;
  variant_color?: string | null;
  variant_code?: string | null;
}

export interface KeptLine {
  piece: ShipmentPiece;
  quantity: number;
  /** "M / Azul", igual ao que o PDV mostra no carrinho; vazio quando a peça não tem variação. */
  variantLabel?: string;
}

const cents = (v: number): number => Math.round((Number(v) + Number.EPSILON) * 100);

/** "M / Azul" (tamanho, cor) ou undefined. */
export function variantLabel(piece: Pick<ShipmentPiece, 'variant_size' | 'variant_color'>): string | undefined {
  const parts = [piece.variant_size, piece.variant_color].filter(Boolean) as string[];
  return parts.length > 0 ? parts.join(' / ') : undefined;
}

/** Peças que a cliente ficou, na ordem do envio. Peça sem rascunho ou com 0 ficou fora. */
export function keptLines(pieces: ShipmentPiece[], drafts: Record<number, PieceDraft | undefined>): KeptLine[] {
  const lines: KeptLine[] = [];
  for (const piece of pieces) {
    const kept = drafts[piece.id]?.quantity_kept ?? 0;
    if (kept > 0) lines.push({ piece, quantity: kept, variantLabel: variantLabel(piece) });
  }
  return lines;
}

/** Quantas peças ficaram e quanto valem (centavos exatos), pelo preço de cada peça no envio. */
export function keptTotals(pieces: ShipmentPiece[], drafts: Record<number, PieceDraft | undefined>): { count: number; totalCents: number } {
  let count = 0;
  let totalCents = 0;
  for (const { piece, quantity } of keptLines(pieces, drafts)) {
    count += quantity;
    totalCents += cents(piece.unit_price) * quantity;
  }
  return { count, totalCents };
}

/** Quantas peças tiveram cada destino (somando todas as linhas do envio). */
export function decisionCounts(pieces: ShipmentPiece[], drafts: Record<number, PieceDraft | undefined>) {
  const c = { kept: 0, returned: 0, damaged: 0, lost: 0 };
  for (const piece of pieces) {
    const d = drafts[piece.id];
    if (!d) continue;
    c.kept += d.quantity_kept;
    c.returned += d.quantity_returned;
    c.damaged += d.quantity_damaged;
    c.lost += d.quantity_lost;
  }
  return c;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Frase do checkout: o que a venda leva e o que acontece com o resto quando a lojista concluir.
 * "Ficou com 3 peças. As outras 2 voltam ao estoque. 1 danificada ou perdida vira prejuízo."
 */
export function checkoutNote(c: { kept: number; returned: number; damaged: number; lost: number }): string {
  const parts = [`Ficou com ${plural(c.kept, 'peça', 'peças')}.`];
  if (c.returned > 0) {
    parts.push(`${c.returned === 1 ? 'A outra volta' : `As outras ${c.returned} voltam`} ao estoque quando você concluir.`);
  }
  const bad = c.damaged + c.lost;
  if (bad > 0) {
    parts.push(`${plural(bad, 'peça danificada ou perdida vira', 'peças danificadas ou perdidas viram')} prejuízo.`);
  }
  return parts.join(' ');
}

/** Todas as peças marcadas (nada pendente): ficou + voltou + danificada + perdida = enviada, em cada peça. */
export function allPiecesDecided(pieces: ShipmentPiece[], drafts: Record<number, PieceDraft | undefined>): boolean {
  return pieces.every((piece) => {
    const d = drafts[piece.id];
    if (!d) return false;
    return d.quantity_kept + d.quantity_returned + d.quantity_damaged + d.quantity_lost === piece.quantity_sent;
  });
}

/** Destino principal de uma peça (o servidor confere as quantidades; o status é só o resumo dela). */
export function pieceStatus(d: PieceDraft): ShipmentItemStatus {
  if (d.quantity_kept > 0) return 'KEPT';
  if (d.quantity_returned > 0) return 'RETURNED';
  if (d.quantity_damaged > 0) return 'DAMAGED';
  if (d.quantity_lost > 0) return 'LOST';
  return 'SENT';
}

/** Linhas do `process-return`: TODAS as peças do envio, cada uma com o que ficou, voltou, estragou ou se perdeu. */
export function returnItems(pieces: ShipmentPiece[], drafts: Record<number, PieceDraft | undefined>): ProcessReturnItemDTO[] {
  return pieces.map((piece) => {
    const d: PieceDraft = drafts[piece.id] ?? {
      quantity_kept: 0, quantity_returned: 0, quantity_damaged: 0, quantity_lost: 0,
    };
    return {
      id: piece.id,
      quantity_kept: d.quantity_kept,
      quantity_returned: d.quantity_returned,
      quantity_damaged: d.quantity_damaged,
      quantity_lost: d.quantity_lost,
      status: pieceStatus(d),
      notes: d.notes || undefined,
    };
  });
}

/**
 * Produto "de exibição" para o carrinho (o mesmo formato que o PDV monta em `addVariantItem`): nome, código da
 * etiqueta e o preço combinado no envio (não o preço de tabela de hoje).
 */
export function cartProductFor(line: KeptLine) {
  const { piece } = line;
  return {
    id: piece.product_id,
    name: piece.product_name || `Produto #${piece.product_id}`,
    sku: piece.variant_sku || piece.product_sku || '',
    display_code: piece.variant_code ?? undefined,
    price: piece.unit_price,
    current_stock: line.quantity,
    is_active: true,
    is_catalog: false,
    variant_id: piece.variant_id ?? undefined,
    variant_label: line.variantLabel,
  };
}
