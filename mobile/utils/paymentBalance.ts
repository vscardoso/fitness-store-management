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

/**
 * Dinheiro na mão: a parte da venda paga em dinheiro x o que a cliente entregou. `received` null = campo em branco
 * (o lojista não quis contar troco). `short` é o que falta para cobrir a parte em dinheiro; `change` é o troco.
 */
export function cashDelivery(cashPart: number, received: number | null): { short: number; change: number } {
  if (received === null || !Number.isFinite(received) || toCents(cashPart) <= 0) return { short: 0, change: 0 };
  const diff = toCents(cashPart) - toCents(received);
  return diff > 0 ? { short: diff / 100, change: 0 } : { short: 0, change: Math.abs(diff) / 100 };
}

/** Os pagamentos já cobrem o total? */
export function coversTotal(total: number, paid: number): boolean {
  return toCents(paid) >= toCents(total);
}
