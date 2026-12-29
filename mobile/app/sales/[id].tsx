import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  View,
  StyleSheet,
  ScrollView,
  Text,
  TouchableOpacity,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRef, useState, useCallback, useEffect } from 'react';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import PageHeader from '@/components/layout/PageHeader';
import useBackToList from '@/hooks/useBackToList';
import { getSaleById, getSaleBySaleNumber, assignSaleCustomer } from '@/services/saleService';
import CustomerSelectionModal from '@/components/sale/CustomerSelectionModal';
import { isManagerRole } from '@/utils/roles';
import { checkReturnEligibility, getReturnHistory } from '@/services/returnService';
import { confirmManualPayment, cancelOrder } from '@/services/pdvService';
import { itemsDiscountOf } from '@/utils/itemDiscount';
import { formatCurrency, formatDateTime, formatPercent } from '@/utils/format';
import type { SaleReturn } from '@/services/returnService';
import { Colors, REFUNDED_COLOR, VALUE_COLORS, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useAuthStore } from '@/store/authStore';
import { normalizeRole } from '@/utils/roles';
import { haptics } from '@/utils/haptics';
import SaleReceipt from '@/components/receipt/SaleReceipt';
import ReceiptActions from '@/components/receipt/ReceiptActions';
import ReturnModal from '@/components/sale/ReturnModal';
import AppButton from '@/components/ui/AppButton';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import type { SaleWithDetails } from '@/types';

import { Money } from '@/components/ui/PriceDisplay';
import { useDesktopContentStyle, useDesktopFooterStyle } from '@/hooks/useLayout';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { exchangeAccount, exchangeCreditOnSale, legacyExchangeCredit } from '@/utils/exchangeView';
import { parseApiError } from '@/utils/apiError';
/**
 * Aviso "Troca da venda X" da venda criada pela troca: fechado mostra a linha; aberto mostra o que voltou, o que a cliente levou,
 * a diferença e o link da venda original (mesmo bloco da tela da venda original).
 */
