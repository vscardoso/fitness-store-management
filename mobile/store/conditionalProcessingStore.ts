import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { pruneExpired, type DraftStamps } from '@/utils/conditionalDraftKeep';

export interface ConditionalProcessingItemDraft {
  id: number;
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  notes: string;
}

interface ConditionalProcessingState {
  drafts: Record<number, Record<number, ConditionalProcessingItemDraft>>;
  /** Quando cada envio teve a última marcação (ISO). Dá o prazo de 24 h do rascunho guardado no aparelho. */
  stamps: DraftStamps;
  /** O que estava guardado no aparelho já foi lido? (a tela espera isso antes de criar um rascunho novo por cima) */
  hydrated: boolean;
  initializeShipmentDraft: (shipmentId: number, items: ConditionalProcessingItemDraft[]) => void;
  updateShipmentItem: (shipmentId: number, itemId: number, updates: Partial<ConditionalProcessingItemDraft>) => void;
  resetShipmentDraft: (shipmentId: number) => void;
  /** Esquece tudo (sair da conta). */
  clearAll: () => void;
  markHydrated: () => void;
}

/**
 * Rascunho da devolução do condicional (o que ficou, voltou, estragou ou se perdeu, peça a peça).
 * Fica guardado no aparelho por 24 h depois da última marcação: o celular apagar a tela ou o navegador recarregar o app
 * no meio da devolução não perde mais as marcações (caso real de 17/12/2026). Só se grava o que a lojista marcou; o
 * rascunho criado a partir do envio (tudo zerado) não conta como marcação e não ganha data.
 */
export const useConditionalProcessingStore = create<ConditionalProcessingState>()(
  persist(
    (set) => ({
      drafts: {},
      stamps: {},
      hydrated: false,
      initializeShipmentDraft: (shipmentId, items) =>
        set((state) => {
          if (state.drafts[shipmentId] && Object.keys(state.drafts[shipmentId]).length > 0) {
            return state;
          }

          const mappedItems = items.reduce<Record<number, ConditionalProcessingItemDraft>>((acc, item) => {
            acc[item.id] = item;
            return acc;
          }, {});

          return {
            drafts: {
              ...state.drafts,
              [shipmentId]: mappedItems,
            },
          };
        }),
      updateShipmentItem: (shipmentId, itemId, updates) =>
        set((state) => ({
          drafts: {
            ...state.drafts,
            [shipmentId]: {
              ...(state.drafts[shipmentId] || {}),
              [itemId]: {
                ...(state.drafts[shipmentId]?.[itemId] || {
                  id: itemId,
                  quantity_kept: 0,
                  quantity_returned: 0,
                  quantity_damaged: 0,
                  quantity_lost: 0,
                  notes: '',
                }),
                ...updates,
              },
            },
          },
          stamps: { ...state.stamps, [shipmentId]: new Date().toISOString() },
        })),
      resetShipmentDraft: (shipmentId) =>
        set((state) => {
          const nextDrafts = { ...state.drafts };
          delete nextDrafts[shipmentId];
          const nextStamps = { ...state.stamps };
          delete nextStamps[shipmentId];
          return { drafts: nextDrafts, stamps: nextStamps };
        }),
      clearAll: () => set({ drafts: {}, stamps: {} }),
      markHydrated: () => set({ hydrated: true }),
    }),
    {
      name: 'conditional-drafts',
      storage: createJSONStorage(() => AsyncStorage),
      // só o que a lojista marcou (tem data) vai para o aparelho; o rascunho zerado que nasce do envio é refeito sempre
      partialize: (state) => {
        const marked = pruneExpired(state.drafts, state.stamps, Date.now(), Number.POSITIVE_INFINITY);
        return { drafts: marked.drafts, stamps: marked.stamps };
      },
      // o que veio do aparelho entra por cima do que já estiver na memória, sem apagar os outros envios; vencido fica de fora
      merge: (persisted, current) => {
        const saved = pruneExpired(
          (persisted as Partial<ConditionalProcessingState> | undefined)?.drafts,
          (persisted as Partial<ConditionalProcessingState> | undefined)?.stamps,
        );
        return {
          ...current,
          drafts: { ...current.drafts, ...saved.drafts },
          stamps: { ...current.stamps, ...saved.stamps },
        };
      },
      onRehydrateStorage: () => (state) => {
        state?.markHydrated();
      },
    },
  ),
);
