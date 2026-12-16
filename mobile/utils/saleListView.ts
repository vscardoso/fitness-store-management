/**
 * Textos do cartão da lista de vendas (celular), sem React: testado em scripts/test-sale-list-view.mts.
 * Regra (revisão de 08/12/2026): o título é a cliente, não o número longo da venda; "Concluída" não aparece (é o normal),
 * só o que pede atenção (cancelada, devolvida, crediário em aberto ou vencido).
 */

/** "VENDA-20261208154941772-F89" vira "#F89" (o mesmo código curto do detalhe e da tabela do notebook) */
export function shortSaleNumber(saleNumber?: string | null): string {
  const s = String(saleNumber ?? '').trim();
  if (!s) return '';
  return `#${s.split('-').pop()}`;
}

/** Venda criada por uma troca (a observação é "Troca da venda VENDA-...-302"): "Troca da #302"; outra venda: vazio */
export function exchangeOriginText(notes?: string | null): string {
  const m = /^Troca da venda (.+)$/.exec(String(notes ?? '').trim());
  return m ? `Troca da ${shortSaleNumber(m[1].trim())}` : '';
}

/** "1 peça", "3 peças" (0 ou sem itens: vazio) */
export function piecesText(sale: { items?: Array<{ quantity?: number | null }> | null }): string {
  const n = (sale.items ?? []).reduce((a, it) => a + (Number(it.quantity) || 0), 0);
  if (!n) return '';
  return `${n} ${n === 1 ? 'peça' : 'peças'}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Linha embaixo do total do período: "38 vendas · ticket médio R$ 238,24" (+ devoluções quando houver) */
export function summaryLine(
  s: { sales_count: number; average_ticket: number; returns_count: number; refunds: number },
  money: (n: number) => string,
): string {
  const parts = [plural(s.sales_count, 'venda', 'vendas')];
  if (s.sales_count > 0) parts.push(`ticket médio ${money(s.average_ticket)}`);
  if (s.returns_count > 0) parts.push(`${plural(s.returns_count, 'devolução', 'devoluções')} (${money(s.refunds)})`);
  return parts.join(' · ');
}
