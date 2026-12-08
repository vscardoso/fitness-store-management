import { parseApiDate } from '@/utils/format';
/**
 * Tipos TypeScript para envios condicionais (try before you buy).
 */

export type ShipmentStatus =
  | 'PENDING'                    // Aguardando envio
  | 'SENT'                       // Enviado, aguardando retorno
  | 'OVERDUE'                    // Enviado, prazo vencido (legado/compat)
  | 'RETURNED_NO_SALE'           // Devolveu tudo, não vendeu nada
  | 'COMPLETED_PARTIAL_SALE'     // Vendeu alguns, devolveu outros
  | 'COMPLETED_FULL_SALE'        // Vendeu tudo
  | 'CANCELLED';                 // Cancelado (as peças voltaram ao estoque)

export type ShipmentItemStatus =
  | 'SENT'
  | 'KEPT'
  | 'RETURNED'
  | 'DAMAGED'
  | 'LOST';

/**
 * Item de um envio condicional (produto enviado)
 */
export interface ConditionalShipmentItem {
  id: number;
  shipment_id: number;
  product_id: number;
  quantity_sent: number;
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  quantity_pending: number;  // Calculado: sent - kept - returned
  status: ShipmentItemStatus;
  unit_price: number;
  unit_cost?: number | null;
  notes?: string;
  total_value: number;  // Calculado: sent * price
  kept_value: number;   // Calculado: kept * price
  created_at: string;
  updated_at: string;
  
  // Dados do produto (nested)
  product_name?: string;
  product_sku?: string;

  // Dados da variante (quando produto tem variações)
  variant_id?: number;
  variant_sku?: string;
  variant_size?: string;
  variant_color?: string;
  /** código impresso na etiqueta (#101-1) */
  variant_code?: string | null;
}

/**
 * Envio condicional completo
 */
export interface ConditionalShipment {
  id: number;
  tenant_id: number;
  customer_id: number;
  status: ShipmentStatus;
  sent_at?: string;
  deadline?: string;
  returned_at?: string;
  completed_at?: string;
  notes?: string;
  shipping_address: string;

  // Informações de transporte
  carrier?: string;
  tracking_code?: string;

  // Agendamento e prazo
  scheduled_ship_date?: string;
  
  // Datas de ida e devolução (NOVO)
  departure_datetime?: string;  // Data/hora de ida ao cliente
  return_datetime?: string;     // Data/hora prevista para devolução
  
  // LEGACY - manter por compatibilidade
  deadline_type?: 'days' | 'hours';
  deadline_value?: number;

  // Propriedades calculadas
  is_overdue: boolean;
  days_remaining: number;
  total_items_sent: number;
  total_items_kept: number;
  total_items_returned: number;
  total_value_sent: number;
  total_value_kept: number;

  // Dados relacionados
  items: ConditionalShipmentItem[];
  customer_name?: string;
  customer_phone?: string;
  /** Venda criada com as peças que a cliente ficou (só depois de concluir o envio). */
  sale_id?: number | null;
  sale_number?: string | null;

  created_at: string;
  updated_at: string;
  is_active: boolean;
}

/**
 * Versão resumida para listagem (sem itens detalhados)
 */
export interface ConditionalShipmentList {
  id: number;
  customer_id: number;
  customer_name?: string;
  customer_phone?: string;
  status: ShipmentStatus;
  deadline?: string;
  is_overdue: boolean;
  days_remaining: number;
  total_items_sent: number;
  total_items_kept: number;
  total_items_returned: number;
  total_value_sent: number;
  total_value_kept: number;
  created_at: string;

  // Agendamento de envio e retorno
  departure_datetime?: string;  // Data/hora de ida ao cliente
  return_datetime?: string;     // Data/hora prevista para devolução
}

/**
 * DTO para criar novo envio
 */
export interface CreateShipmentItemDTO {
  product_id: number;
  variant_id?: number;
  quantity_sent: number;
  unit_price: number;
  notes?: string;
}

export interface CreateShipmentDTO {
  customer_id: number;
  shipping_address: string;
  items: CreateShipmentItemDTO[];
  
  // Datas de ida e devolução (NOVO)
  departure_datetime?: string;  // ISO string
  return_datetime?: string;     // ISO string
  
  // LEGACY - manter por compatibilidade
  deadline_days?: number;  // Padrão: 7
  notes?: string;
}

/**
 * DTO para processar devolução
 */
export interface ProcessReturnItemDTO {
  id: number;  // ID do item
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  status: ShipmentItemStatus;
  notes?: string;
}

/** Uma forma de pagamento da venda das peças que ficaram: o mesmo formato que a venda do PDV manda. */
export interface ProcessReturnPaymentDTO {
  payment_method: string;
  amount: number;
  installments?: number;
  /** crediário: vencimento da 1ª parcela (AAAA-MM-DD) e intervalo em dias */
  first_due_date?: string;
  interval_days?: number;
}

