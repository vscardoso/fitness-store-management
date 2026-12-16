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
