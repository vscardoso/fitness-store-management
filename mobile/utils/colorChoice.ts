/**
 * Escolha de cor: lógica pura (sem React) usada pelo ColorPicker.
 * A cor vem da lista do produto ou da paleta do sistema (`DEFAULT_COLORS`, em types/productVariant.ts); o que não está em
 * nenhuma das duas é "cor nova", escolhida de propósito. A grafia da lista sempre vence ("preto" vira "Preto"), para a
 * mesma cor não virar duas variações. A paleta entra por parâmetro para este arquivo não depender de outro (roda em Node).
 */

/** Sem acento, minúsculo e sem espaço duplicado (para achar "verde limao" em "Verde Limão"). */
export const normColor = (s: string | null | undefined): string =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Inicial de cada palavra em maiúscula ("verde limão" vira "Verde Limão"). */
export const titleCaseColor = (s: string): string =>
  s.trim().replace(/\s+/g, ' ').split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w)).join(' ');

/** A cor já existe (no produto ou na paleta do sistema)? */
export function colorExists(typed: string, palette: readonly string[], productColors: readonly string[] = []): boolean {
  const key = normColor(typed);
  return !!key && (productColors.some((c) => normColor(c) === key) || palette.some((c) => normColor(c) === key));
}

/**
 * Nome final da cor: a do produto ou da paleta (mesma grafia sem acento e maiúscula), senão cor nova com iniciais maiúsculas.
 * `isNew` diz que a cor ainda não existe em nenhuma lista.
 */
export function resolveColor(typed: string, palette: readonly string[], productColors: readonly string[] = []): { name: string; isNew: boolean } {
  const key = normColor(typed);
  const hit = productColors.find((c) => normColor(c) === key) ?? palette.find((c) => normColor(c) === key);
  return hit ? { name: hit, isNew: false } : { name: titleCaseColor(typed), isNew: true };
}
