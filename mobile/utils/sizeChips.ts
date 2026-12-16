/**
 * Ordem dos chips de tamanho no Receber compra: o que a pessoa escolheu vem primeiro, depois os que faltam.
 * Só muda a EXIBIÇÃO da fila: o que é gravado e a ordem dos cartões de quantidade não mudam.
 * Sem imports, para o node rodar o teste direto (scripts/test-size-chips.mts).
 */

/**
 * Separa as opções em `chosen` (as escolhidas, em ordem natural) e `rest` (as que faltam, na ordem original da lista).
 * `order` ordena as escolhidas (no app é o `sortSizes`, a mesma ordem dos cartões de quantidade); sem ele, vale a ordem da lista.
 * Escolhido que não está nas opções é ignorado (a fila só mostra o que existe nas opções).
 */
export function chipsSelectedFirst(
  options: string[],
  selected: string[],
  order: (sizes: string[]) => string[] = (sizes) => sizes,
): { chosen: string[]; rest: string[] } {
  const picked = new Set(selected);
  const unique = [...new Set(options)];
  const chosen = order(unique.filter((v) => picked.has(v)));
  const rest = unique.filter((v) => !picked.has(v));
  return { chosen, rest };
}

/** "Mesma quantidade em todos os tamanhos" só faz sentido com 2 ou mais tamanhos: com um só, o cartão dele já é o contador. */
export function showSameQtyRow(sizes: string[]): boolean {
  return sizes.filter((s) => s !== '—').length > 1;
}
