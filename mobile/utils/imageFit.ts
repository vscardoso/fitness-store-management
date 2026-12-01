/** Conta pura do tamanho da foto enviada para a IA (testada em scripts/test-scan-progress.mts). */
export const SCAN_MAX_SIDE = 1280;

/** Tamanho final mantendo a proporção; nunca aumenta a foto. */
export function fitSize(width: number, height: number, maxSide: number = SCAN_MAX_SIDE): { width: number; height: number; scaled: boolean } {
  const biggest = Math.max(width, height);
  if (!(biggest > maxSide)) return { width, height, scaled: false };
  const k = maxSide / biggest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: true };
}
