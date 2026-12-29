/** CPF e data de nascimento digitados na ficha da cliente (puro, testável com node). */

/** CPF com os dois dígitos verificadores certos; repetidos (111.111.111-11) passam na conta, mas não existem. */
export function isValidCpf(value: string): boolean {
  const d = value.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digit = (n: number) => {
    let sum = 0;
    for (let i = 0; i < n; i += 1) sum += Number(d[i]) * (n + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

/** DD/MM/AAAA que existe, de 1900 até hoje (ninguém nasce amanhã). */
export function isValidBirthDate(value: string, today: Date = new Date()): boolean {
  const m = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return false;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  return y >= 1900 && date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && date.getTime() <= today.getTime();
}
