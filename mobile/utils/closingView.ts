/**
 * Lógica pura da tela de Fechamento do mês (testável com node, sem React): em que fase o mês está, a conta da contagem
 * de cada conta e qual é o mês anterior ao que está na tela. Sem importar nada de propósito (os testes rodam com node).
 */

/** running = mês em andamento (não dá para fechar); to_close = terminou e falta fechar; closed = já fechado. */
export type ClosingPhase = 'running' | 'to_close' | 'closed';

export function closingPhase(closed: unknown, monthFinished: boolean): ClosingPhase {
  if (closed) return 'closed';
  return monthFinished ? 'to_close' : 'running';
}

/** Primeiro dia depois do último dia do mês: "2026-12-31" -> "01/01/2027" (é quando o botão de fechar aparece). */
export function dayAfter(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  const dd = String(t.getUTCDate()).padStart(2, '0');
  const mm = String(t.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${t.getUTCFullYear()}`;
}

const cents = (n: number) => Math.round(n * 100) / 100;

export interface CountAccount { id: number; expected: number }
export interface CountResult {
  per: { id: number; value: number | null; diff: number }[];
  /** Soma das diferenças das contas já conferidas (sobrou > 0, faltou < 0). */
  total: number;
  /** Quantas contas já foram conferidas (digitadas ou com "Confere"). */
  filled: number;
  /** Todas as contas conferidas: só então dá para dizer se bateu e fechar. */
  ok: boolean;
  /** Soma do que foi contado nas contas já conferidas. */
  countedTotal: number;
}

/** A conta da contagem: para cada conta, o que foi digitado menos o que deveria ter. `parse` é o parseSignedMoney do app. */
export function countDiffs(accounts: CountAccount[], counted: Record<number, string>, parse: (raw: string) => number | null): CountResult {
  let total = 0;
  let filled = 0;
  let countedTotal = 0;
  const per = accounts.map((a) => {
    const v = parse(counted[a.id] ?? '');
    if (v !== null) { filled += 1; countedTotal += v; }
    const diff = v === null ? 0 : cents(v - a.expected);
    total += diff;
    return { id: a.id, value: v, diff };
  });
  return { per, total: cents(total), filled, ok: filled === accounts.length, countedTotal: cents(countedTotal) };
}

/** empty = ainda não conferida; ok = conferida e igual; diff = conferida com diferença. */
export function rowState(value: number | null, diff: number): 'empty' | 'ok' | 'diff' {
  if (value === null) return 'empty';
  return cents(diff) === 0 ? 'ok' : 'diff';
}

export interface MonthRef { year: number; month: number; label: string; closed: boolean; difference: number | null }

/** Mês anterior ao que está na tela. A lista da API vem do mais novo para o mais antigo. */
export function previousMonth(list: MonthRef[], year: number, month: number): MonthRef | null {
  const i = list.findIndex((m) => m.year === year && m.month === month);
  return i >= 0 && i < list.length - 1 ? list[i + 1] : null;
}

/** "Bateu certinho" -> "bateu certinho"; "Sobrou R$ 10,00" -> "sobrou R$ 10,00" (só a primeira letra). */
export function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
