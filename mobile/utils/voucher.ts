/**
 * Regras do Vale-compras no checkout, sem tela e sem imports (o node dos testes não resolve `./format`).
 * O servidor confere tudo de novo (só administrador, motivo, valor até o total); isto só evita mandar o que ele recusaria.
 * O valor digitado passa pela máscara de reais do app (`maskCurrencyBR`: cada dígito vira centavo) antes de chegar aqui.
 */
export const VOUCHER_NOTE_MIN = 3;

/** Por que o vale ainda não pode ser aplicado, em frase pronta; null = pode. `payable` é o que falta pagar antes do vale. */
export function voucherProblem(amount: number, note: string, payable: number): string | null {
  const cap = Math.max(0, Math.round(payable * 100) / 100);
  if (!(amount > 0)) return 'Digite o valor do vale.';
  if (Math.round(amount * 100) > Math.round(cap * 100)) {
    return `O vale não pode passar do que falta pagar (R$ ${cap.toFixed(2).replace('.', ',')}).`;
  }
  if (String(note ?? '').trim().length < VOUCHER_NOTE_MIN) return 'Escreva o motivo do vale (ex.: sorteio de dezembro).';
  return null;
}
