/**
 * Hook customizado para carrinho de vendas
 * Facilita uso do cartStore com helpers adicionais
 */

import type { StoreApi, UseBoundStore } from 'zustand';
import { useCartStore, type CartState } from '@/store/cartStore';

/**
 * Hook customizado para carrinho de vendas.
 * `cartStore` escolhe QUAL carrinho: o do PDV (padrão) ou `useConditionalCartStore`, o da venda de um envio
 * condicional. Quem chama escolhe uma vez e não troca durante a vida da tela (é um hook, a ordem não pode mudar).
 */
export const useCart = (cartStore: UseBoundStore<StoreApi<CartState>> = useCartStore) => {
  const store = cartStore();

  /**
   * Obter item do carrinho por cart_key
   */
  const getItem = (cart_key: string) => {
    return store.items.find((item) => item.cart_key === cart_key);
  };

  /**
   * Verificar se item está no carrinho por cart_key
   */
  const hasItem = (cart_key: string): boolean => {
    return store.items.some((item) => item.cart_key === cart_key);
  };

  /**
   * Obter quantidade de um item por cart_key
   */
  const getItemQuantity = (cart_key: string): number => {
    const item = getItem(cart_key);
    return item ? item.quantity : 0;
  };

  /**
   * Verificar se há items no carrinho
   */
  const hasItems = (): boolean => {
    return store.items.length > 0;
  };

  /**
   * Obter resumo da venda
   */
  const getSaleSummary = () => {
    return {
      itemCount: store.itemCount,
      subtotal: store.subtotal,
      discount: store.discount,
      total: store.total,
      totalPaid: store.totalPaid,
      remaining: store.remaining,
      canFinalize: store.canFinalizeSale(),
    };
  };

  return {
    // State
    items: store.items,
    gifts: store.gifts,
    payments: store.payments,
    discount: store.discount,
    discountPercent: store.discountPercent ?? null,
    customer_id: store.customer_id,
    notes: store.notes,
    subtotal: store.subtotal,
    itemsDiscount: store.itemsDiscount,
    total: store.total,
    itemCount: store.itemCount,
    totalPaid: store.totalPaid,
    remaining: store.remaining,

    // Actions
    addItem: store.addItem,
    addVariantItem: store.addVariantItem,
    removeItem: store.removeItem,
    updateQuantity: store.updateQuantity,
    updateItemDiscount: store.updateItemDiscount,
    setItemUnitDiscount: store.setItemUnitDiscount,
    clearItems: store.clearItems,
    addGift: store.addGift,
    setGiftQuantity: store.setGiftQuantity,
    removeGift: store.removeGift,
    addPayment: store.addPayment,
    removePayment: store.removePayment,
    setPaymentInstallments: store.setPaymentInstallments,
    clearPayments: store.clearPayments,
    setDiscount: store.setDiscount,
    setCustomer: store.setCustomer,
    setNotes: store.setNotes,
    clear: store.clear,
    canFinalizeSale: store.canFinalizeSale,

    // Helpers
    getItem,
    hasItem,
    getItemQuantity,
    hasItems,
    getSaleSummary,
  };
};
