/**
 * Frase curta embaixo do saldo de cada conta em "Dinheiro agora" (Financeiro). Só aparece quando diz algo que o nome e o
 * ícone da conta NÃO dizem (Victor, 08/12/2026: "Nubank já sabe que é conta"): se está com o caixa aberto, quando a
 * maquininha cai no banco, onde o PIX entra. Palavras da lojista, sem jargão ("dinheiro em espécie", "conferindo").
 * Devolve '' quando não há nada a acrescentar. A data da maquininha vem em linha própria para não partir no meio.
 */
export interface HintAccount { kind: string; receives_pix?: boolean | null }
export interface NextCardPayout { weekday: string; expected_on: string }   // expected_on = "AAAA-MM-DD"

export function accountHint(a: HintAccount, opts: { cashOpen?: boolean; nextCard?: NextCardPayout | null } = {}): string {
  if (a.kind === 'cash') return opts.cashOpen ? 'caixa aberto' : '';
  if (a.kind === 'card') {
    const n = opts.nextCard;
    return n ? `cai no banco\n${n.weekday}, ${n.expected_on.slice(8, 10)}/${n.expected_on.slice(5, 7)}` : '';
  }
  return a.receives_pix ? 'onde entra o PIX' : '';
}

/** Para ler em voz alta (acessibilidade): a quebra de linha vira espaço. */
export const hintForSpeech = (hint: string) => hint.replace(/\n/g, ' ');