function ExchangeOriginCard({ sale, number, onOpenSale }: { sale: SaleWithDetails; number: string; onOpenSale: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  const canReturn = useAuthStore((s) => normalizeRole(s.user?.role) !== 'cashier');
  const { data: origin, isLoading: loadingOrigin, isError } = useQuery<SaleWithDetails>({
    queryKey: ['sale-by-number', number], queryFn: () => getSaleBySaleNumber(number), enabled: open,
  });
  const { data: rets = [], isLoading: loadingRets } = useQuery<SaleReturn[]>({
    queryKey: ['sale-returns', origin?.id], queryFn: () => getReturnHistory(origin!.id), enabled: open && !!origin?.id && canReturn,
  });
  const ret = rets.find((r) => r.exchange_sale_id === sale.id);
  return (
    <View style={styles.notesCard}>
      <View style={{ flex: 1 }}>
        <TouchableOpacity onPress={() => setOpen((v) => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
          accessibilityRole="button" accessibilityState={{ expanded: open }} testID="troca-origem-toggle">
          <Ionicons name="swap-horizontal-outline" size={16} color={Colors.light.info} />
          <Text style={[styles.notesText, { flex: 1 }]}>{`Troca da venda ${number}`}</Text>
          <Text style={styles.exchangeLinkText}>{open ? 'Ocultar' : 'Ver detalhes'}</Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.light.info} />
        </TouchableOpacity>
        {open && (
          <View style={{ marginTop: 12 }}>
            {(loadingOrigin || loadingRets) && <Text style={styles.returnItemQty}>Carregando a troca...</Text>}
            {isError && <Text style={styles.returnItemQty}>Não consegui abrir a venda original.</Text>}
            {!!ret && <ReturnBlock ret={ret} onOpenSale={onOpenSale} hideExchangeLink />}
            {!!origin && !loadingRets && !ret && <Text style={styles.returnItemQty}>Não achei o registro da troca nesta venda.</Text>}
            {!!origin && (
              <TouchableOpacity onPress={() => onOpenSale(origin.id)} style={styles.exchangeLink} accessibilityRole="link">
                <Text style={styles.exchangeLinkText}>{`Ver a venda original ${number}`}</Text>
                <Ionicons name="chevron-forward" size={14} color={Colors.light.info} />
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>
    </View>
  );
}

const statusMap: Record<string, { label: string; color: string; solid?: boolean; icon: keyof typeof Ionicons.glyphMap }> = {
  pending:            { label: 'Pendente',     color: Colors.light.warning, icon: 'time-outline' },
  completed:          { label: 'Concluída',    color: VALUE_COLORS.positive, solid: true, icon: 'checkmark-circle' },
  cancelled:          { label: 'Cancelada',    color: VALUE_COLORS.negative, icon: 'close-circle' },
  partially_refunded: { label: 'Dev. Parcial', color: Colors.light.warning, icon: 'refresh-circle' },
  refunded:           { label: 'Devolvida',    color: REFUNDED_COLOR, solid: true, icon: 'arrow-undo-circle' },
};

const paymentLabel: Record<string, string> = {
  cash: 'Dinheiro',
  credit_card: 'Crédito',
  debit_card: 'Débito',
  pix: 'Pix',
  bank_transfer: 'Transferência',
  installments: 'Parcelado',
  on_account: 'Crediário',
  loyalty_points: 'Pontos de Fidelidade',
  voucher: 'Vale-compras',
};

const settlementName: Record<string, string> = { cash: 'dinheiro', pix: 'PIX', debit_card: 'débito', credit_card: 'crédito', on_account: 'crediário' };

/**
 * Uma devolução ou troca da venda. Troca mostra o que voltou, o que a cliente levou (a peça nova da venda da troca, com link),
 * e a diferença: quanto ela pagou na hora ou quanto a loja devolveu. Devolução comum mostra o reembolso.
 */
function ReturnBlock({ ret, onOpenSale, hideExchangeLink }: { ret: SaleReturn; onOpenSale: (id: number) => void; hideExchangeLink?: boolean }) {
  const isExchange = !!ret.exchange_sale_id;
  const { data: exchange, isLoading } = useQuery<SaleWithDetails>({
    queryKey: ['sale', ret.exchange_sale_id],
    queryFn: () => getSaleById(ret.exchange_sale_id as number),
    enabled: isExchange,
  });
  const net = Number(ret.net_amount ?? 0);
  const how = ret.settlement_method ? settlementName[ret.settlement_method] ?? ret.settlement_method : '';
  // Conta da troca: o que voltou abate primeiro as parcelas desta venda; só o que sobrar é crédito nas peças novas.
  // A linha de crédito só aparece se a conta fecha no centavo com o total da venda da troca (nunca uma conta que não bate).
  const abated = Number(ret.receivable_abated ?? 0);
  const acc = exchange ? exchangeAccount(ret, Number(exchange.total_amount)) : null;
  return (
    <View>
      <View style={styles.returnMeta}>
        <View style={styles.returnHead}>
          <Text style={styles.returnNumber}>{ret.return_number}</Text>
          {isExchange && (
            <View style={styles.exchangeBadge}><Text style={styles.exchangeBadgeText}>Troca</Text></View>
          )}
        </View>
        <Text style={styles.returnDate}>{formatDateTime(ret.created_at)}</Text>
      </View>
      {isExchange && <Text style={styles.returnGroupLabel}>Voltou</Text>}
      {ret.items.map((item, idx) => (
        <View key={idx} style={styles.returnItem}>
          <Text style={styles.returnItemName} numberOfLines={1}>{item.product_name}</Text>
          <Text style={styles.returnItemQty}>×{item.quantity_returned}</Text>
          <Text style={styles.returnItemVal}>{formatCurrency(item.refund_amount)}</Text>
        </View>
      ))}
      {isExchange && abated > 0.005 && (
        <View style={styles.returnItem} testID="troca-abatido">
          <Text style={[styles.returnItemName, { flex: 1 }]}>Abatido das parcelas desta venda</Text>
          <Text style={styles.returnItemVal}>{formatCurrency(abated)}</Text>
        </View>
      )}
      {isExchange ? (
        <>
          <Text style={styles.returnGroupLabel}>Levou</Text>
          {isLoading && <Text style={styles.returnItemQty}>Carregando a peça nova...</Text>}
          {(exchange?.items ?? []).map((it) => (
            <View key={it.id} style={styles.returnItem} testID={`troca-levou-${it.id}`}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.returnItemName} numberOfLines={1}>{it.product?.name || `Produto ${it.product_id}`}</Text>
                {(!!it.variant_code || !!it.variant_label) && (
                  <Text style={styles.returnItemQty}>{[it.variant_code, it.variant_label].filter(Boolean).join(' · ')}</Text>
                )}
              </View>
              <Text style={styles.returnItemQty}>×{it.quantity}</Text>
              <Text style={[styles.returnItemVal, { color: Colors.light.successDark }]}>{formatCurrency(Number(it.subtotal))}</Text>
            </View>
          ))}
          {!!acc && acc.closes && acc.credit > 0.005 && (
            <View style={styles.returnItem} testID="troca-credito">
              <Text style={[styles.returnItemName, { flex: 1 }]}>Menos o crédito do que voltou</Text>
              <Text style={styles.returnItemVal}>−{formatCurrency(acc.credit)}</Text>
            </View>
          )}
          <View style={styles.returnTotal}>
            <Text style={styles.returnTotalLabel}>{abated > 0.005 && net > 0.005 ? 'Peças novas' : 'Diferença'}</Text>
            <Text style={[styles.returnTotalValue, { color: net > 0.005 ? Colors.light.successDark : Colors.light.textSecondary }]} testID="troca-diferenca">
              {net > 0.005 ? (ret.settlement_method === 'on_account' ? `Ficou no crediário: ${formatCurrency(net)}` : `Cliente pagou ${formatCurrency(net)}${how ? ` (${how})` : ''}`)
                : net < -0.005 ? `Loja devolveu ${formatCurrency(-net)}${how ? ` (${how})` : ''}` : 'Sem diferença a pagar'}
            </Text>
          </View>
          {!hideExchangeLink && (
            <TouchableOpacity onPress={() => onOpenSale(ret.exchange_sale_id as number)} style={styles.exchangeLink} accessibilityRole="link">
              <Text style={styles.exchangeLinkText}>{`Ver a venda da troca${ret.exchange_sale_number ? ` ${ret.exchange_sale_number}` : ''}`}</Text>
              <Ionicons name="chevron-forward" size={14} color={Colors.light.info} />
            </TouchableOpacity>
          )}
        </>
      ) : (
        <View style={styles.returnTotal}>
          <Text style={styles.returnTotalLabel}>Reembolso</Text>
          <Text style={styles.returnTotalValue}>{formatCurrency(ret.total_refund)}</Text>
        </View>
      )}
      {!!ret.reason && <Text style={styles.returnReason}>Motivo: {ret.reason}</Text>}
    </View>
  );
}

const paymentIcon: Record<string, string> = {
  cash: 'cash',
  credit_card: 'card',
  debit_card: 'card',
  pix: 'qr-code-outline',
  bank_transfer: 'swap-horizontal',
  on_account: 'book-outline',
  installments: 'card',
  loyalty_points: 'star-outline',
  voucher: 'gift-outline',
};

export default function SaleDetailsScreen() {
  const desktopContent = useDesktopContentStyle();
  const desktopFooter = useDesktopFooterStyle(16);
  const { id } = useLocalSearchParams<{ id: string }>();
  const saleId = Number(id);
  const { goBack } = useBackToList('/(tabs)/sales');
  const router = useRouter();
  const queryClient = useQueryClient();
  const receiptRef = useRef<View>(null);
  const { user } = useAuthStore();
  const isAdmin = String(user?.role ?? '').toLowerCase() === 'admin';
  const canReturn = normalizeRole(user?.role) !== 'cashier';      // troca e devolução: vendedor para cima (o servidor recusa o caixa)
  const brandingColors = useBrandingColors();
  const [returnModalVisible, setReturnModalVisible] = useState(false);
  const [correctionMode, setCorrectionMode] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [customerPickerOpen, setCustomerPickerOpen] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const animated = useRef(false);

  // ── Animação de entrada ──
  const headerOpacity  = useSharedValue(0);
  const headerScale    = useSharedValue(0.94);
  const contentOpacity = useSharedValue(0);
  const contentTransY  = useSharedValue(24);

  const { data: sale, isLoading, isError, refetch } = useQuery<SaleWithDetails>({
    queryKey: ['sale', saleId],
    queryFn: () => getSaleById(saleId),
  });

  const { data: returns = [], refetch: refetchReturns } = useQuery<SaleReturn[]>({
    queryKey: ['returns', saleId],
    queryFn: () => getReturnHistory(saleId),
    enabled: !!saleId && canReturn,
  });

  // Prazo de troca é o da loja (Mais > Prazo de troca e devolução), não 7 dias fixos
  const { data: eligibility, refetch: refetchEligibility } = useQuery({
    queryKey: ['return-eligibility', saleId],
    queryFn: () => checkReturnEligibility(saleId),
    enabled: !!saleId && canReturn,
    retry: false,
  });

  // Dispara animação de entrada quando dados carregam
  const animateIn = useCallback(() => {
    headerOpacity.value  = 0;
    headerScale.value    = 0.94;
    contentOpacity.value = 0;
    contentTransY.value  = 24;
    headerOpacity.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.quad) });
    headerScale.value   = withSpring(1, { damping: 16, stiffness: 200 });
    const t = setTimeout(() => {
      contentOpacity.value = withTiming(1, { duration: 340 });
      contentTransY.value  = withSpring(0, { damping: 18, stiffness: 200 });
    }, 140);
    return t;
  }, []);

  const headerAnimStyle  = useAnimatedStyle(() => ({
    opacity: headerOpacity.value,
    transform: [{ scale: headerScale.value }],
  }));
  const contentAnimStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: contentTransY.value }],
  }));

  // Dispara animação uma vez quando dados chegam — fora do render para não gerar warning do Reanimated
  useEffect(() => {
    if (sale && !animated.current) {
      animated.current = true;
      const t = animateIn();
      return () => clearTimeout(t);
    }
  }, [sale, animateIn]);

  const handleReturnSuccess = useCallback(() => {
    refetch();
    refetchReturns();
    refetchEligibility();
    // estoque, início, relatórios e cliente mudaram junto
    queryClient.invalidateQueries();
  }, [refetch, refetchReturns, refetchEligibility, queryClient]);

  const handleShareReceipt = async () => {
    if (!sale || !receiptRef.current) return;
    try {
      const uri = await captureRef(receiptRef, { format: 'png', quality: 1 });
      const isAvailable = await Sharing.isAvailableAsync();
      if (!isAvailable) {
        setShareError('Compartilhamento não disponível neste dispositivo');
        return;
      }
      await Sharing.shareAsync(uri, {
        mimeType: 'image/png',
        dialogTitle: `Recibo - ${sale.sale_number}`,
      });
    } catch {
      setShareError('Não foi possível compartilhar o recibo');
    }
  };

  const handleConfirmPayment = async () => {
    haptics.medium();
    setConfirming(true);
    try {
      const result = await confirmManualPayment(saleId);
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['sale', saleId] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['pdv-pending-sales'] });
      queryClient.invalidateQueries({ queryKey: ['grouped-products'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['low-stock'] });
      router.replace({
        pathname: '/checkout/success',
        params: { sale_number: result.sale_number ?? sale?.sale_number ?? '' },
      });
    } catch (err: any) {
      haptics.error();
      setActionError(parseApiError(err));
    } finally {
      setConfirming(false);
    }
  };

  // Venda concluída e sem cliente: administrador ou gerente pode atribuir o cliente depois
  const canAssignCustomer = !!sale && !sale.customer_id && String(sale.status).toLowerCase() === 'completed' && isManagerRole(user?.role);

  const handleAssignCustomer = async (customerId: number) => {
    setCustomerPickerOpen(false);
    setAssigning(true);
    try {
      await assignSaleCustomer(saleId, customerId);
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['sale', saleId] });
      queryClient.invalidateQueries({ queryKey: ['sale-receipt', saleId] });   // o cartão do comprovante dizia "Venda sem cliente" até recarregar
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      refetch();
    } catch (err: any) {
      haptics.error();
      setActionError(parseApiError(err));
    } finally {
      setAssigning(false);
    }
  };

  const handleCancelSale = async () => {
    setShowCancelDialog(false);
    haptics.medium();
    setCancelling(true);
    try {
      await cancelOrder(saleId);
      haptics.success();
      queryClient.invalidateQueries({ queryKey: ['sale', saleId] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['pdv-pending-sales'] });
      refetch();
    } catch (err: any) {
      haptics.error();
      setActionError(parseApiError(err));
    } finally {
      setCancelling(false);
    }
  };

  if (isLoading) {
    return (
      <View style={styles.container}>
        <PageHeader title="Venda" showBackButton onBack={goBack} />
        <ScreenLoader message="Carregando venda..." />
      </View>
    );
  }

  if (isError || !sale) {
    return (
      <View style={styles.container}>
        <PageHeader title="Venda" showBackButton onBack={goBack} />
        <View style={styles.centerContainer}>
          <Ionicons name="alert-circle-outline" size={64} color={Colors.light.textTertiary} />
          <Text style={styles.errorTitle}>Erro ao carregar venda</Text>
          <Text style={styles.errorSubtitle}>Toque para tentar novamente</Text>
          <AppButton
            variant="primary"
            size="lg"
            icon="refresh-outline"
            label="Tentar novamente"
            onPress={() => refetch()}
            style={styles.retryButton}
          />
        </View>
      </View>
    );
  }

  const statusStyle = statusMap[sale.status] || statusMap.pending;
  // Venda criada por troca: parte do total foi crédito do que voltou (não foi paga nem foi para o crediário).
  // Venda original com troca antiga (feita antes de a troca abater as parcelas): explica o valor que ainda está dentro das parcelas.
  const exchangeCredit = /^Troca da venda /.test(sale.notes ?? '')
    ? exchangeCreditOnSale(Number(sale.total_amount), sale.payments.map((p) => ({ amount: Number(p.amount) }))) : 0;
  const legacyCredit = legacyExchangeCredit(returns, sale.fiado_status);
  const formattedDateTime = formatDateTime(sale.created_at);
  const [datePart, timePart] = formattedDateTime.split(' ');
  // Título curto, como nas demais telas de detalhe: o número completo fica no cartão do total
  const shortSaleCode = sale.sale_number.split('-').pop() || sale.sale_number;
  const hasDiscount = Number(sale.discount_amount) > 0;
  // desconto dado em cada peça (o `discount_amount` da venda é só o da venda toda)
  const itemsDiscount = itemsDiscountOf(sale.items as any);
  const hasTax = Number(sale.tax_amount) > 0;
  // Vale-compras: o que foi pago em vale, e o que ainda conta depois de devolução (o servidor abate na proporção)
  const voucherPaid = sale.payments.filter((p) => String(p.method) === 'voucher').reduce((s, p) => s + Number(p.amount), 0);
  const hasVoucher = !!sale.voucher_amount && sale.voucher_amount > 0 && sale.profit_after_voucher != null;
  const voucherShrunk = hasVoucher && Number(sale.voucher_amount) + 0.005 < voucherPaid;

  const returnDays = eligibility?.max_return_days;
  const isWithinReturnWindow = !!eligibility && eligibility.days_since_sale <= eligibility.max_return_days;



  return (
    <View style={styles.container}>
      <Animated.View style={headerAnimStyle}>
        <PageHeader
          title={`Venda #${shortSaleCode}`}
          subtitle={`${datePart} · ${timePart}`}
          showBackButton
          onBack={goBack}
          rightActions={[{ icon: 'share-outline', onPress: handleShareReceipt }]}
        />
      </Animated.View>

      <Animated.ScrollView
        contentContainerStyle={[styles.scrollContent, sale.status === 'pending' && styles.scrollContentPending, desktopContent]}
        style={contentAnimStyle}
      >

        {/* ── HERO: Total + Formas de pagamento ─────────────────── */}
        <LinearGradient
          colors={brandingColors.gradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.heroCard}
        >
          <View style={[styles.statusBadge, styles.heroStatus, { backgroundColor: statusStyle.solid ? statusStyle.color : Colors.light.white }]}>
            <Ionicons name={statusStyle.icon} size={13} color={statusStyle.solid ? Colors.light.white : statusStyle.color} />
            <Text style={[styles.statusText, { color: statusStyle.solid ? Colors.light.white : statusStyle.color }]}>{statusStyle.label}</Text>
          </View>
          <Text style={styles.heroLabel}>TOTAL DA VENDA</Text>
          <Money style={styles.heroAmount} value={Number(sale.total_amount)} />
          <Text style={styles.heroItems}>
            {sale.items.length} {sale.items.length === 1 ? 'produto' : 'produtos'}
          </Text>
          <Text style={styles.heroNumber} selectable>{sale.sale_number}</Text>

        </LinearGradient>

        {/* ── FORMAS DE PAGAMENTO ────────────────────────────────── */}
        {sale.payments.length > 0 && (
          <View style={styles.card}>
            <View style={styles.sectionHeader}>
              <Ionicons name="wallet-outline" size={17} color={brandingColors.primary} />
              <Text style={styles.sectionTitle}>
                {sale.payments.length === 1 ? 'Pagamento' : 'Pagamentos'}
              </Text>
            </View>
            {sale.payments.map((p, i) => (
              <View key={p.id}>
                {i > 0 && <View style={styles.itemDivider} />}
                <View style={styles.paymentRow}>
                  <View style={styles.paymentIconWrap}>
                    <Ionicons name={(paymentIcon[p.method] ?? 'cash') as any} size={18} color={brandingColors.primary} />
                  </View>
                  <View style={styles.paymentMethodInfo}>
                    <Text style={styles.paymentMethodLabel}>{paymentLabel[p.method] || p.method}</Text>
                    {p.method === 'credit_card' && (p.installments ?? 1) > 1 && (
                      <Text style={styles.paymentInstallments}>
                        {p.installments}x de {formatCurrency(p.amount / (p.installments ?? 1))}
                      </Text>
                    )}
                    {p.method === 'credit_card' && (p.installments ?? 1) === 1 && (
                      <Text style={styles.paymentInstallments}>À vista</Text>
                    )}
                    {String(p.method) === 'voucher' && (
                      <>
                        {!!String(p.payment_reference ?? '').trim() && (
                          <Text style={styles.paymentInstallments} testID="vale-motivo">
                            {`Motivo: ${String(p.payment_reference).trim()}`}
                          </Text>
                        )}
                        <Text style={styles.paymentInstallments}>Não entrou dinheiro: foi um valor dado pela loja</Text>
                      </>
                    )}
                    {p.method === 'on_account' && !!sale.fiado_status && (
                      <Text
                        style={[styles.paymentInstallments, { fontWeight: '700', color: sale.fiado_status === 'paid' ? Colors.light.successDark : sale.fiado_status === 'overdue' ? Colors.light.error : Colors.light.textSecondary }]}
                        testID="fiado-estado"
                      >
                        {sale.fiado_status === 'paid' ? 'Crediário pago, já recebido'
                          : `${sale.fiado_status === 'overdue' ? 'Vencido' : 'Em aberto'}: falta receber ${formatCurrency(Number(sale.fiado_outstanding) || 0)}`}
                      </Text>
                    )}
                    {p.method === 'on_account' && legacyCredit > 0.005 && (
                      <Text style={styles.paymentInstallments} testID="troca-antiga-aviso">
                        {`Dentro disso, ${formatCurrency(legacyCredit)} é da peça trocada: já foi usado como crédito na venda da troca.`}
                      </Text>
                    )}
                  </View>
                  {/* vale não é dinheiro que entrou: valor neutro, não verde */}
                  <Text style={[styles.paymentMethodAmount, String(p.method) === 'voucher' && { color: Colors.light.text }]}>{formatCurrency(p.amount)}</Text>
                </View>
              </View>
            ))}
            {exchangeCredit > 0.005 && (
              <View>
                <View style={styles.itemDivider} />
                <View style={styles.paymentRow} testID="troca-credito-na-venda">
                  <View style={styles.paymentIconWrap}>
                    <Ionicons name="swap-horizontal-outline" size={18} color={brandingColors.primary} />
                  </View>
                  <View style={styles.paymentMethodInfo}>
                    <Text style={styles.paymentMethodLabel}>Crédito do que voltou</Text>
                    <Text style={styles.paymentInstallments}>Valor da peça devolvida, já descontado</Text>
                  </View>
                  <Text style={styles.paymentMethodAmount}>{formatCurrency(exchangeCredit)}</Text>
                </View>
              </View>
            )}
          </View>
        )}

        {/* ── RENTABILIDADE (FIFO) — só exibe quando disponível ── */}
        {sale.total_profit != null && (
          <View style={styles.profitCard}>
            <View style={styles.profitHead}>
              <Ionicons name="trending-up" size={16} color={VALUE_COLORS.positive} />
              <Text style={styles.profitTitle}>Rentabilidade</Text>
            </View>
            {hasVoucher && <Text style={styles.profitCaption}>Antes do vale</Text>}
            <View style={styles.profitCol}>
              <Text style={styles.profitLbl}>Custo</Text>
              <Text style={[styles.profitVal, { color: VALUE_COLORS.negative }]} numberOfLines={1}>{formatCurrency(Number(sale.total_cost || 0))}</Text>
            </View>
            <View style={styles.profitSep} />
            <View style={styles.profitCol}>
              <Text style={styles.profitLbl}>Lucro</Text>
              <Text style={[styles.profitVal, { color: (sale.total_profit ?? 0) >= 0 ? VALUE_COLORS.positive : VALUE_COLORS.negative }]} numberOfLines={1}>
                {formatCurrency(Number(sale.total_profit ?? 0))}
              </Text>
            </View>
            <View style={styles.profitSep} />
            <View style={styles.profitCol}>
              <Text style={styles.profitLbl}>Margem</Text>
              <Text style={[styles.profitVal, { color: (sale.profit_margin_percent ?? 0) >= 0 ? VALUE_COLORS.positive : VALUE_COLORS.negative }]}>
                {formatPercent((sale.profit_margin_percent ?? 0), 1)}
              </Text>
            </View>
            {/* Vale-compras: a loja não cobrou esse valor, então ele abate o lucro (a mesma conta do Resultado do mês) */}
            {hasVoucher && (
              <View style={styles.profitVoucher} testID="sale-profit-voucher">
                <View style={styles.profitVoucherRow}>
                  <Text style={styles.profitVoucherLbl}>Vale-compras (não cobrado)</Text>
                  <Text style={[styles.profitVal, { color: VALUE_COLORS.negative }]} numberOfLines={1}>{`−${formatCurrency(Number(sale.voucher_amount))}`}</Text>
                </View>
                {voucherShrunk && (
                  <Text style={styles.profitVoucherSub}>Depois da devolução o vale conta só a parte da venda que ficou.</Text>
                )}
                <View style={styles.profitVoucherRow}>
                  <Text style={[styles.profitVoucherLbl, { fontWeight: '700', color: Colors.light.text }]}>Lucro depois do vale</Text>
                  <Text style={[styles.profitVal, { color: Number(sale.profit_after_voucher) > 0 ? VALUE_COLORS.positive : Number(sale.profit_after_voucher) < 0 ? VALUE_COLORS.negative : Colors.light.textSecondary }]} numberOfLines={1}>
                    {formatCurrency(Number(sale.profit_after_voucher))}
                  </Text>
                </View>
                {sale.profit_margin_after_voucher_percent != null && (
                  <Text style={styles.profitVoucherSub} testID="sale-margin-after-voucher">
                    {`${formatPercent(Number(sale.profit_margin_after_voucher_percent), 1)} do que a venda rendeu`}
                  </Text>
                )}
              </View>
            )}
          </View>
        )}

        {/* ── ITENS + TOTAIS (card unificado) ──────────────────── */}
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Ionicons name="list-outline" size={17} color={brandingColors.primary} />
            <Text style={styles.sectionTitle}>
              Itens ({sale.items.length})
            </Text>
          </View>

          {sale.items.map((item, index) => {
            const itemSubtotal = Number(item.subtotal);
            const saleSubtotal = Number(sale.subtotal);
            const saleDiscount = Number(sale.discount_amount);
            // parte do desconto geral desta peça: a gravada pela venda (mesmo lucro em todas) ou, em venda antiga, pelo valor
            const storedShare = (item as any).sale_discount_share;
            const discountShare = storedShare != null
              ? Number(storedShare)
              : hasDiscount && saleSubtotal > 0
                ? saleDiscount * (itemSubtotal / saleSubtotal)
                : 0;
            const effectiveSubtotal = itemSubtotal - discountShare;
            const lineDiscount = Number((item as any).discount_amount ?? 0);
            const grossLine = Number(item.unit_price) * item.quantity;
            const hasMargin = item.margin_percent != null;

            return (
              <View key={item.id}>
                {index > 0 && <View style={styles.itemDivider} />}
                <View style={styles.itemRow}>
                  <View style={styles.itemLeft}>
                    <Text style={styles.itemName} numberOfLines={2}>
                      {item.product?.name || `Produto ${item.product_id}`}
                    </Text>
                    {(!!item.variant_code || !!item.variant_label) && (
                      <Text style={styles.itemVariant}>
                        {item.variant_code ? <Text style={styles.itemCode}>{item.variant_code}</Text> : null}
                        {item.variant_code && item.variant_label ? ' · ' : ''}
                        {item.variant_label || ''}
                      </Text>
                    )}
                    <Text style={styles.itemQtyPrice}>
                      {item.quantity} × {formatCurrency(item.unit_price)}
                    </Text>
                    {/* custo de cada peça (só quem pode ver custo: para vendedor e caixa o servidor manda nulo) */}
                    {item.unit_cost != null && (
                      <Text style={styles.itemQtyPrice} testID={`item-custo-${item.id}`}>
                        custo {formatCurrency(Number(item.unit_cost))} {item.quantity > 1 ? 'por peça' : 'a peça'}
                      </Text>
                    )}
                    {lineDiscount > 0 && (
                      <Text style={[styles.itemQtyPrice, { color: Colors.light.successDark }]}>
                        desconto de {formatCurrency(lineDiscount)} na peça
                      </Text>
                    )}
                    {(item.quantity_returned ?? 0) > 0 && (
                      <Text style={[styles.itemQtyPrice, { color: VALUE_COLORS.negative }]}>
                        devolveu {item.quantity_returned} {item.quantity_returned === 1 ? 'peça' : 'peças'}
                      </Text>
                    )}
                  </View>
                  <View style={styles.itemRight}>
                    {(discountShare > 0 || lineDiscount > 0) && (
                      <Text style={styles.itemStrike}>{formatCurrency(grossLine)}</Text>
                    )}
                    <Text style={styles.itemSubtotal}>
                      {formatCurrency(effectiveSubtotal)}
                    </Text>
                    {hasMargin && (
                      <View style={[
                        styles.marginBadge,
                        { backgroundColor: (item.margin_percent ?? 0) >= 30 ? Colors.light.successSoft : Colors.light.warningLight },
                      ]}>
                        <Text style={[
                          styles.marginBadgeText,
                          { color: (item.margin_percent ?? 0) >= 30 ? Colors.light.successDark : Colors.light.warningDark },
                        ]}>
                          {`Lucro ${formatCurrency(item.profit ?? 0)} · ${formatPercent((item.margin_percent ?? 0), 0)}`}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              </View>
            );
          })}

          {/* Rodapé de totais — única fonte de verdade */}
          <View style={styles.totalsFooter}>
            {(hasDiscount || hasTax || itemsDiscount > 0) && (
              <View style={styles.totalLine}>
                <Text style={styles.totalLineLabel}>{itemsDiscount > 0 ? 'Valor das peças' : 'Subtotal'}</Text>
                <Text style={styles.totalLineValue}>{formatCurrency(Number(sale.subtotal) + itemsDiscount)}</Text>
              </View>
            )}
            {itemsDiscount > 0 && (
              <View style={styles.totalLine}>
                <Text style={[styles.totalLineLabel, { color: Colors.light.warningDark }]}>Descontos nas peças</Text>
                <Text style={[styles.totalLineValue, { color: Colors.light.warningDark }]}>-{formatCurrency(itemsDiscount)}</Text>
              </View>
            )}
            {hasDiscount && (
              <View style={styles.totalLine}>
                <Text style={[styles.totalLineLabel, { color: Colors.light.warningDark }]}>{itemsDiscount > 0 ? 'Desconto geral' : 'Desconto'}</Text>
                <Text style={[styles.totalLineValue, { color: Colors.light.warningDark }]}>
                  -{formatCurrency(sale.discount_amount)}
                </Text>
              </View>
            )}
            {hasTax && (
              <View style={styles.totalLine}>
                <Text style={styles.totalLineLabel}>Impostos</Text>
                <Text style={styles.totalLineValue}>{formatCurrency(sale.tax_amount)}</Text>
              </View>
            )}
            <View style={styles.grandTotalLine}>
              <Text style={styles.grandTotalLabel}>TOTAL</Text>
              <Money style={styles.grandTotalValue} value={Number(sale.total_amount)} />
            </View>
          </View>
        </View>

        {/* ── CLIENTE & VENDEDOR ────────────────────────────────── */}
        {(sale.customer_id || sale.seller_name || sale.seller_id || canAssignCustomer) && (
          <View style={styles.card}>
            <View style={styles.sectionHeader}>
              <Ionicons name="people-outline" size={17} color={brandingColors.primary} />
              <Text style={styles.sectionTitle}>Envolvidos</Text>
            </View>

            {sale.customer_id && (
              <View style={styles.personRow}>
                <View style={styles.personAvatar}>
                  <Ionicons name="person" size={17} color={brandingColors.primary} />
                </View>
                <View style={styles.personInfo}>
                  <Text style={styles.personLabel}>CLIENTE</Text>
                  <Text style={styles.personName}>{sale.customer_name || '—'}</Text>
                </View>
              </View>
            )}

            {canAssignCustomer && (
              <AppButton
                variant="outlined"
                icon="person-add-outline"
                label="Atribuir cliente"
                loading={assigning}
                onPress={() => setCustomerPickerOpen(true)}
                style={{ marginBottom: theme.spacing.sm }}
              />
            )}

            {(sale.seller_name || sale.seller_id) && (
              <View style={[styles.personRow, sale.customer_id ? styles.personRowSpacing : {}]}>
                <View style={[styles.personAvatar, { backgroundColor: `${Colors.light.success}15` }]}>
                  <Ionicons name="briefcase" size={17} color={Colors.light.success} />
                </View>
                <View style={styles.personInfo}>
                  <Text style={styles.personLabel}>VENDEDOR</Text>
                  <Text style={styles.personName}>
                    {sale.seller_name || `#${sale.seller_id}`}
                  </Text>
                </View>
              </View>
            )}
          </View>
        )}

        {/* ── OBSERVAÇÕES ───────────────────────────────────────── */}
        {sale.notes && /^Troca da venda /.test(sale.notes) && (
          <ExchangeOriginCard sale={sale} number={sale.notes.replace(/^Troca da venda /, '').trim()} onOpenSale={(id) => router.push(`/sales/${id}` as any)} />
        )}
        {sale.notes && !/^Troca da venda /.test(sale.notes) && (
          <View style={styles.notesCard}>
            <Ionicons name="document-text-outline" size={16} color={Colors.light.info} />
            <Text style={styles.notesText}>{sale.notes}</Text>
          </View>
        )}

        {/* ── DEVOLUÇÕES ────────────────────────────────────────── */}
        {returns.length > 0 && (
          <View style={styles.card}>
            <View style={styles.sectionHeader}>
              <Ionicons name="refresh-outline" size={17} color={Colors.light.error} />
              <Text style={[styles.sectionTitle, { color: Colors.light.error }]}>
                {returns.some((r) => r.exchange_sale_id) ? 'Trocas e devoluções' : 'Devoluções'} ({returns.length})
              </Text>
            </View>

            {returns.map((ret, i) => (
              <View key={ret.id}>
                {i > 0 && <View style={[styles.itemDivider, { marginVertical: 14 }]} />}
                <ReturnBlock ret={ret} onOpenSale={(id) => router.push(`/sales/${id}` as any)} />
              </View>
            ))}

            {returns.length > 1 && (
              <View style={styles.returnGrandTotal}>
                <Text style={styles.returnGrandTotalLabel}>Total Devolvido</Text>
                <Text style={styles.returnGrandTotalValue}>
                  {formatCurrency(returns.reduce((s, r) => s + r.total_refund, 0))}
                </Text>
              </View>
            )}
          </View>
        )}

        {sale.status !== 'pending' && (
          <View style={{ marginTop: 16 }}>
            {returns.length > 0 && (
              <Text style={styles.receiptCaption}>
                {returns.some((r) => r.exchange_sale_id) ? 'O comprovante já mostra a troca e a diferença paga.' : 'O comprovante já mostra a devolução e o valor devolvido.'}
              </Text>
            )}
            <ReceiptActions saleId={sale.id} saleNumber={sale.sale_number} />
          </View>
        )}

        {/* ── BOTÃO DEVOLUÇÃO ───────────────────────────────────── */}
        {canReturn && (sale.status === 'completed' || sale.status === 'partially_refunded') && isWithinReturnWindow && (
          <View style={styles.returnSection}>
            <AppButton
              variant="danger-outline"
              size="lg"
              fullWidth
              icon="refresh-outline"
              label={sale.status === 'partially_refunded' ? 'Nova Devolução' : 'Realizar Devolução'}
              onPress={() => { setCorrectionMode(false); setReturnModalVisible(true); }}
              style={styles.returnButton}
            />
            {returnDays != null && (
              <Text style={styles.returnInfoText}>Prazo de até {returnDays} {returnDays === 1 ? 'dia' : 'dias'} após a venda</Text>
            )}
          </View>
        )}
        {isAdmin && sale.status !== 'cancelled' && sale.status !== 'pending' && (
          <View style={styles.returnSection}>
            <AppButton
              variant="ghost"
              size="md"
              fullWidth
              icon="gift-outline"
              label="Dar um brinde junto desta venda"
              onPress={() => router.push({ pathname: '/gifts/new', params: { saleId: String(sale.id), ...(sale.customer_id ? { customerId: String(sale.customer_id), customerName: sale.customer_name || '' } : {}) } } as any)}
            />
            <Text style={styles.returnInfoText}>Só o administrador. O brinde é um registro à parte: a venda, o caixa e os pontos não mudam.</Text>
          </View>
        )}
        {isAdmin && (sale.status === 'completed' || sale.status === 'partially_refunded') && (
          <View style={styles.returnSection}>
            <AppButton
              variant="ghost"
              size="md"
              fullWidth
              icon="construct-outline"
              label="Estornar erro de lançamento"
              onPress={() => { setCorrectionMode(true); setReturnModalVisible(true); }}
            />
            <Text style={styles.returnInfoText}>Só o administrador. Vale a qualquer tempo, devolve o dinheiro e a peça volta ao estoque.</Text>
          </View>
        )}
      </Animated.ScrollView>

      {/* Recibo invisível — apenas para captura e compartilhamento */}
      <View style={styles.hiddenReceipt} pointerEvents="none">
        <SaleReceipt ref={receiptRef} sale={sale} storeName={user?.store_name} />
      </View>

      {/* ── FOOTER STICKY: ações para vendas PENDING ─────────── */}
      {sale.status === 'pending' && (
        <View style={[styles.pendingFooter, desktopFooter]}>
          <AppButton
            variant="primary"
            size="lg"
            fullWidth
            icon="checkmark-circle-outline"
            label={confirming ? 'Confirmando...' : 'Confirmar Recebimento'}
            onPress={handleConfirmPayment}
            loading={confirming}
            disabled={confirming || cancelling}
          />
          <AppButton
            variant="danger-outline"
            size="md"
            fullWidth
            icon="close-circle-outline"
            label={cancelling ? 'Cancelando...' : 'Cancelar Venda'}
            onPress={() => setShowCancelDialog(true)}
            loading={cancelling}
            disabled={confirming || cancelling}
          />
        </View>
      )}

      <ReturnModal
        visible={returnModalVisible}
        saleId={saleId}
        saleNumber={sale.sale_number}
        correction={correctionMode}
        hasCustomer={!!sale.customer_id}
        onDismiss={() => setReturnModalVisible(false)}
        onSuccess={handleReturnSuccess}
      />

      <CustomerSelectionModal
        visible={customerPickerOpen} onDismiss={() => setCustomerPickerOpen(false)}
        title="Atribuir cliente" subtitle="Escolha quem comprou. A venda entra no total do cliente e gera os pontos de fidelidade."
        dismissLabel="Voltar" onSelectCustomer={(c) => handleAssignCustomer(c.id)}
      />

      <ConfirmDialog
        visible={showCancelDialog}
        type="danger"
        title="Cancelar Venda"
        message={`Deseja cancelar a venda #${sale.sale_number}? O estoque será revertido.`}
        confirmText="Cancelar Venda"
        cancelText="Manter"
        loading={cancelling}
        onConfirm={handleCancelSale}
        onCancel={() => setShowCancelDialog(false)}
      />

      <ConfirmDialog
        visible={!!actionError}
        type="danger"
        title="Erro"
        message={actionError ?? ''}
        confirmText="OK"
        onConfirm={() => setActionError(null)}
        onCancel={() => setActionError(null)}
      />

      <ConfirmDialog
        visible={!!shareError}
        type="danger"
        title="Erro"
        message={shareError ?? ''}
        confirmText="OK"
        onConfirm={() => setShareError(null)}
        onCancel={() => setShareError(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: theme.spacing.lg, gap: theme.spacing.md },
  loadingText: { color: Colors.light.textSecondary, fontSize: theme.fontSize.sm },
  errorTitle: { fontSize: theme.fontSize.lg, fontWeight: '700', color: Colors.light.text, marginTop: theme.spacing.sm },
  errorSubtitle: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  retryButton: {
    marginTop: theme.spacing.sm,
    width: '100%',
    maxWidth: 260,
  },

  // Header status badge
  statusBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: theme.spacing.sm, paddingVertical: 3, borderRadius: theme.borderRadius.sm,
  },
  statusText: { fontSize: theme.fontSize.xxs, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.4 },

  scrollContent: { padding: theme.spacing.md, paddingBottom: theme.spacing.xxl },
  scrollContentPending: { paddingBottom: 140 },

  // ── Hero ──────────────────────────────────────────────────
  heroCard: {
    borderRadius: theme.borderRadius.xxl, padding: theme.spacing.lg, marginBottom: theme.spacing.sm,
    alignItems: 'center',
    elevation: 6,
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
  },
  heroStatus: {
    alignSelf: 'center',
    marginBottom: 10,
  },
  heroNumber: {
    marginTop: 6,
    fontSize: 12,
    color: 'rgba(255, 255, 255, 0.75)',
    textAlign: 'center',
  },
  heroLabel: {
    fontSize: theme.fontSize.xxs, fontWeight: '700',
    color: 'rgba(255,255,255,0.65)',
    letterSpacing: 1.5, textTransform: 'uppercase', marginBottom: 4,
  },
  heroAmount: { fontSize: 40, fontWeight: '800', color: Colors.light.white, letterSpacing: -1 },
  heroItems: { fontSize: theme.fontSize.xs, color: 'rgba(255,255,255,0.65)', marginTop: 4 },

  // ── Rentabilidade ─────────────────────────────────────────
  profitCard: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1, borderColor: Colors.light.border,
    padding: theme.spacing.sm + 6, marginBottom: theme.spacing.sm, gap: theme.spacing.sm,
    ...theme.shadows.sm,
  },
  // título em linha própria: as 3 colunas de valores ficam com a largura toda (valores grandes cabem)
  profitHead: { flexDirection: 'row', alignItems: 'center', gap: 6, flexBasis: '100%' },
  profitTitle: { fontSize: theme.fontSize.xs, fontWeight: '700', color: VALUE_COLORS.positive },
  profitSep: { width: 1, height: 24, backgroundColor: Colors.light.border },
  profitCol: { alignItems: 'center', flex: 1, minWidth: 0 },
  profitLbl: {
    fontSize: theme.fontSize.xxs, color: Colors.light.textTertiary,
    textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2,
  },
  profitVal: { fontSize: theme.fontSize.md, fontWeight: '700', color: Colors.light.text },
  profitVoucher: { flexBasis: '100%', gap: 4, borderTopWidth: 1, borderTopColor: Colors.light.border, paddingTop: theme.spacing.sm },
  profitVoucherRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.spacing.sm },
  profitVoucherLbl: { flex: 1, minWidth: 0, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  profitVoucherSub: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, textAlign: 'right' },
  profitCaption: { flexBasis: '100%', fontSize: theme.fontSize.xs, color: Colors.light.textTertiary, marginTop: -4 },

  // ── Card genérico ─────────────────────────────────────────
  card: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl, padding: theme.spacing.md, marginBottom: theme.spacing.sm,
    borderWidth: 1, borderColor: Colors.light.border,
    ...theme.shadows.sm,
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, marginBottom: theme.spacing.sm + 2 },
  sectionTitle: { fontSize: theme.fontSize.base, fontWeight: '700', color: Colors.light.text },

  // ── Itens ─────────────────────────────────────────────────
  itemDivider: { height: 1, backgroundColor: Colors.light.border, marginVertical: theme.spacing.sm },
  itemRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  itemLeft: { flex: 1, minWidth: 0, paddingRight: theme.spacing.sm },
  itemName: { fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.text, marginBottom: 3 },
  itemQtyPrice: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary },
  itemRight: { alignItems: 'flex-end', gap: 3, flexShrink: 0 },
  itemStrike: { fontSize: theme.fontSize.xxs + 1, color: Colors.light.textTertiary, textDecorationLine: 'line-through' },
  itemSubtotal: { fontSize: theme.fontSize.base - 1, fontWeight: '700', color: Colors.light.text },
  marginBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: theme.borderRadius.sm },
  marginBadgeText: { fontSize: theme.fontSize.xxs + 1, fontWeight: '700' },

  // ── Formas de pagamento ───────────────────────────────────
  paymentRow: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingVertical: 4,
  },
  paymentIconWrap: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: Colors.light.backgroundSecondary,
    justifyContent: 'center', alignItems: 'center',
  },
  paymentMethodInfo: { flex: 1 },
  paymentMethodLabel: { fontSize: theme.fontSize.base - 1, fontWeight: '600', color: Colors.light.text },
  paymentInstallments: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, marginTop: 1 },
  paymentMethodAmount: { fontSize: theme.fontSize.base - 1, fontWeight: '700', color: VALUE_COLORS.positive, flexShrink: 0 },

  // ── Rodapé de totais ──────────────────────────────────────
  totalsFooter: {
    marginTop: theme.spacing.sm, paddingTop: theme.spacing.sm,
    borderTopWidth: 1, borderTopColor: Colors.light.border, gap: theme.spacing.sm,
  },
  totalLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalLineLabel: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  totalLineValue: { fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.text },
  grandTotalLine: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingTop: theme.spacing.sm, borderTopWidth: 1, borderTopColor: Colors.light.border, marginTop: 2,
  },
  grandTotalLabel: {
    fontSize: theme.fontSize.sm, fontWeight: '800', color: Colors.light.text,
    textTransform: 'uppercase', letterSpacing: 0.5,
  },
  grandTotalValue: { fontSize: 22, fontWeight: '800' },

  // ── Envolvidos ────────────────────────────────────────────
  personRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  personRowSpacing: { marginTop: theme.spacing.sm },
  personAvatar: {
    width: 38, height: 38, borderRadius: 19,
    backgroundColor: Colors.light.backgroundSecondary,
    justifyContent: 'center', alignItems: 'center',
  },
  personInfo: { flex: 1 },
  personLabel: {
    fontSize: theme.fontSize.xxs, color: Colors.light.textTertiary,
    textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 2,
  },
  personName: { fontSize: theme.fontSize.base - 1, fontWeight: '600', color: Colors.light.text },

  // ── Footer PENDING ────────────────────────────────────────
  pendingFooter: {
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
    backgroundColor: Colors.light.background,
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },

  // ── Notas ─────────────────────────────────────────────────
  notesCard: {
    flexDirection: 'row', gap: theme.spacing.sm, alignItems: 'flex-start',
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.lg, padding: theme.spacing.sm + 2, marginBottom: theme.spacing.sm,
    borderLeftWidth: 3, borderLeftColor: Colors.light.info,
    borderWidth: 1, borderColor: Colors.light.border,
    ...theme.shadows.sm,
  },
  notesText: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, lineHeight: 20 },

  // ── Devoluções ────────────────────────────────────────────
  returnMeta: { marginBottom: theme.spacing.sm },
  returnHead: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  exchangeBadge: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, backgroundColor: Colors.light.infoLight },
  exchangeBadgeText: { fontSize: 12, fontWeight: '700', color: Colors.light.info },
  returnGroupLabel: { fontSize: 12, fontWeight: '700', color: Colors.light.textSecondary, marginTop: 6 },
  exchangeLink: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', paddingVertical: 8 },
  exchangeLinkText: { fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.info },
  receiptCaption: { fontSize: 12, color: Colors.light.textSecondary, marginBottom: 6, textAlign: 'center' },
  returnNumber: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  returnDate: { fontSize: theme.fontSize.xxs + 1, color: Colors.light.textSecondary, marginTop: 1 },
  returnItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 5 },
  returnItemName: { flex: 1, minWidth: 0, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  returnItemQty: { fontSize: theme.fontSize.xs, color: Colors.light.textTertiary, marginHorizontal: theme.spacing.sm },
  returnItemVal: { fontSize: theme.fontSize.sm, fontWeight: '600', color: VALUE_COLORS.negative, flexShrink: 0 },
  returnTotal: {
    flexDirection: 'row', justifyContent: 'space-between',
    paddingTop: theme.spacing.sm, marginTop: 4, borderTopWidth: 1, borderTopColor: Colors.light.border,
  },
  returnTotalLabel: { fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.textSecondary },
  returnTotalValue: { fontSize: theme.fontSize.sm, fontWeight: '700', color: VALUE_COLORS.negative },
  returnReason: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, marginTop: 6, fontStyle: 'italic' },
  returnGrandTotal: {
    flexDirection: 'row', justifyContent: 'space-between',
    paddingTop: theme.spacing.sm, marginTop: theme.spacing.sm, borderTopWidth: 1, borderTopColor: Colors.light.border,
  },
  returnGrandTotalLabel: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  returnGrandTotalValue: { fontSize: theme.fontSize.base, fontWeight: '800', color: VALUE_COLORS.negative },

  // ── Botão devolução ───────────────────────────────────────
  returnSection: { width: '100%', alignItems: 'center', marginTop: theme.spacing.xs, marginBottom: theme.spacing.lg },
  returnButton: {
    width: '100%',
    maxWidth: 360,
    alignSelf: 'center',
  },
  itemVariant: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, marginTop: 1 },
  itemCode: { fontWeight: '700', color: Colors.light.text },
  returnInfoText: {
    fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, marginTop: theme.spacing.sm, textAlign: 'center',
  },

  // ── Recibo oculto (somente para captura/share) ────────────
  hiddenReceipt: { position: 'absolute', left: -5000, top: 0, width: 400 },
});


