/**
 * Conta da troca para as telas, sem React: testado em scripts/test-exchange-view.mts.
 *
 * Regra do servidor (return_service.py): o valor do que voltou abate PRIMEIRO as parcelas em aberto da venda original no
 * crediário (o teto é o que ainda falta receber dela); só o que sobra é crédito nas peças novas. Sem crediário em aberto
 * nada é abatido. `net_amount` da troca é o que a cliente paga agora pelas peças novas (ou o que a loja devolve, se
 * negativo) já descontado o crédito que sobrou.
 */

const cents = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Prévia da janela de troca: a mesma conta que o servidor faz, com o teto vindo da elegibilidade (`receivable_outstanding`). */
export function previewExchange(totalRefund: number, totalNew: number, receivableOutstanding?: number | null) {
  const refund = cents(totalRefund);
  const abate = cents(Math.min(refund, Math.max(0, Number(receivableOutstanding) || 0)));
  const credit = cents(refund - abate);
  return { abate, credit, netToPay: cents(cents(totalNew) - credit) };
}

interface ReturnLike {
  total_refund: number;
  receivable_abated?: number | null;
  net_amount?: number | null;
  exchange_sale_id?: number | null;
}

/**
 * Conta de uma troca já feita: peças novas, menos o crédito que sobrou do que voltou, igual ao resultado.
 * `closes` só é verdadeiro se a conta fecha no centavo; se não fechar, a tela mostra só o resultado, nunca uma conta que não bate.
 */
export function exchangeAccount(ret: ReturnLike, newTotal?: number | null) {
  const net = cents(Number(ret.net_amount ?? 0));
  const abated = cents(Number(ret.receivable_abated ?? 0));
  const credit = cents(Number(ret.total_refund) - abated);
  const total = newTotal == null ? null : cents(newTotal);
  const closes = total !== null && Math.abs(total - credit - net) <= 0.01;
  return { net, abated, credit, newTotal: total, closes };
}

/**
 * Venda criada por uma troca: quanto do total dela NÃO foi pago nem foi para o crediário porque era crédito do que voltou.
 * 0 se os pagamentos já cobrem o total (troca nova com abatimento) ou se não há pagamento para comparar.
 */
export function exchangeCreditOnSale(totalAmount: number, payments: Array<{ amount: number }>): number {
  if (!payments.length) return 0;
  const gap = cents(Number(totalAmount) - payments.reduce((s, p) => s + Number(p.amount || 0), 0));
  return gap > 0.005 ? gap : 0;
}

/**
 * Troca antiga (feita antes do abatimento): o valor que voltou virou crédito na venda da troca e NÃO abateu as parcelas desta
 * venda. Devolve esse valor para explicar na venda original enquanto ela ainda tem parcela em aberto; 0 nos outros casos.
 */
export function legacyExchangeCredit(returns: ReturnLike[], fiadoStatus?: string | null): number {
  if (fiadoStatus !== 'open' && fiadoStatus !== 'overdue') return 0;
  return cents(returns
    .filter((r) => !!r.exchange_sale_id && Number(r.receivable_abated ?? 0) <= 0.005)
    .reduce((s, r) => s + Number(r.total_refund || 0), 0));
}

/** Uma forma de pagamento da venda original e quanto foi pago nela (o servidor manda sem o crediário). */
export interface PaidPart { method: string; amount: number }

const NOT_MONEY = ['voucher', 'loyalty_points'];

/**
 * De que é feito o valor devolvido, já sem o que abateu as parcelas. Mesma conta do servidor (`refund_split.refund_parts`):
 * vale-compras e pontos voltam na proporção do que foi devolvido e nunca viram dinheiro; o resto se divide entre as formas de
 * dinheiro de verdade. A soma das partes é sempre o valor devolvido menos o abatimento.
 */
