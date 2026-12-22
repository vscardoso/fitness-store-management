/**
 * Peças de um lote que não foram vendidas nem estão em estoque. A conta do cartão tem que fechar:
 * compradas = vendidas + em estoque + com a cliente + brinde + saíram sem venda.
 */
export function lotOtherPiecesText(withCustomer = 0, gifted = 0, withoutSale = 0): string | null {
  const parts: string[] = [];
  if (withCustomer > 0) parts.push(`${withCustomer} com a cliente`);
  if (gifted > 0) parts.push(`${gifted} de brinde`);
  if (withoutSale > 0) parts.push(`${withoutSale} ${withoutSale === 1 ? 'saiu' : 'saíram'} sem venda`);
  if (parts.length === 0) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}`;
  return `As outras peças: ${list}.`;
}
