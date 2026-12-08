/**
 * Saldo do pagamento em centavos exatos.
 *
 * Em ponto flutuante `239.60 - 200` dá `39.599999999999994`, e o checkout recusava os 39,60 certos ("Valor excede total").
 * Toda soma e toda comparação de "já pagou o bastante" passa por aqui.
 */

const toCents = (value: number): number => Math.round((Number(value) + Number.EPSILON) * 100);

/** Soma dos pagamentos em reais, feita em centavos inteiros. */
export function sumPaid(amounts: number[]): number {
  return amounts.reduce((sum, a) => sum + toCents(a || 0), 0) / 100;
}

/** Quanto falta pagar (positivo), zero se fechou, ou o troco (negativo). Sempre com 2 casas exatas. */
export function balanceToPay(total: number, paid: number): number {
  return (toCents(total) - toCents(paid)) / 100;
}

/** O valor digitado passa do que falta? Compara em centavos. */
export function exceedsBalance(amount: number, balance: number): boolean {
  return toCents(amount) > toCents(balance);
}

/** Os pagamentos já cobrem o total? */
export function coversTotal(total: number, paid: number): boolean {
  return toCents(paid) >= toCents(total);
}