export interface ProcessReturnDTO {
  items: ProcessReturnItemDTO[];
  create_sale?: boolean;  // Padrão: true
  /** Formas de pagamento (várias, parcelas, crediário, pontos). Sem elas o servidor usa `payment_method` para o total. */
  payments?: ProcessReturnPaymentDTO[];
  /** Desconto dado na venda, em reais. */
  discount_amount?: number;
  /** Só app antigo: uma forma para o total. */
  payment_method?: 'cash' | 'credit_card' | 'debit_card' | 'pix' | 'bank_transfer' | 'installments' | 'loyalty_points';
  notes?: string;
}

/**
 * Filtros para listagem
 */
export interface ShipmentFilters {
  status?: ShipmentStatus;
  customer_id?: number;
  is_overdue?: boolean;
  skip?: number;
  limit?: number;
}

/**
 * Status badge colors para UI
 */
export const SHIPMENT_STATUS_COLORS: Record<ShipmentStatus, string> = {
  PENDING: '#9E9E9E',                // Cinza - Aguardando
  SENT: '#2196F3',                   // Azul - Em trânsito
  OVERDUE: '#F44336',                // Vermelho - Atrasado
  RETURNED_NO_SALE: '#F44336',       // Vermelho - Sem venda
  COMPLETED_PARTIAL_SALE: '#FF9800', // Laranja - Venda parcial
  COMPLETED_FULL_SALE: '#4CAF50',    // Verde - Venda total
  CANCELLED: '#9E9E9E',              // Cinza - Cancelado
};

/**
 * Ícones para status (Ionicons)
 */
export const SHIPMENT_STATUS_ICONS: Record<ShipmentStatus, string> = {
  PENDING: 'time-outline',
  SENT: 'cube-outline',
  OVERDUE: 'alert-circle-outline',
  RETURNED_NO_SALE: 'return-up-back-outline',
  COMPLETED_PARTIAL_SALE: 'checkmark-circle-outline',
  COMPLETED_FULL_SALE: 'checkmark-done-outline',
  CANCELLED: 'close-circle-outline',
};

/**
 * Tradução de status para PT-BR
 */
export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatus, string> = {
  PENDING: 'Pendente',
  SENT: 'Enviado',
  OVERDUE: 'Atrasado',
  RETURNED_NO_SALE: 'Sem Venda',
  COMPLETED_PARTIAL_SALE: 'Venda Parcial',
  COMPLETED_FULL_SALE: 'Venda Total',
  CANCELLED: 'Cancelado',
};

/**
 * Helper: verifica se é um status final (já processado)
 */
export function isFinalStatus(status: ShipmentStatus): boolean {
  // cancelado também é final: não tem mais prazo nem atraso (a tela mostrava "13d de atraso" num envio cancelado)
  return [
    'RETURNED_NO_SALE',
    'COMPLETED_PARTIAL_SALE',
    'COMPLETED_FULL_SALE',
    'CANCELLED',
  ].includes(status);
}

/**
 * Helper: verifica se houve alguma venda
 */
export function hasAnySale(status: ShipmentStatus): boolean {
  return [
    'COMPLETED_PARTIAL_SALE',
    'COMPLETED_FULL_SALE'
  ].includes(status);
}

/**
 * Helper: formatar prazo para exibição
 */
const DAY_MS = 1000 * 60 * 60 * 24;

/** Dias de calendário (no fuso do aparelho) entre hoje e a data: 0 = hoje, 1 = amanhã. */
function calendarDaysFromToday(date: Date): number {
  const today = new Date();
  const a = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const b = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  return Math.round((b - a) / DAY_MS);
}

function hourText(date: Date): string {
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Helper: formatar prazo para exibição. A data vem da API em UTC sem fuso (parseApiDate).
 * Passou da hora = atrasado (mesmo que seja hoje); hoje e amanhã mostram a hora.
 */
export function formatDeadline(deadline: Date | string): string {
  if (!deadline) return 'Sem prazo';

  const deadlineDate = parseApiDate(deadline);
  if (isNaN(deadlineDate.getTime())) return 'Sem prazo';
  const diffMs = deadlineDate.getTime() - Date.now();

  if (diffMs < 0) {
    const late = Math.floor(-diffMs / DAY_MS);
    return late >= 1 ? `${late}d de atraso` : 'Atrasado';
  }
  const days = calendarDaysFromToday(deadlineDate);
  if (days <= 0) return `Vence hoje às ${hourText(deadlineDate)}`;
  if (days === 1) return `Vence amanhã às ${hourText(deadlineDate)}`;
  return `${days}d restantes`;
}

/**
 * Helper: cor do contador de prazo
 */
export function getDeadlineColor(deadline: Date | string | undefined | null): string {
  if (!deadline) return '#4CAF50';

  const deadlineDate = parseApiDate(deadline);
  if (isNaN(deadlineDate.getTime())) return '#4CAF50';

  if (deadlineDate.getTime() < Date.now()) return '#D32F2F';  // Vermelho (atrasado)
  if (calendarDaysFromToday(deadlineDate) <= 2) return '#FF9800';  // Laranja (urgente)
  return '#4CAF50';  // Verde (ok)
}
