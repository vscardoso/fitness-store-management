/**
 * Registrar prejuízo avulso: o que falta para confirmar e o que o lançamento vai fazer, em palavras.
 * Regra (Victor, 29/12/2026): peça que está na loja não é prejuízo; a que virou prejuízo sai do estoque junto com o gasto.
 * Sem imports do React Native (teste: node scripts/test-stock-loss-form.mts).
 */
export interface LossForm {
  hasProduct: boolean;
  /** A peça tem mais de uma cor ou tamanho e nenhum foi escolhido. */
  needsVariant: boolean;
  quantity: number;
  unitCost: number;
  validDate: boolean;
  /** Tirar do estoque agora (desligado: a peça já tinha saído). */
  takeFromStock: boolean;
  /** Peças desta cor e tamanho no estoque; null enquanto não se sabe. */
  inStock: number | null;
}

const pieces = (n: number) => (n === 1 ? '1 peça' : `${n} peças`);

/** Passou do que existe no estoque: só trava quando o lançamento vai tirar do estoque. */
export const overStock = (f: LossForm): boolean => f.takeFromStock && f.inStock !== null && f.quantity > f.inStock;

export function lossMissing(f: LossForm): string[] {
  return [
    !f.hasProduct ? 'a peça' : null,
    f.hasProduct && f.needsVariant ? 'a cor e o tamanho' : null,
    f.quantity <= 0 ? 'quantas peças se perderam' : null,
    f.unitCost <= 0 ? 'o custo de cada peça' : null,
    !f.validDate ? 'o dia' : null,
  ].filter((x): x is string => !!x);
}

export const lossReady = (f: LossForm): boolean => lossMissing(f).length === 0 && !overStock(f);

/** Aviso embaixo da quantidade; null quando cabe no estoque. */
export function overStockText(f: LossForm): string | null {
  if (!overStock(f)) return null;
  const have = f.inStock ?? 0;
  return have === 0
    ? 'Esta peça está zerada no estoque. Se ela já tinha saído, desligue “Tirar do estoque”.'
    : `O app tem só ${pieces(have)} desta no estoque. Confira a quantidade ou, se as outras já tinham saído, desligue “Tirar do estoque”.`;
}

/** O que confirmar vai fazer. */
export function lossEffect(f: LossForm, amount: string): string {
  const cost = `${amount} entram como gasto da loja`;
  return f.takeFromStock
    ? `${cost} e ${pieces(f.quantity)} ${f.quantity === 1 ? 'sai' : 'saem'} do estoque.`
    : `${cost}. O estoque não muda.`;
}

/** O que desfazer o prejuízo vai fazer (`out` = peças que ele mantém fora do estoque, dito pelo servidor). */
export function undoLossEffect(out: number, amount: string): string {
  return out > 0
    ? `${pieces(out)} ${out === 1 ? 'volta' : 'voltam'} ao estoque e o gasto de ${amount} some do mês.`
    : `O gasto de ${amount} some do mês. O estoque não muda, porque este lançamento não tirou peça nenhuma.`;
}
