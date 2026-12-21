/**
 * Rascunho da devolução do condicional guardado no aparelho (sem React, testado em scripts/test-conditional-draft-keep.mts).
 *
 * A tela do envio marca o que ficou, voltou, estragou ou se perdeu, peça a peça (muitas vezes bipando). Antes isso vivia só
 * na memória: se o celular apagava a tela ou o navegador recarregava o app no meio da devolução, tudo era perdido (caso real
 * de 17/12/2026, com 19 peças). Agora o rascunho é guardado no aparelho e este arquivo decide o que ainda vale:
 *  - vale por 24 horas depois da última marcação;
 *  - não vale se o envio já foi processado ou cancelado;
 *  - não vale se não bate com as peças do envio (outro envio, peça que não existe, contas que passam do enviado).
 */

export interface DraftPiece {
  id: number;
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  notes: string;
}

/** Rascunhos por envio, e dentro de cada um por peça do envio. */
export type DraftsByShipment = Record<number, Record<number, DraftPiece>>;

/** Quando cada envio teve a última marcação (ISO), para o prazo. */
export type DraftStamps = Record<number, string>;

/** Quanto tempo o rascunho vale depois da última marcação. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Tira os rascunhos vencidos (ou sem data) e as datas órfãs. Não altera os objetos recebidos. */
export function pruneExpired(
  drafts: DraftsByShipment | undefined | null,
  stamps: DraftStamps | undefined | null,
  now: number = Date.now(),
  ttlMs: number = DRAFT_TTL_MS,
): { drafts: DraftsByShipment; stamps: DraftStamps } {
  const keptDrafts: DraftsByShipment = {};
  const keptStamps: DraftStamps = {};
  for (const [key, draft] of Object.entries(drafts ?? {})) {
    const id = Number(key);
    const stamp = (stamps ?? {})[id];
    const at = stamp ? new Date(stamp).getTime() : NaN;
    if (!draft || !Number.isFinite(at)) continue;   // sem data não dá para saber a idade: solta
    if (now - at > ttlMs || at > now + 60_000) continue;   // vencido, ou data do futuro (relógio errado)
    keptDrafts[id] = draft;
    keptStamps[id] = stamp as string;
  }
  return { drafts: keptDrafts, stamps: keptStamps };
}

/** O rascunho serve para este envio? Só peças dele e nenhuma conta passando do que foi enviado. */
export function draftFitsShipment(
  draft: Record<number, DraftPiece> | undefined | null,
  items: Array<{ id: number; quantity_sent: number }>,
): boolean {
  if (!draft) return false;
  const sent = new Map(items.map((i) => [i.id, i.quantity_sent] as const));
  for (const [key, piece] of Object.entries(draft)) {
    const id = Number(key);
    if (!sent.has(id) || !piece) return false;
    const parts = [piece.quantity_kept, piece.quantity_returned, piece.quantity_damaged, piece.quantity_lost];
    if (parts.some((q) => !Number.isInteger(q) || q < 0)) return false;
    if (parts.reduce((a, b) => a + b, 0) > (sent.get(id) as number)) return false;
  }
  return true;
}

/** Quantas peças já têm alguma marcação (ficou, voltou, estragou ou se perdeu). */
export function markedPieces(draft: Record<number, DraftPiece> | undefined | null): number {
  return Object.values(draft ?? {}).reduce(
    (n, p) => n + (p && (p.quantity_kept + p.quantity_returned + p.quantity_damaged + p.quantity_lost) > 0 ? 1 : 0),
    0,
  );
}
