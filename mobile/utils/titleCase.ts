/**
 * Para campo de nome enquanto a pessoa digita: primeira letra de CADA palavra em maiúscula (também depois de - e /),
 * o resto em minúscula. Mantém o espaço do fim para dar para continuar escrevendo.
 */
export const titleCaseInput = (text: string): string => titleCase(text.replace(/\s{2,}/g, ' '), /([\s\-/])/);

export const capitalizeWords = (text: string): string => titleCase(text, /( )/);

/** Palavras curtas que, em maiúsculas, são de quem digita com Caps Lock e não sigla. */
const CONNECTIVES = new Set(['DE', 'DA', 'DO', 'DAS', 'DOS', 'E', 'EM', 'NA', 'NO', 'COM', 'SEM', 'POR']);

/**
 * Primeira letra maiúscula em cada palavra. Sigla de até 3 letras digitada em maiúsculas fica como está ("QA", "PP", "GG", "UV"):
 * antes "Regata PP" virava "Regata Pp" ao editar. Texto todo em maiúsculas com palavra comprida é Caps Lock: normaliza tudo.
 */
function titleCase(text: string, separator: RegExp): string {
  const parts = text.split(separator);
  const capsLock = text === text.toUpperCase() && parts.some((w) => /\p{L}{4}/u.test(w));
  return parts
    .map((word) => {
      const acronym = !capsLock && word.length > 1 && word.length <= 3 && /\p{Lu}/u.test(word) && word === word.toUpperCase() && !CONNECTIVES.has(word);
      return acronym ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join('');
}
