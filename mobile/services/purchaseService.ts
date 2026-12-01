/**
 * Receber compra: um único envio com a compra inteira (POST /stock-entries/receive). O servidor grava tudo ou nada.
 * `client_request_id` torna o envio idempotente: repetir devolve a mesma compra (`replay: true`).
 */
import api from './api';

export interface ReceivedItem {
  entry_item_id: number;
  product_id: number;
  variant_id: number;
  sku: string | null;
  color: string | null;
  size: string | null;
  display_code: string | null;
  quantity: number;
  unit_cost: number;
  supplier_id: number | null;
}

export interface ReceivePurchaseResult {
  entry_id: number;
  entry_code: string;
  entry_date: string;
  total_cost: number;
  total_pieces: number;
  products: number;
  items: ReceivedItem[];
  replay: boolean;
  /** etiquetas que o servidor pôs na fila de impressão junto com a compra (uma por peça) */
  labels_queued?: number;
  /** produtos que nasceram nesta compra (a foto de cada um sobe depois) */
  new_products?: { id: number; name: string }[];
  /** só o que ESTA compra trouxe (numa entrada que já existia, total_pieces é a entrada inteira) */
  added_pieces?: number;
  added_products?: number;
  added_cost?: number;
  added_to_existing?: boolean;
}

export const receivePurchase = async (payload: Record<string, unknown>): Promise<ReceivePurchaseResult> =>
  (await api.post<ReceivePurchaseResult>('/stock-entries/receive', payload, { headers: { 'X-Loading-Message': 'Lançando a compra...' } })).data;
