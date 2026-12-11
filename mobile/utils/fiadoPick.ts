/**
 * Crediário: receber escolhendo EM QUAIS parcelas o dinheiro entra (a cliente pagou parcelas de compras diferentes).
 * Tudo puro, sem tela. O valor de cada parcela escolhida é o que falta nela (`outstanding`, do servidor); o total é a soma.
 * A conta é feita em centavos para não acumular erro de ponto flutuante.
 */

export interface PickParcel {
  id: number;
  status: 'open' | 'partial' | 'paid' | 'canceled';
  outstanding: number;
  due_date: string;
  installment_number: number;
  installments_total: number;
  origin: 'sale' | 'opening';
  sale_number?: string | null;
  description?: string | null;
}

const cents = (v: number) => Math.round((Number(v) || 0) * 100);

/** "VENDA-20261111091500-32F" vira "#32F" (o mesmo código curto da lista de vendas; sem importar para o teste rodar no node). */
const shortSale = (n?: string | null) => {
  const s = String(n ?? '').trim();
  return s ? `#${s.split('-').pop()}` : '';
};

/** Só parcela com algo a receber, da que vence antes para a que vence depois (empate: a mais antiga). */
export function openParcels<T extends PickParcel>(items: readonly T[] | undefined): T[] {
  return (items ?? [])
    .filter((r) => (r.status === 'open' || r.status === 'partial') && cents(r.outstanding) > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id);
}

/** Quantas compras diferentes têm parcela em aberto (crediário antigo conta como uma só). Só vale a pena escolher se > 1 parcela. */
export function purchaseCount(items: readonly PickParcel[]): number {
  return new Set(items.map((r) => (r.origin === 'sale' ? `s${r.sale_number ?? r.id}` : 'opening'))).size;
}

/** "#32F · Parcela 4 de 8", "Crediário antigo · Parcela 1 de 2" ou "Parcela única". */
export function parcelName(r: PickParcel): string {
  const part = r.installments_total > 1 ? `Parcela ${r.installment_number} de ${r.installments_total}` : 'Parcela única';
  const origin = r.origin === 'opening' ? (r.description || 'Crediário antigo') : (shortSale(r.sale_number) || 'Venda');
  return `${origin} · ${part}`;
}

/** Soma do que falta nas parcelas escolhidas (ids que não existem na lista são ignorados). */
export function pickTotal(items: readonly PickParcel[], selected: ReadonlySet<number>): number {
  return items.reduce((sum, r) => (selected.has(r.id) ? sum + cents(r.outstanding) : sum), 0) / 100;
}

/** Corpo do recebimento: uma entrada por parcela escolhida, com o que falta nela. */
export function pickAllocations(items: readonly PickParcel[], selected: ReadonlySet<number>): { receivable_id: number; amount: number }[] {
  return items.filter((r) => selected.has(r.id)).map((r) => ({ receivable_id: r.id, amount: cents(r.outstanding) / 100 }));
}

/** Tira da escolha o que já não está em aberto (alguém recebeu a parcela enquanto a tela estava aberta). */
export function keepStillOpen(items: readonly PickParcel[], selected: ReadonlySet<number>): Set<number> {
  const open = new Set(items.map((r) => r.id));
  return new Set([...selected].filter((id) => open.has(id)));
}