export function refundParts(paid: PaidPart[] | undefined, saleTotal: number | undefined, refund: number, abated = 0): PaidPart[] {
  const back = cents(Math.max(0, cents(refund) - cents(abated)));
  if (back <= 0) return [];
  const by = new Map<string, number>();
  (paid ?? []).forEach((p) => by.set(p.method, (by.get(p.method) ?? 0) + (Number(p.amount) || 0)));
  const total = Number(saleTotal) || 0;
  const ratio = total > 0 ? Math.min(1, cents(refund) / total) : 1;
  const out: PaidPart[] = [];
  let left = back;
  for (const method of NOT_MONEY) {
    const part = Math.min(left, cents((by.get(method) ?? 0) * ratio));
    if (part > 0) { out.push({ method, amount: part }); left = cents(left - part); }
  }
  if (left <= 0) return out;
  const money = [...by.entries()].filter(([m, a]) => !NOT_MONEY.includes(m) && a > 0);
  const base = money.reduce((s, [, a]) => s + a, 0);
  if (base <= 0) {
    // venda toda no crediário já recebida em parte: devolve em dinheiro. Um centavo de arredondamento não abre a gaveta
    if (out.length && left <= 0.01) out[out.length - 1].amount = cents(out[out.length - 1].amount + left);
    else out.push({ method: 'cash', amount: left });
    return out;
  }
  let rest = left;
  money.forEach(([method, a], i) => {
    const part = i === money.length - 1 ? cents(rest) : cents((left * a) / base);   // a última forma leva o centavo que sobra
    rest = cents(rest - part);
    if (part > 0) out.push({ method, amount: part });
  });
  return out;
}

const amountOf = (parts: PaidPart[], method: string) => parts.filter((p) => p.method === method).reduce((s, p) => s + p.amount, 0);

/** Só a parte do valor devolvido que é dinheiro de verdade (dinheiro, PIX, cartão...). */
export const moneyParts = (parts: PaidPart[]) => parts.filter((p) => !NOT_MONEY.includes(p.method) && p.amount > 0.005);

/**
 * Troca: vale e pontos pagam a peça nova primeiro (`refund_split.split_exchange`). `net` > 0 a cliente paga agora, < 0 a loja
 * devolve em dinheiro; `pointsBack` volta como pontos; `voucherLost` é o vale que não coube na peça nova (não vira dinheiro).
 */
export function splitExchange(parts: PaidPart[], totalNew: number) {
  const total = cents(totalNew);
  const voucher = amountOf(parts, 'voucher');
  const points = amountOf(parts, 'loyalty_points');
  const money = moneyParts(parts).reduce((s, p) => s + p.amount, 0);
  const voucherUsed = Math.min(voucher, total);
  const pointsUsed = cents(Math.min(points, total - voucherUsed));
  return {
    voucherUsed: cents(voucherUsed), pointsUsed,
    voucherLost: cents(voucher - voucherUsed), pointsBack: cents(points - pointsUsed),
    net: cents(total - voucherUsed - pointsUsed - money),
  };
}

const HOW: Record<string, string> = {
  cash: 'em dinheiro', pix: 'no PIX', debit_card: 'no cartão de débito', credit_card: 'no cartão de crédito',
  installments: 'no cartão parcelado', transfer: 'por transferência', bank_transfer: 'por transferência',
};
/** "em dinheiro", "no PIX"...: como o valor é entregue ou estornado. */
export const howPaid = (method: string) => HOW[method] ?? 'na mesma forma do pagamento';

const joinAnd = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0] ?? '');

/** Devolução sem troca, em frases: quanto a loja devolve em cada forma, o que abate o crediário, o que volta em pontos e o que era vale. */
export function refundSentences(parts: PaidPart[], abated: number, money: (n: number) => string): string[] {
  const out: string[] = [];
  const real = moneyParts(parts);
  if (real.length) out.push(`Você devolve ${joinAnd(real.map((p) => `${money(p.amount)} ${howPaid(p.method)}`))}.`);
  if (abated > 0.005) out.push(`${money(abated)} abatem as parcelas que a cliente ainda deve desta venda.`);
  const points = amountOf(parts, 'loyalty_points');
  if (points > 0.005) out.push(`${money(points)} voltam para a cliente em pontos.`);
  const voucher = amountOf(parts, 'voucher');
  if (voucher > 0.005) out.push(`${money(voucher)} eram de Vale-compras e não voltam em dinheiro.`);
  return out;
}

/** Troca: o que sobrou dos pontos e do vale, quando a peça nova custa menos. */
export function exchangeLeftSentences(split: { pointsBack: number; voucherLost: number }, money: (n: number) => string): string[] {
  const out: string[] = [];
  if (split.pointsBack > 0.005) out.push(`${money(split.pointsBack)} voltam para a cliente em pontos.`);
  if (split.voucherLost > 0.005) out.push(`${money(split.voucherLost)} do Vale-compras não couberam na peça nova e não voltam em dinheiro.`);
  return out;
}
