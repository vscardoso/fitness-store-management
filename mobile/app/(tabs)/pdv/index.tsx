/**
 * Pagamentos Pendentes — PDV
 * Terminal: confirmar + cancelar.
 * PIX provider real: ver QR inline + confirmar.
 * (PIX genérico não gera PENDING desde a refatoração — confirma na hora.)
 */

import { useState, useCallback } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  RefreshControl,
  Image,
  Share,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import PageHeader from '@/components/layout/PageHeader';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import BottomSheet from '@/components/ui/BottomSheet';
import { Colors, theme } from '@/constants/Colors';
import { formatCurrency } from '@/utils/format';
import { haptics } from '@/utils/haptics';
import { useBrandingColors } from '@/store/brandingStore';
import {
  getPendingSales,
  cancelOrder,
  confirmManualPayment,
  generatePixPayment,
} from '@/services/pdvService';
import type { PendingSale } from '@/types/pdv';

import { Money } from '@/components/ui/PriceDisplay';
import { FEATURES } from '@/constants/features';
import FeatureGate from '@/components/FeatureGate';
import ScreenLoader from '@/components/ui/ScreenLoader';
const C = Colors.light;

interface QRModalState {
  visible: boolean;
  sale: PendingSale | null;
  qr_code: string;
  qr_code_base64: string;
  loading: boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function timeLabel(minutes: number): string {
  if (minutes < 1) return 'agora mesmo';
  if (minutes === 1) return 'há 1 min';
  if (minutes < 60) return `há ${minutes} min`;
  const h = Math.floor(minutes / 60);
  return h === 1 ? 'há 1 hora' : `há ${h} horas`;
}

function isPix(sale: PendingSale): boolean {
  return sale.payment_method?.toUpperCase() === 'PIX';
}

// ── Card ─────────────────────────────────────────────────────────────────────

function PendingCard({
  sale,
  onConfirm,
  onOpenQR,
  onCancel,
  confirming,
  cancelling,
  brandingColors,
}: {
  sale: PendingSale;
  onConfirm: (s: PendingSale) => void;
  onOpenQR: (s: PendingSale) => void;
  onCancel: (s: PendingSale) => void;
  confirming: boolean;
  cancelling: boolean;
  brandingColors: { primary: string; secondary: string; accent: string; gradient: [string, string] };
}) {
  const pix = isPix(sale);
  const isPixApi = sale.flow_type === 'pix_api';
  const methodColor = pix ? C.success : C.info;

  const methodLabel =
    sale.flow_type === 'pix_terminal' ? 'PIX Maquininha'
    : sale.flow_type === 'pix_api'    ? 'PIX'
    : sale.flow_type === 'pix_manual' ? 'PIX Manual'
    : 'Maquininha';

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={[styles.methodBadge, { backgroundColor: methodColor + '18' }]}>
          <Ionicons
            name={pix ? 'qr-code-outline' : 'card-outline'}
            size={14}
            color={methodColor}
          />
          <Text style={[styles.methodText, { color: methodColor }]}>
            {methodLabel}
          </Text>
        </View>
        <Text style={styles.timeText}>{timeLabel(sale.minutes_ago)}</Text>
      </View>

      <View style={styles.cardBody}>
        <Money style={styles.amount} value={Number(sale.total_amount)} />
        <Text style={styles.saleNumber}>Venda #{sale.sale_number}</Text>
        {sale.customer_name ? (
          <Text style={styles.customer}>{sale.customer_name}</Text>
        ) : null}
      </View>

      <View style={styles.actions}>
        <TouchableOpacity
          style={[styles.btn, styles.btnPrimary, { backgroundColor: brandingColors.primary }, confirming && styles.btnDisabled]}
          onPress={() => { haptics.medium(); onConfirm(sale); }}
          disabled={confirming || cancelling}
          activeOpacity={0.8}
        >
          <Ionicons name="checkmark-circle-outline" size={15} color={Colors.light.white} />
          <Text style={styles.btnPrimaryText}>
            {confirming ? 'Confirmando…' : 'Confirmar Recebimento'}
          </Text>
        </TouchableOpacity>

        {isPixApi && (
          <TouchableOpacity
            style={[styles.btn, styles.btnOutlined, cancelling && styles.btnDisabled]}
            onPress={() => { haptics.light(); onOpenQR(sale); }}
            disabled={confirming || cancelling}
            activeOpacity={0.8}
          >
            <Ionicons name="qr-code-outline" size={15} color={brandingColors.primary} />
            <Text style={[styles.btnOutlinedText, { color: brandingColors.primary }]}>QR</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[styles.btn, styles.btnDanger, cancelling && styles.btnDisabled]}
          onPress={() => { haptics.light(); onCancel(sale); }}
          disabled={confirming || cancelling}
          activeOpacity={0.8}
        >
          <Ionicons name="close-circle-outline" size={15} color={C.error} />
          <Text style={styles.btnDangerText}>
            {cancelling ? 'Cancelando…' : 'Cancelar'}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

// ── Empty ─────────────────────────────────────────────────────────────────────

function EmptyPending() {
  return (
    <View style={styles.empty}>
      <Ionicons name="checkmark-done-circle-outline" size={56} color={C.textSecondary} />
      <Text style={styles.emptyTitle}>Nenhum pagamento pendente</Text>
      <Text style={styles.emptySub}>Todos os pagamentos foram concluídos</Text>
    </View>
  );
}

// ── QR Modal ─────────────────────────────────────────────────────────────────

function QRModal({
  state,
  onConfirm,
  onClose,
  confirming,
  brandingColors,
}: {
  state: QRModalState;
  onConfirm: () => void;
  onClose: () => void;
  confirming: boolean;
  brandingColors: { primary: string; gradient: [string, string] };
}) {
  const handleCopy = async () => {
    if (!state.qr_code) return;
    try { await Share.share({ message: state.qr_code }); } catch { /* cancelado */ }
    haptics.light();
  };

  return (
    <BottomSheet
      visible={state.visible}
      onDismiss={onClose}
      title="QR Code PIX"
      subtitle={state.sale?.sale_number ? `Venda #${state.sale.sale_number}` : undefined}
      icon="qr-code-outline"
      actions={[
        { label: 'Fechar', variant: 'secondary', onPress: onClose },
        {
          label: confirming ? 'Confirmando…' : 'Confirmar recebimento',
          icon: 'checkmark-circle-outline',
          onPress: onConfirm,
          disabled: confirming || state.loading,
          loading: confirming,
        },
      ]}
    >
      {state.sale && (
        <Money style={styles.modalAmount} value={Number(state.sale.total_amount)} />
      )}

      {state.loading ? (
        <ScreenLoader message="Carregando QR Code..." />
      ) : state.qr_code_base64 ? (
        <Image
          source={{ uri: `data:image/png;base64,${state.qr_code_base64}` }}
          style={styles.modalQRImage}
          resizeMode="contain"
        />
      ) : (
        <View style={styles.modalQRPlaceholder}>
          <Ionicons name="qr-code-outline" size={64} color={C.textSecondary} />
          <Text style={styles.modalLoadingText}>QR Code indisponível</Text>
        </View>
      )}

      {!!state.qr_code && !state.loading && (
        <TouchableOpacity style={styles.copyRow} onPress={handleCopy} activeOpacity={0.7}>
          <Ionicons name="copy-outline" size={14} color={C.textSecondary} />
          <Text style={styles.copyText} numberOfLines={1} ellipsizeMode="middle">
            {state.qr_code.substring(0, 40)}…
          </Text>
        </TouchableOpacity>
      )}
    </BottomSheet>
  );
}

// ── Screen ────────────────────────────────────────────────────────────────────

function PendingSalesScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const brandingColors = useBrandingColors();

  const headerOpacity = useSharedValue(0);
  const headerScale = useSharedValue(0.94);
  const contentOpacity = useSharedValue(0);
  const contentTranslateY = useSharedValue(24);

  const [cancelTarget, setCancelTarget] = useState<PendingSale | null>(null);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [qrModal, setQrModal] = useState<QRModalState>({
    visible: false,
    sale: null,
    qr_code: '',
    qr_code_base64: '',
    loading: false,
  });

  const { data: sales = [], isLoading, refetch, isRefetching } = useQuery({
    queryKey: ['pdv-pending-sales'],
    queryFn: getPendingSales,
    refetchInterval: 30_000,
  });

  useFocusEffect(useCallback(() => {
    refetch();
    headerOpacity.value = 0;
    headerScale.value = 0.94;
    contentOpacity.value = 0;
    contentTranslateY.value = 24;

    headerOpacity.value = withTiming(1, { duration: 360, easing: Easing.out(Easing.quad) });
    headerScale.value = withSpring(1, { damping: 16, stiffness: 200 });
    contentOpacity.value = withTiming(1, { duration: 320, easing: Easing.out(Easing.quad) });
    contentTranslateY.value = withSpring(0, { damping: 18, stiffness: 200 });
  }, [refetch, contentOpacity, contentTranslateY, headerOpacity, headerScale]));

  const headerAnimatedStyle = useAnimatedStyle(() => ({
    opacity: headerOpacity.value,
    transform: [{ scale: headerScale.value }],
  }));

  const contentAnimatedStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: contentTranslateY.value }],
  }));

  const cancelMutation = useMutation({
    mutationFn: (saleId: number) => cancelOrder(saleId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pdv-pending-sales'] });
      setCancelTarget(null);
    },
  });

  const confirmMutation = useMutation({
    mutationFn: (saleId: number) => confirmManualPayment(saleId),
    onSuccess: (data) => {
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['pdv-pending-sales'] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['grouped-products'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['low-stock'] });
      setConfirmingId(null);
      setQrModal(m => ({ ...m, visible: false }));
      router.push({
        pathname: '/checkout/success',
        params: { sale_number: data.sale_number ?? '' },
      });
    },
    onError: () => {
      haptics.error();
      setConfirmingId(null);
    },
  });

  const handleConfirm = useCallback((sale: PendingSale) => {
    setConfirmingId(sale.id);
    confirmMutation.mutate(sale.id);
  }, [confirmMutation]);

  const handleCancel = useCallback((sale: PendingSale) => {
    setCancelTarget(sale);
  }, []);

  const handleOpenQR = useCallback(async (sale: PendingSale) => {
    setQrModal({ visible: true, sale, qr_code: '', qr_code_base64: '', loading: true });
    try {
      const pix = await generatePixPayment(sale.id);
      setQrModal(m => ({
        ...m,
        qr_code: pix.qr_code,
        qr_code_base64: pix.qr_code_base64,
        loading: false,
      }));
    } catch {
      haptics.error();
      setQrModal(m => ({ ...m, loading: false }));
    }
  }, []);

  const handleQRConfirm = useCallback(() => {
    if (!qrModal.sale) return;
    setConfirmingId(qrModal.sale.id);
    confirmMutation.mutate(qrModal.sale.id);
  }, [qrModal.sale, confirmMutation]);

  return (
    <View style={styles.container}>
      <Animated.View style={headerAnimatedStyle}>
        <PageHeader
          title="Pagamentos Pendentes"
          subtitle={sales.length > 0 ? `${sales.length} aguardando` : undefined}
          showBackButton
          rightActions={FEATURES.maquininhas ? [
            {
              icon: 'settings-outline',
              onPress: () => router.push('/(tabs)/pdv/terminals' as any),
            },
          ] : []}
        />
      </Animated.View>

      <Animated.View style={[styles.listWrapper, contentAnimatedStyle]}>
        <FlatList
          data={sales}
          keyExtractor={(item) => String(item.id)}
          contentContainerStyle={[styles.list, sales.length === 0 && styles.listEmpty]}
          ListEmptyComponent={isLoading ? null : <EmptyPending />}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl refreshing={isRefetching} onRefresh={refetch} tintColor={brandingColors.primary} />
          }
          renderItem={({ item }) => (
            <PendingCard
              sale={item}
              onConfirm={handleConfirm}
              onOpenQR={handleOpenQR}
              onCancel={handleCancel}
              confirming={confirmingId === item.id}
              cancelling={cancelMutation.isPending && cancelTarget?.id === item.id}
              brandingColors={brandingColors}
            />
          )}
        />
      </Animated.View>

      <QRModal
        state={qrModal}
        onConfirm={handleQRConfirm}
        onClose={() => setQrModal(m => ({ ...m, visible: false }))}
        confirming={!!(qrModal.sale && confirmingId === qrModal.sale.id)}
        brandingColors={brandingColors}
      />

      <ConfirmDialog
        visible={!!cancelTarget}
        title="Cancelar pagamento"
        message={`Deseja cancelar o pagamento da venda #${cancelTarget?.sale_number}? A venda será cancelada e o estoque revertido.`}
        confirmText="Cancelar pagamento"
        cancelText="Manter"
        type="danger"
        icon="close-circle-outline"
        loading={cancelMutation.isPending}
        onConfirm={() => cancelTarget && cancelMutation.mutate(cancelTarget.id)}
        onCancel={() => setCancelTarget(null)}
      />
    </View>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: C.backgroundSecondary,
  },
  listWrapper: {
    flex: 1,
  },
  list: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.xxl,
    gap: theme.spacing.sm,
  },
  listEmpty: {
    flex: 1,
  },

  // ── Card ──
  card: {
    backgroundColor: C.card,
    borderRadius: theme.borderRadius.xl,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
    borderWidth: 1,
    borderColor: C.border,
    ...theme.shadows.sm,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  methodBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 99,
  },
  methodText: {
    fontSize: 12,
    fontWeight: '600',
  },
  timeText: {
    fontSize: 12,
    color: C.textSecondary,
  },
  cardBody: {
    gap: 2,
  },
  amount: {
    fontSize: 22,
    fontWeight: '700',
    color: C.text,
  },
  saleNumber: {
    fontSize: 13,
    color: C.textSecondary,
  },
  customer: {
    fontSize: 13,
    color: C.textSecondary,
    marginTop: 2,
  },

  // ── Botões ──
  actions: {
    flexDirection: 'row',
    gap: 8,
  },
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingVertical: 10,
    borderRadius: theme.borderRadius.lg,
  },
  btnPrimary: {
    backgroundColor: C.primary,
  },
  btnDanger: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.error,
  },
  btnOutlined: {
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.border,
    flexGrow: 0, flexShrink: 0, flexBasis: 'auto',   // `flex: 0` na web deixa o botão com largura 0
    paddingHorizontal: 14,
  },
  btnOutlinedText: {
    fontSize: 13,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.5,
  },
  btnPrimaryText: {
    color: Colors.light.white,
    fontSize: 13,
    fontWeight: '600',
  },
  btnDangerText: {
    color: C.error,
    fontSize: 13,
    fontWeight: '600',
  },

  // ── Empty ──
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingBottom: 40,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: C.text,
    marginTop: 8,
  },
  emptySub: {
    fontSize: 13,
    color: C.textSecondary,
  },

  // ── QR Modal ──
  modalAmount: {
    fontSize: 30,
    fontWeight: '800',
    color: C.text,
    letterSpacing: -0.5,
  },
  modalQRImage: {
    width: 220,
    height: 220, // altura-fixa-ok: o QR code é um quadrado de tamanho fixo
    marginVertical: theme.spacing.sm,
  },
  modalQRPlaceholder: {
    width: 220,
    height: 220, // altura-fixa-ok: espaço do QR code é um quadrado de tamanho fixo
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: C.backgroundSecondary,
    borderRadius: 12,
    gap: 12,
    marginVertical: theme.spacing.sm,
  },
  modalLoadingText: {
    fontSize: 13,
    color: C.textSecondary,
  },
  copyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: C.backgroundSecondary,
    borderRadius: theme.borderRadius.lg,
    width: '100%',
  },
  copyText: {
    flex: 1,
    fontSize: 12,
    color: C.textSecondary,
  },
});

export default function PendingSalesScreenGate() {
  return (
    <FeatureGate feature={["pixIntegrado","maquininhas"]}>
      <PendingSalesScreen />
    </FeatureGate>
  );
}
