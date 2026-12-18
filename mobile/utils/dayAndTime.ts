/**
 * "hoje às 16:22", "ontem às 16:22" ou "em 28/11 às 14:31" (fuso do aparelho), sem React: testado em scripts/test-day-and-time.mts.
 *
 * A faixa da Conferência de estoque mostrava só "16:22". Uma conferência contada em 28/11 parecia ter sido mexida hoje
 * (caso real de 18/12/2026), então a hora sempre vem com o dia. O servidor manda data sem fuso como UTC (igual a `parseApiDate`).
 */
const two = (n: number) => String(n).padStart(2, '0');

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function dayAndTime(value: string | null | undefined, now: Date = new Date()): string {
  if (!value) return '';
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(value);
  const d = new Date(hasZone ? value : `${value}Z`);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (sameDay(d, now)) return `hoje às ${hm}`;
  const ontem = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, ontem)) return `ontem às ${hm}`;
  const ano = d.getFullYear() !== now.getFullYear() ? `/${d.getFullYear()}` : '';
  return `em ${two(d.getDate())}/${two(d.getMonth() + 1)}${ano} às ${hm}`;
}
