/**
 * Frases do efeito de um gasto de lote no custo das peças. Todo número vem do servidor (GET /expenses/lot-effect): aqui só se
 * monta o texto. Sem importar outros arquivos (os testes rodam direto no node: node scripts/test-lot-effect.mts).
 *
 * `add`: antes de lançar (ou olhando uma despesa que já existe). `remove`: antes de apagar.
 * A conta fecha: o que sobe nas peças em estoque + o que cai nas peças que já saíram = o valor do gasto.
 */
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface LotEffectData {
  entry_code: string;
  amount: number;
  units_total: number;
  units_in_stock: number;
  units_out: number;
  in_stock_amount: number;
  out_amount: number;
  pct_of_goods: number | null;
}
export type LotEffectMode = 'add' | 'remove';
type Money = (n: number) => string;

const pct = (n: number | null): string => (n == null ? '' : ` (${n.toFixed(2).replace('.', ',')}% do custo de cada peça)`);

/** Onde estão as peças do lote: "37 em estoque e 11 já saíram". */
function whereAre(e: LotEffectData): string {
  if (e.units_out === 0) return e.units_total === 1 ? 'ela está em estoque' : 'todas em estoque';
  if (e.units_in_stock === 0) return e.units_total === 1 ? 'ela já saiu' : 'todas já saíram';
  return `${e.units_in_stock} em estoque e ${e.units_out} já saíram`;
}

/** As frases do efeito no custo das peças, na ordem de leitura. */
export function lotEffectLines(e: LotEffectData, mode: LotEffectMode, money: Money): string[] {
  if (e.units_total === 0) return [`O lote ${e.entry_code} não tem peças: este gasto não muda o custo de nenhuma.`];
  const lines = [`${e.entry_code} tem ${plural(e.units_total, 'peça', 'peças')}: ${whereAre(e)}.`];
  if (e.units_in_stock > 0) {
    const n = plural(e.units_in_stock, 'peça', 'peças');
    lines.push(mode === 'add'
      ? `O custo de ${n} em estoque sobe ${money(e.in_stock_amount)} no total${pct(e.pct_of_goods)}.`
      : `O custo de ${n} em estoque cai ${money(e.in_stock_amount)} no total.`);
  }
  if (e.units_out > 0) {
    const n = plural(e.units_out, 'peça que já saiu', 'peças que já saíram');
    lines.push(mode === 'add'
      ? `${money(e.out_amount)} ficam em ${n} e não entram no lucro: peça vendida guarda o custo da venda.`
      : `${money(e.out_amount)} eram de ${n}: o lucro dessas vendas não muda.`);
  }
  return lines;
}

/**
 * O que acontece com o saldo da conta. `financeStarted` falso: o Financeiro não está ligado, não existe "conta" (null).
 * Lançando sem conta, avisa que o saldo não muda (foi o que aconteceu com o frete esquecido); apagando sem conta, não diz nada.
 */
export function accountEffectLine(
  mode: LotEffectMode, accountName: string | null | undefined, amount: number, money: Money, financeStarted: boolean,
  needsApproval = false,
): string | null {
  if (!financeStarted) return null;
  if (mode === 'add') return accountName ? `O saldo de ${accountName} cai ${money(amount)}.` : 'Sem conta escolhida: o saldo das contas não muda.';
  if (!accountName) return null;
  // despesa paga por banco: apagar vira pedido para os administradores, o saldo só volta depois
  return needsApproval
    ? `Como saiu de banco, o saldo de ${accountName} só volta a subir ${money(amount)} depois que os administradores aprovarem o pedido.`
    : `O saldo de ${accountName} volta a subir ${money(amount)}.`;
}

/** Tudo numa frase só (texto de janela de confirmação). */
export function lotEffectMessage(
  e: LotEffectData, mode: LotEffectMode, money: Money, accountLine: string | null,
): string {
  return [...lotEffectLines(e, mode, money), accountLine].filter(Boolean).join(' ');
}
