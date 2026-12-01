/**
 * Porcentagem mostrada enquanto a IA lê a foto. Puro (testado em scripts/test-scan-progress.mts).
 * Não existe progresso real da IA: o envio da foto é medido de verdade (0 a 100% do que subiu) e a análise sobe devagar
 * até 92%, sem nunca chegar nos 100% antes da resposta (para a barra não prometer o que ainda não aconteceu).
 */
export type ScanPhase = 'prepare' | 'upload' | 'analyze' | 'done';

export function scanPercent(phase: ScanPhase, uploadFraction = 0, secondsAnalyzing = 0): number {
  const f = Math.max(0, Math.min(1, Number.isFinite(uploadFraction) ? uploadFraction : 0));
  const t = Math.max(0, Number.isFinite(secondsAnalyzing) ? secondsAnalyzing : 0);
  if (phase === 'prepare') return 0.03;
  if (phase === 'upload') return 0.05 + 0.3 * f;
  if (phase === 'analyze') return 0.35 + 0.57 * (1 - Math.exp(-t / 12));
  return 1;
}

export const SCAN_PHASE_TEXT: Record<ScanPhase, string> = {
  prepare: 'Preparando a foto',
  upload: 'Enviando a foto',
  analyze: 'A IA está lendo a peça',
  done: 'Pronto',
};
