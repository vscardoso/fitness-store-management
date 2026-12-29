/**
 * Cart Store (Zustand)
 * Gerencia carrinho de compras do PDV
 * Parte 1: Interface e tipos
 */

import { create, type StateCreator } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Product, SaleItem, Payment, PaymentMethod } from '@/types';
import type { ProductGrouped, ProductVariant as GroupedVariant } from '@/types';
import { lineDiscount } from '@/utils/itemDiscount';
import { effectiveGlobalDiscountCents } from '@/utils/cartDiscount';
import { balanceToPay, coversTotal, sumPaid } from '@/utils/paymentBalance';

const cents = (v: number): number => Math.round((Number(v) + Number.EPSILON) * 100);
/** Reais em centavos exatos (evita 359.59999999999997 na soma). */
const money = (c: number): number => c / 100;

/**
 * Item do carrinho — suporta produto simples e produto com variante.
 * `cart_key` é o identificador único:
 *   - Produto simples: "p_{product_id}"
 *   - Variante:        "v_{variant_id}"
 */
export interface CartItem extends SaleItem {
  cart_key: string;
  /** Rótulo da variante para exibição: "M / Azul" */
  variant_label?: string;
  /** Produto (com name/sku ajustados para a variante quando aplicável) */
  product: Product;
  /**
   * Desconto POR PEÇA em reais (quem vende digita; centavos exatos). `discount` (herdado de SaleItem) é o desconto da
   * LINHA = unit_discount x quantidade, refeito toda vez que a quantidade muda. Sem isto, mudar a quantidade depois de
   * dar o desconto deixava o desconto da linha parado.
   */
  unit_discount?: number;
}

/** Peça dada de brinde dentro da venda (só admin/gerente): sai do estoque pelo custo, R$ 0,00 para a cliente. */
export interface CartGift {
  variant_id: number;
  product_id: number;
  name: string;
  label?: string;
  code?: string;
  quantity: number;
  /** Estoque que a tela viu ao escolher (o servidor confere de novo ao finalizar). */
  stock?: number;
}

/** Refaz o desconto da linha quando a quantidade muda (desconto por peça x quantidade). */
function withQuantity(item: CartItem, quantity: number): CartItem {
  const next = { ...item, quantity };
  if (item.unit_discount && item.unit_discount > 0) next.discount = lineDiscount(item.unit_discount, quantity);
  return next;
}

/** Duração máxima do carrinho persistido: 8 horas */
const CART_TTL_MS = 8 * 60 * 60 * 1000;

/**
 * Interface do Cart Store
 */
export interface CartState {
  // State
  items: CartItem[];
  /** Brindes da venda (não entram no total, no desconto nem nos pagamentos). */
  gifts: CartGift[];
  payments: Payment[];
  discount: number;
  /** Desconto geral dado em %: o valor (`discount`) é refeito sobre o subtotal a cada mudança do carrinho. */
  discountPercent?: number | null;
  customer_id?: number;
  notes?: string;
  /** Timestamp ISO da primeira adição ao carrinho (para TTL) */
  persisted_at?: string;

  // Computed
  subtotal: number;
  /** Soma dos descontos dados em cada peça (o `discount` do estado é o desconto geral da venda). */
  itemsDiscount: number;
  total: number;
  itemCount: number;
  totalPaid: number;
  remaining: number;

  // Actions - Items
  addItem: (product: Product, quantity?: number) => void;
  addVariantItem: (product: ProductGrouped, variant: GroupedVariant, quantity?: number) => void;
  removeItem: (cart_key: string) => void;
  updateQuantity: (cart_key: string, quantity: number) => void;
  updateItemDiscount: (cart_key: string, discount: number) => void;
  /** Desconto por peça (reais, centavos exatos). 0 tira o desconto. */
  setItemUnitDiscount: (cart_key: string, unitDiscount: number) => void;
  clearItems: () => void;
  addGift: (gift: Omit<CartGift, 'quantity'>, quantity?: number) => void;
  setGiftQuantity: (variant_id: number, quantity: number) => void;
  removeGift: (variant_id: number) => void;

