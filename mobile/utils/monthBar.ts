/** Para onde foi o faturamento do mês, fatia por fatia (puro, testável com node). A soma das fatias é sempre o faturamento. */
export interface MonthResult {
  revenue: number; cost: number; expenses: number; net_profit: number; gifts?: number | null; vouchers?: number | null;
}

export type MonthPart = 'cost' | 'expenses' | 'gifts' | 'vouchers' | 'result';

export function monthParts(cur: MonthResult): { key: MonthPart; label: string; amount: number }[] {
  const gifts = cur.gifts ?? 0;
  const vouchers = cur.vouchers ?? 0;
  return [
    { key: 'cost', label: 'Custo das peças vendidas', amount: cur.cost },
    { key: 'expenses', label: 'Despesas do mês', amount: cur.expenses },
    ...(gifts > 0 ? [{ key: 'gifts' as const, label: 'Brindes dados', amount: gifts }] : []),
    ...(vouchers > 0 ? [{ key: 'vouchers' as const, label: 'Vale-compras usados', amount: vouchers }] : []),
    // no prejuízo a linha diz que é prejuízo e leva o valor: "Lucro do mês R$ 0,00" escondia o rombo
    { key: 'result', label: cur.net_profit < 0 ? 'Prejuízo do mês' : 'Lucro do mês', amount: cur.net_profit },
  ];
}

/** Porcentagem inteira de `amount` sobre `total`; nada quando não há base ou quando o valor é negativo (prejuízo não é "parte" do total). */
export function shareText(amount: number, total: number, ofWhat: string): string {
  if (!(total > 0) || amount < 0) return '';
  const pct = Math.round((amount / total) * 100);
  // valor que existe não pode virar "0%" ao lado dele
  return `${pct === 0 && amount > 0 ? 'menos de 1' : pct.toLocaleString('pt-BR')}% ${ofWhat}`;
}
