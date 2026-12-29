/**
 * Serviço de devoluções
 * Verificar elegibilidade, processar devoluções e histórico
 */

import api from './api';

/**
 * Verificar elegibilidade para devolução
 */
export const checkReturnEligibility = async (saleId: number, correction = false): Promise<ReturnEligibility> => {
  try {
    const { data } = await api.get<ReturnEligibility>(`/returns/eligibility/${saleId}${correction ? '?correction=true' : ''}`);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Processar devolução
 */
export const processReturn = async (saleId: number, returnData: ReturnRequest): Promise<SaleReturn> => {
  try {
    const { data } = await api.post<SaleReturn>(`/returns/${saleId}`, returnData);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Buscar histórico de devoluções de uma venda
 */
export const getReturnHistory = async (saleId: number): Promise<SaleReturn[]> => {
  try {
    const { data } = await api.get<SaleReturn[]>(`/returns/history/${saleId}`);
    return data;
  } catch (error) {
    throw error;
  }
};

// Tipos
export interface ReturnableItem {
  sale_item_id: number;
  product_id: number;
  product_name: string;
  quantity_purchased: number;
  quantity_already_returned: number;
  quantity_available_for_return: number;
  unit_price: number;
  max_refund_amount: number;
  variant_id?: number | null;
  variant_label?: string | null;
}

export interface ReturnEligibility {
  sale_id: number;
  sale_number: string;
  sale_date: string;
  days_since_sale: number;
  is_eligible: boolean;
  reason: string | null;
  max_return_days: number;
  allow_money_refund?: boolean;
  /** Quanto ainda falta receber desta venda no crediário: o valor devolvido abate isso primeiro (teto do abatimento) */
  receivable_outstanding?: number;
  /** Como a venda foi paga (sem o crediário) e o total dela: separa o que volta em dinheiro do que era vale ou pontos */
  paid_parts?: { method: string; amount: number }[];
  sale_total?: number;
  items: ReturnableItem[];
}

export interface ReturnItemRequest {
  sale_item_id: number;
  quantity: number;
  /** false = peça com defeito (não volta ao estoque) */
  restock?: boolean;
  /** troca: variação que o cliente leva no lugar */
  replacement_variant_id?: number;
  /** troca: preço de cada peça nova já com o desconto (vazio = preço atual da peça) */
  replacement_unit_price?: number;
}

export interface ReturnRequest {
  items: ReturnItemRequest[];
  /** troca: peças a mais que o cliente leva para completar o valor devolvido */
  extra_pieces?: { variant_id: number; quantity?: number; unit_price?: number }[];
  reason: string;
  refund_method?: 'original' | 'store_credit' | 'cash';
  /** como o cliente paga a diferença da troca */
  settlement_method?: 'cash' | 'pix' | 'debit_card' | 'credit_card' | 'on_account';
  /** Estorno por erro de lançamento (só admin): vale fora do prazo e devolve o dinheiro mesmo em loja que só troca */
  is_correction?: boolean;
}

export interface ReturnItemResponse {
  sale_item_id: number;
  product_id: number;
  product_name: string;
  quantity_returned: number;
  unit_price: number;
  unit_cost: number;
  refund_amount: number;
}

export interface SaleReturn {
  id: number;
  sale_id: number;
  sale_number: string;
  return_number: string;
  status: string;
  reason: string;
  total_refund: number;
  exchange_sale_id?: number | null;
  exchange_sale_number?: string | null;
  net_amount?: number | null;
  settlement_method?: string | null;
  /** Parte do valor devolvido que abateu as parcelas em aberto da venda no crediário (0 em troca antiga ou venda sem crediário) */
  receivable_abated?: number | null;
  items: ReturnItemResponse[];
  created_at: string;
  processed_by_id: number;
  processed_by_name: string;
}