  // Actions - Payments
  addPayment: (method: PaymentMethod, amount: number, installments?: number) => void;
  removePayment: (index: number) => void;
  setPaymentInstallments: (method: PaymentMethod, installments: number) => void;
  clearPayments: () => void;

  // Actions - Global
  /** Desconto geral em reais, ou em % quando `percent` vem (acompanha o carrinho). Nunca passa do subtotal. */
  setDiscount: (discount: number, percent?: number | null) => void;
  setCustomer: (customer_id?: number) => void;
  setNotes: (notes: string) => void;
  clear: () => void;

  // Helpers
  calculateTotals: () => void;
  canFinalizeSale: () => boolean;
}

/**
 * Corpo do carrinho (estado e ações), compartilhado pelos dois carrinhos do app:
 *  - `useCartStore`: o do PDV, guardado no aparelho (8 h);
 *  - `useConditionalCartStore`: o da venda de um envio condicional, só na memória. Ele existe separado para que
 *    concluir um condicional nunca apague nem misture com a venda que estava aberta no PDV.
 */
const createCartState: StateCreator<CartState> = (set, get) => ({
      // Estado inicial
      items: [],
      gifts: [],
      payments: [],
      discount: 0,
      discountPercent: null,
      customer_id: undefined,
      notes: undefined,
      persisted_at: undefined,
      subtotal: 0,
      itemsDiscount: 0,
      total: 0,
      itemCount: 0,
      totalPaid: 0,
      remaining: 0,

      /**
       * Adicionar produto simples ao carrinho
       */
      addItem: (product: Product, quantity: number = 1) => {
        const productWithVariant = product as Product & {
          variant_id?: number;
          variant_label?: string;
        };
        const cart_key = productWithVariant.variant_id
          ? `v_${productWithVariant.variant_id}`
          : `p_${product.id}`;
        const items = get().items;
        const existingItem = items.find((item) => item.cart_key === cart_key);

        if (existingItem) {
          set({
            items: items.map((item) =>
              item.cart_key === cart_key
                ? withQuantity(item, item.quantity + quantity)
                : item
            ),
          });
        } else {
          const newItem: CartItem = {
            cart_key,
            product_id: product.id,
            variant_id: productWithVariant.variant_id,
            variant_label: productWithVariant.variant_label,
            product,
            quantity,
            unit_price: product.price,
            discount: 0,
          };
          set({
            items: [...items, newItem],
            persisted_at: get().persisted_at ?? new Date().toISOString(),
          });
        }

        get().calculateTotals();
      },

      /**
       * Adicionar produto com variante ao carrinho
       */
      addVariantItem: (product: ProductGrouped, variant: GroupedVariant, quantity: number = 1) => {
        const cart_key = `v_${variant.id}`;
        const items = get().items;
        const existingItem = items.find((item) => item.cart_key === cart_key);

        // Montar label da variante: "M / Azul"
        const parts = [variant.size, variant.color].filter(Boolean);
        const variant_label = parts.length > 0 ? parts.join(' / ') : undefined;

        // Objeto Product virtual para exibição
        const virtualProduct: Product = {
          id: product.id,
          name: product.name,
          sku: variant.sku,
          display_code: variant.display_code ?? undefined,   // código da etiqueta (#041-11): é o que o carrinho mostra
          price: variant.price,
          cost_price: variant.cost_price ?? undefined,
          current_stock: variant.current_stock,
          is_active: true,
          is_catalog: false,
          category_id: product.category_id,
          brand: product.brand,
          image_url: product.image_url,
        } as unknown as Product;

        if (existingItem) {
          set({
            items: items.map((item) =>
              item.cart_key === cart_key
                ? withQuantity(item, item.quantity + quantity)
                : item
            ),
          });
        } else {
          const newItem: CartItem = {
            cart_key,
            product_id: product.id,
            variant_id: variant.id,
            variant_label,
            product: virtualProduct,
            quantity,
            unit_price: variant.price,
            discount: 0,
          };
          set({
            items: [...items, newItem],
            persisted_at: get().persisted_at ?? new Date().toISOString(),
          });
        }

        get().calculateTotals();
      },

      /**
       * Remover item do carrinho por cart_key
       */
      removeItem: (cart_key: string) => {
        set({
          items: get().items.filter((item) => item.cart_key !== cart_key),
        });
        get().calculateTotals();
      },

      /**
       * Atualizar quantidade de um item por cart_key
       */
      updateQuantity: (cart_key: string, quantity: number) => {
        if (quantity <= 0) {
          get().removeItem(cart_key);
          return;
        }

        set({
          items: get().items.map((item) =>
            item.cart_key === cart_key ? withQuantity(item, quantity) : item
          ),
        });
        get().calculateTotals();
      },

      /**
       * Atualizar desconto de um item por cart_key
       */
      updateItemDiscount: (cart_key: string, discount: number) => {
        set({
          items: get().items.map((item) =>
            item.cart_key === cart_key ? { ...item, discount, unit_discount: undefined } : item
          ),
        });
        get().calculateTotals();
      },

      /**
       * Desconto por peça: guarda o valor de UMA peça e deriva o da linha (x quantidade).
       * Recusa desconto que não deixa a peça com valor (>= preço) para o carrinho nunca mandar linha inválida.
       */
      setItemUnitDiscount: (cart_key: string, unitDiscount: number) => {
        set({
          items: get().items.map((item) => {
            if (item.cart_key !== cart_key) return item;
            const per = Math.max(0, money(cents(unitDiscount)));
            if (per <= 0 || cents(per) >= cents(item.unit_price)) {
              return { ...item, unit_discount: undefined, discount: 0 };
            }
            return { ...item, unit_discount: per, discount: lineDiscount(per, item.quantity) };
          }),
        });
        get().calculateTotals();
      },

      /**
       * Limpar todos os items
       */
      clearItems: () => {
        // carrinho vazio não guarda desconto geral (senão ele aparece na próxima venda)
        set({ items: [], discount: 0, discountPercent: null });
        get().calculateTotals();
      },

      /**
       * Adicionar pagamento
       */
      addPayment: (method: PaymentMethod, amount: number, installments: number = 1) => {
        const newPayment: Payment = {
          method,
          amount,
          installments,
        };

        set({
          payments: [...get().payments, newPayment],
        });
        get().calculateTotals();
      },

      /**
       * Remover pagamento
       */
      /** Troca só o número de parcelas de um pagamento já adicionado (crediário em "2 métodos"). */
      setPaymentInstallments: (method: PaymentMethod, installments: number) => {
        set({ payments: get().payments.map((p) => (p.method === method ? { ...p, installments } : p)) });
      },

      removePayment: (index: number) => {
        set({
          payments: get().payments.filter((_, i) => i !== index),
        });
        get().calculateTotals();
      },

      /**
       * Limpar pagamentos
       */
      clearPayments: () => {
        set({ payments: [] });
        get().calculateTotals();
      },

      /**
       * Definir desconto global
       */
      setDiscount: (discount: number, percent?: number | null) => {
        const pct = percent != null && percent > 0 ? Math.min(percent, 100) : null;
        set({ discount: Math.max(0, discount), discountPercent: pct });
        get().calculateTotals();
      },

      /**
       * Definir cliente
       */
      setCustomer: (customer_id?: number) => {
        set({ customer_id });
      },

      /**
       * Definir observações
       */
      setNotes: (notes: string) => {
        set({ notes });
      },

      addGift: (gift, quantity = 1) => {
        set((state) => {
          const found = state.gifts.find((g) => g.variant_id === gift.variant_id);
          const gifts = found
            ? state.gifts.map((g) => (g.variant_id === gift.variant_id ? { ...g, quantity: g.quantity + quantity } : g))
            : [...state.gifts, { ...gift, quantity }];
          return { gifts, persisted_at: state.persisted_at ?? new Date().toISOString() };
        });
      },
      setGiftQuantity: (variant_id, quantity) => {
        set((state) => ({
          gifts: state.gifts.flatMap((g) => (g.variant_id !== variant_id ? [g] : quantity <= 0 ? [] : [{ ...g, quantity }])),
        }));
      },
      removeGift: (variant_id) => {
        set((state) => ({ gifts: state.gifts.filter((g) => g.variant_id !== variant_id) }));
      },

      /**
       * Limpar carrinho completamente
       */
      clear: () => {
        set({
          items: [],
          gifts: [],
          payments: [],
          discount: 0,
          discountPercent: null,
          customer_id: undefined,
          notes: undefined,
          persisted_at: undefined,
          subtotal: 0,
          itemsDiscount: 0,
          total: 0,
          itemCount: 0,
          totalPaid: 0,
          remaining: 0,
        });
      },

      /**
       * Calcular totais
       */
      calculateTotals: () => {
        const items = get().items;
        const payments = get().payments;
        // Subtotal dos items (com o desconto de cada peça), em centavos exatos
        const subtotalCents = items.reduce(
          (sum, item) => sum + cents(item.unit_price) * item.quantity - cents(item.discount),
          0,
        );
        const globalDiscount = money(effectiveGlobalDiscountCents(subtotalCents, get().discount, get().discountPercent));
        const itemsDiscountCents = items.reduce((sum, item) => sum + cents(item.discount), 0);
        const subtotal = money(subtotalCents);
        const itemsDiscount = money(itemsDiscountCents);

        // Total final (subtotal - desconto geral da venda)
        const total = Math.max(0, money(subtotalCents - cents(globalDiscount)));

        // Quantidade de items
        const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

        // Total pago
        // em centavos exatos: 100 + 100 + 39,60 tem que dar 239,60, não 239,59999999999997
        const totalPaid = sumPaid(payments.map((payment) => payment.amount));

        // Valor restante
        const remaining = Math.max(0, balanceToPay(total, totalPaid));

        set({
          discount: globalDiscount,
          ...(items.length === 0 ? { discountPercent: null } : {}),
          subtotal,
          itemsDiscount,
          total,
          itemCount,
          totalPaid,
          remaining,
        });
      },

      /**
       * Verificar se pode finalizar venda
       */
      canFinalizeSale: () => {
        const { items, total, totalPaid } = get();
        return items.length > 0 && coversTotal(total, totalPaid);
      },
});

