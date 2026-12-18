/**
 * Segunda linha de um vendedor nos relatórios ("Vendas por vendedor"), sem React: testado em scripts/test-seller-line.mts.
 *
 * A venda de troca soma na receita de quem fez a troca (as peças novas que o cliente levou), mas não conta como venda.
 * Sem este aviso a linha dizia "0 vendas · ticket médio R$ 0,00" ao lado de R$ 64,95 (caso real de 18/12/2026).
 * Ticket médio é receita por venda: sem venda no período ele não existe, então não aparece.
 */
const n = (q: number, one: string, many: string) => `${q} ${q === 1 ? one : many}`;

export function sellerLine(
  v: { sales: number; exchanges?: number | null; average_ticket: number },
  money: (value: number) => string,
): string {
  const parts = [n(v.sales, 'venda', 'vendas')];
  const trocas = v.exchanges ?? 0;
  if (trocas > 0) parts.push(n(trocas, 'troca', 'trocas'));
  if (v.sales > 0) parts.push(`ticket médio ${money(v.average_ticket)}`);
  return parts.join(' · ');
}
