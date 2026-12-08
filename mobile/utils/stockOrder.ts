/**
 * Ordem da lista de Produtos (Victor, 08/12/2026): produto zerado vai SEMPRE para o fim da lista.
 * Primeiro o que tem estoque, depois o esgotado (vendeu e zerou), depois o só catálogo (zerado que nunca vendeu).
 * Dentro de cada grupo vale a ordem que veio (A a Z). O servidor faz o mesmo com `sort=stock`.
 */
export type StockKind = 'in_stock' | 'sold_out' | 'catalog';

interface StockLike { total_stock?: number | null; has_sales?: boolean | null }

/** Em estoque; esgotado (vendeu e zerou); só catálogo (zerado e nunca vendeu). */
export function stockKind(p: StockLike): StockKind {
  if ((p.total_stock ?? 0) > 0) return 'in_stock';
  return p.has_sales ? 'sold_out' : 'catalog';
}

const RANK: Record<StockKind, number> = { in_stock: 0, sold_out: 1, catalog: 2 };

/** Cópia da lista com os zerados no fim; não muda a lista original nem a ordem dentro de cada grupo. */
export function sortZeroStockLast<T extends StockLike>(list: readonly T[]): T[] {
  return list
    .map((p, i) => ({ p, i, r: RANK[stockKind(p)] }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}
