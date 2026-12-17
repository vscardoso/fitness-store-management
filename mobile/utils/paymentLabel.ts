/**
 * Nome da(s) forma(s) de pagamento de uma venda, para tabelas e listas. Mostra todas as formas usadas ("Dinheiro + PIX") e
 * conhece todas as do sistema, inclusive Crediário e Pontos (a tabela do notebook não conhecia Crediário e mostrava "-").
 * Sem imports do React Native (testes: node scripts/test-payment-label.mts).
 */
export const PAYMENT_LABEL: Record<string, string> = {
  cash: 'Dinheiro', pix: 'PIX', debit_card: 'Débito', credit_card: 'Crédito', transfer: 'Transferência', bank_transfer: 'Transferência',
  installments: 'Parcelado', on_account: 'Crediário', loyalty_points: 'Pontos', voucher: 'Vale-compras',
};

export function paymentText(sale: { payment_method?: unknown; payments?: Array<{ payment_method?: unknown; method?: unknown }> | null }): string {
  const fromPayments = Array.from(new Set((sale.payments ?? []).map((p) => String(p.payment_method ?? p.method ?? '').toLowerCase()).filter(Boolean)));
  const methods = fromPayments.length ? fromPayments : [String(sale.payment_method ?? '').toLowerCase()];
  return methods.map((m) => PAYMENT_LABEL[m]).filter(Boolean).join(' + ');
}

const LONG_LABEL: Record<string, string> = {
  cash: 'Dinheiro', pix: 'PIX', debit_card: 'Cartão de débito', credit_card: 'Cartão de crédito', transfer: 'Transferência',
  bank_transfer: 'Transferência', installments: 'Parcelado', on_account: 'Crediário', loyalty_points: 'Pontos de fidelidade',
  voucher: 'Vale-compras',
};

/**
 * Uma linha de pagamento para a tela e o comprovante: o nome da forma, o detalhe (parcelas do crédito) e o valor, cada um no
 * seu lugar. Antes tudo ia num texto só ("Cartão de Crédito · 6x de R$ 116,67 R$ 700,00") e passava da largura da tela.
 * `money` formata em reais (ex.: formatCurrency).
 */
export function paymentLine(
  p: { method?: unknown; payment_method?: unknown; amount: number | string; installments?: number | null; payment_reference?: string | null },
  money: (n: number) => string,
): { label: string; detail: string | null; amount: string } {
  const key = String(p.method ?? p.payment_method ?? '').toLowerCase();
  const amount = Number(p.amount) || 0;
  const inst = Number(p.installments) || 1;
  let detail: string | null = null;
  if (key === 'credit_card') detail = inst > 1 ? `${inst}x de ${money(amount / inst)}` : 'à vista';
  if (key === 'voucher') detail = String(p.payment_reference ?? '').trim() || null;   // o motivo do vale (ex.: sorteio de dezembro)
  return { label: LONG_LABEL[key] ?? (key || 'Não informado'), detail, amount: money(amount) };
}

export type FiadoStatus = 'paid' | 'open' | 'overdue' | null | undefined;

/**
 * "Concluída" não quer dizer paga: no crediário quem diz é a parcela. Troca a palavra "Crediário" do resumo por "Crediário pago",
 * "Crediário · falta R$ X" ou "Crediário vencido · falta R$ X". Sem estado (venda sem crediário, parcela cancelada) devolve o texto como veio.
 */
export function fiadoPaymentText(
  text: string, status: FiadoStatus, outstanding: number | null | undefined, money: (n: number) => string,
): { text: string; tone: 'paid' | 'open' | 'overdue' | null } {
  if (!text || !status || !/Crediário/.test(text)) return { text, tone: null };
  const falta = money(Number(outstanding) || 0);
  const label = status === 'paid' ? 'Crediário pago' : status === 'overdue' ? `Crediário vencido · falta ${falta}` : `Crediário · falta ${falta}`;
  return { text: text.replace('Crediário', label), tone: status };
}

export type PaymentKind = 'card' | 'cash' | 'pix' | 'fiado' | 'points' | 'transfer' | 'mixed';

const SUMMARY_LABEL: Record<string, string> = {
  cash: 'Dinheiro', pix: 'PIX', debit_card: 'Cartão de débito', credit_card: 'Cartão de crédito', transfer: 'Transferência',
  bank_transfer: 'Transferência', installments: 'Parcelado', on_account: 'Crediário', loyalty_points: 'Pontos', voucher: 'Vale-compras',
};
const SUMMARY_KIND: Record<string, PaymentKind> = {
  cash: 'cash', pix: 'pix', debit_card: 'card', credit_card: 'card', installments: 'card', on_account: 'fiado',
  loyalty_points: 'points', voucher: 'points', transfer: 'transfer', bank_transfer: 'transfer',
};

/**
 * Como a venda foi paga, em uma linha para o cartão da lista de vendas: "PIX", "Cartão de crédito · 3x",
 * "Dinheiro + PIX". Venda sem pagamento (cancelada, pendente) devolve texto vazio. `kind` escolhe o ícone.
 */
export function paymentSummary(sale: {
  payment_method?: unknown;
  payments?: Array<{ payment_method?: unknown; method?: unknown; installments?: number | null }> | null;
}): { text: string; kind: PaymentKind | null } {
  const list = (sale.payments ?? []).map((p) => ({
    key: String(p.payment_method ?? p.method ?? '').toLowerCase(),
    installments: Number(p.installments) || 1,
  })).filter((p) => p.key);
  const items = list.length ? list : (sale.payment_method ? [{ key: String(sale.payment_method).toLowerCase(), installments: 1 }] : []);
  const seen = new Set<string>();
  const parts: string[] = [];
  const kinds = new Set<PaymentKind>();
  for (const it of items) {
    const base = SUMMARY_LABEL[it.key];
    if (!base || seen.has(it.key)) continue;
    seen.add(it.key);
    parts.push(it.key === 'credit_card' && it.installments > 1 ? `${base} · ${it.installments}x` : base);
    kinds.add(SUMMARY_KIND[it.key] ?? 'mixed');
  }
  if (parts.length === 0) return { text: '', kind: null };
  return { text: parts.join(' + '), kind: parts.length > 1 ? 'mixed' : [...kinds][0] };
}