/**
 * Cart Store - Gerencia carrinho de vendas do PDV (guardado no aparelho)
 */
export const useCartStore = create<CartState>()(
  persist(
    createCartState,
    {
      name: 'cart-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        items: state.items,
        gifts: state.gifts,
        // payments NÃO persiste — são específicos da sessão (evita pagamentos fantasma)
        discount: state.discount,
        discountPercent: state.discountPercent,
        customer_id: state.customer_id,
        notes: state.notes,
        persisted_at: state.persisted_at,
      }),
      onRehydrateStorage: () => (state) => {
        if (!state) return;

        // Fix 2: carrinho expirado (TTL 8h) → limpar tudo
        if (state.persisted_at) {
          const age = Date.now() - new Date(state.persisted_at).getTime();
          if (age > CART_TTL_MS) {
            state.items = [];
            state.gifts = [];
            state.payments = [];
            state.discount = 0;
            state.discountPercent = null;
            state.customer_id = undefined;
            state.notes = undefined;
            state.persisted_at = undefined;
          }
        }

        // Fix 2: recalcular totais após rehydration (evita total zerado)
        state.gifts = state.gifts ?? [];
        const items = state.items ?? [];
        const subtotalCents = items.reduce(
          (sum, item) => sum + cents(item.unit_price) * item.quantity - cents(item.discount),
          0,
        );
        if (items.length === 0) state.discountPercent = null;
        const globalDiscount = money(effectiveGlobalDiscountCents(subtotalCents, state.discount ?? 0, state.discountPercent));
        state.discount = globalDiscount;
        state.subtotal = money(subtotalCents);
        state.itemsDiscount = money(items.reduce((sum, item) => sum + cents(item.discount), 0));
        state.total = Math.max(0, money(subtotalCents - cents(globalDiscount)));
        state.itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
        state.totalPaid = 0;   // payments não persistem
        state.remaining = state.total;
        state.payments = [];   // garantia extra
      },
    }
  )
);

/**
 * Carrinho da venda de um envio condicional: só na memória (a tela do envio o monta com as peças que a cliente
 * ficou e o checkout o consome). Reabrir o app descarta, e o checkout volta para o envio.
 */
export const useConditionalCartStore = create<CartState>()(createCartState);
