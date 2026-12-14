/**
 * Crediário: receber escolhendo EM QUAIS parcelas o dinheiro entra, por compra (contrato) ou por parcela, com o valor de cada
 * uma (a cliente pode pagar só uma parte, negociar, pagar de compras diferentes). Tudo puro, sem tela.
 * O valor de cada parcela marcada é o que falta nela (`outstanding`, do servidor) ou o que a pessoa digitou; o total é a soma.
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
  sale_id?: number | null;
  sale_number?: string | null;
  description?: string | null;
}

/** Valor digitado por parcela, em reais: sem entrada = o que falta; null = texto vazio ou inválido. */
export type PickTyped = Readonly<Record<number, number | null | undefined>>;

/** Uma compra (ou um lançamento de crediário antigo) com as parcelas que ainda faltam receber. */
export interface Contract<T extends PickParcel = PickParcel> {
  key: string;
  /** "#32F" (compra), a observação ou "Crediário antigo" (lançamento sem compra). */
  title: string;
  parcels: T[];
  /** Quanto falta receber nas parcelas desta compra. */
  outstanding: number;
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

/** Quantas compras diferentes têm parcela em aberto (crediário antigo conta como uma só). */
export function purchaseCount(items: readonly PickParcel[]): number {
  return new Set(items.map((r) => (r.origin === 'sale' ? `s${r.sale_number ?? r.id}` : 'opening'))).size;
}

/** "Parcela 4 de 8" ou "Parcela única". */
export function partName(r: PickParcel): string {
  return r.installments_total > 1 ? `Parcela ${r.installment_number} de ${r.installments_total}` : 'Parcela única';
}

/** Nome da compra: "#32F", a observação do lançamento antigo ou "Crediário antigo". */
export function contractTitle(r: PickParcel): string {
  return r.origin === 'opening' ? (r.description || 'Crediário antigo') : (shortSale(r.sale_number) || 'Venda');
}

/** "#32F · Parcela 4 de 8", "Crediário antigo · Parcela 1 de 2" ou "#32F · Parcela única". */
export function parcelName(r: PickParcel): string {
  return `${contractTitle(r)} · ${partName(r)}`;
}

/**
 * Agrupa as parcelas em aberto por compra. A ordem segue a parcela que vence primeiro (a compra mais atrasada vem em cima) e,
 * dentro da compra, o vencimento. Lançamentos antigos com a mesma observação e o mesmo número de parcelas contam como um só.
 */
export function groupByContract<T extends PickParcel>(items: readonly T[]): Contract<T>[] {
  const map = new Map<string, Contract<T>>();
  for (const r of items) {
    const key = r.origin === 'sale' ? `s:${r.sale_id ?? r.sale_number ?? r.id}` : `o:${r.description ?? ''}:${r.installments_total}`;
    const g = map.get(key) ?? { key, title: contractTitle(r), parcels: [], outstanding: 0 };
    g.parcels.push(r);
    g.outstanding = (cents(g.outstanding) + cents(r.outstanding)) / 100;
    map.set(key, g);
  }
  return Array.from(map.values());
}

/** Quanto entra na parcela: o que falta (sem valor digitado) ou o que foi digitado; texto inválido conta zero. */
export function pickValue(r: PickParcel, typed?: number | null): number {
  if (typed === undefined) return cents(r.outstanding) / 100;
  return typed === null ? 0 : cents(typed) / 100;
}

/** '' = certo; 'invalid' = vazio ou zero; 'over' = passa do que falta na parcela. */
export function pickProblem(r: PickParcel, typed?: number | null): '' | 'invalid' | 'over' {
  const v = cents(pickValue(r, typed));
  if (v <= 0) return 'invalid';
  return v > cents(r.outstanding) ? 'over' : '';
}

/** Alguma parcela marcada com valor impossível (vazio, zero ou acima do que falta). */
export function hasPickProblem(items: readonly PickParcel[], selected: ReadonlySet<number>, typed: PickTyped = {}): boolean {
  return items.some((r) => selected.has(r.id) && pickProblem(r, typed[r.id]) !== '');
}

/** Soma do que entra nas parcelas marcadas (ids que não existem na lista são ignorados). */
export function pickTotal(items: readonly PickParcel[], selected: ReadonlySet<number>, typed: PickTyped = {}): number {
  return items.reduce((sum, r) => (selected.has(r.id) ? sum + cents(pickValue(r, typed[r.id])) : sum), 0) / 100;
}

/** Corpo do recebimento: uma entrada por parcela marcada, com o valor dela. */
export function pickAllocations(items: readonly PickParcel[], selected: ReadonlySet<number>, typed: PickTyped = {}): { receivable_id: number; amount: number }[] {
  return items.filter((r) => selected.has(r.id)).map((r) => ({ receivable_id: r.id, amount: pickValue(r, typed[r.id]) }));
}

/** Tira da escolha o que já não está em aberto (alguém recebeu a parcela enquanto a tela estava aberta). */
export function keepStillOpen(items: readonly PickParcel[], selected: ReadonlySet<number>): Set<number> {
  const open = new Set(items.map((r) => r.id));
  return new Set([...selected].filter((id) => open.has(id)));
}

/** Marca todas as parcelas da compra; se já estavam todas marcadas, desmarca todas. */
export function toggleContract(selected: ReadonlySet<number>, ids: readonly number[]): Set<number> {
  const next = new Set(selected);
  if (ids.length > 0 && ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id));
  else ids.forEach((id) => next.add(id));
  return next;
}
