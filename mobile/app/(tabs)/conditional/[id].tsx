/**
 * Tela de detalhes e processamento de envio condicional
 * Permite processar devolução, finalizar venda ou cancelar envio
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  RefreshControl,
  StatusBar,
  TouchableOpacity,
  Animated,
  Linking,
} from 'react-native';
import {
  Text,
  TextInput,
} from 'react-native-paper';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import BottomSheet from '@/components/ui/BottomSheet';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import MarkAsSentModal from '@/components/conditional/MarkAsSentModal';
import { getShipment, processReturn, cancelShipment, markAsSent } from '@/services/conditionalService';
import { formatCurrency, formatDateTime, formatPhone } from '@/utils/format';
import { Colors, VALUE_COLORS, theme } from '@/constants/Colors';
import { useConditionalProcessingStore } from '@/store/conditionalProcessingStore';
import { useBrandingColors } from '@/store/brandingStore';
import type {
  ConditionalShipment,
  ConditionalShipmentItem,
  ProcessReturnItemDTO,
  ProcessReturnDTO,
  ShipmentItemStatus,
} from '@/types/conditional';
import { isFinalStatus } from '@/types/conditional';
import HScroll from '@/components/ui/HScroll';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import FormGrid from '@/components/layout/FormGrid';
import ScanBar, { type ScanStatus } from '@/components/scan/ScanBar';
import { lookupCode } from '@/services/codeResolver';
import { playScan } from '@/utils/scanFeedback';
import { keepTheRest, markReturnedPiece } from '@/utils/conditionalScan';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { goBackOr } from '@/utils/navBack';
import AppButton from '@/components/ui/AppButton';
import { finishLabel, heroCopy, itemDecision, parseUtc, whatsappLink, type Tone } from '@/utils/conditionalView';

const TONE_COLORS: Record<Tone, { bg: string; border: string; fg: string }> = {
  danger: { bg: Colors.light.errorSoft, border: Colors.light.errorLight, fg: Colors.light.errorDark },
  warn: { bg: Colors.light.warningLight, border: Colors.light.warning, fg: Colors.light.warningDarker },
  info: { bg: Colors.light.infoLight, border: Colors.light.infoLight, fg: Colors.light.textStrong },
  ok: { bg: Colors.light.successSoft, border: Colors.light.successLight, fg: Colors.light.successDark },
  muted: { bg: Colors.light.backgroundSecondary, border: Colors.light.border, fg: Colors.light.textSecondary },
};

function initials(name?: string | null): string {
  const parts = String(name || '').trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w));   // "Cliente Teste 002" vira CT, não C0
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/**
 * Traduz os códigos de forma de pagamento para labels legíveis
 */
const translatePaymentMethod = (method: string): string => {
  const labels: Record<string, string> = {
    cash: 'Dinheiro',
    credit_card: 'Cartão de Crédito',
    debit_card: 'Cartão de Débito',
    pix: 'Pix',
    bank_transfer: 'Transferência Bancária',
    installments: 'Parcelado',
    on_account: 'Fiado',
    loyalty_points: 'Pontos de Fidelidade',
  };
  return labels[method] || method;
};

const installmentOptions = Array.from({ length: 12 }, (_, i) => ({
  value: i + 1,
  label: i === 0 ? 'A vista' : `${i + 1}x`,
}));

const EMPTY_PROCESSING_ITEMS: Record<number, {
  id: number;
  quantity_kept: number;
  quantity_returned: number;
  quantity_damaged: number;
  quantity_lost: number;
  notes: string;
}> = {};

export default function ConditionalShipmentDetailsScreen() {
  const desktopContent = useDesktopContentStyle();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);

  const shipmentId = id ? parseInt(id) : NaN;
  const isValidId = !isNaN(shipmentId) && shipmentId > 0;

  // Estados locais para processamento
  const processingItems = useConditionalProcessingStore((state) => state.drafts[shipmentId] ?? EMPTY_PROCESSING_ITEMS);
  const hasShipmentDraft = useConditionalProcessingStore((state) => Boolean(state.drafts[shipmentId]));
  const initializeShipmentDraft = useConditionalProcessingStore((state) => state.initializeShipmentDraft);
  const updateShipmentItem = useConditionalProcessingStore((state) => state.updateShipmentItem);
  const resetShipmentDraft = useConditionalProcessingStore((state) => state.resetShipmentDraft);
  const [cancelReasonError, setCancelReasonError] = useState('');
  const [activeModal, setActiveModal] = useState<{
    visible: boolean;
    type: 'cancel' | 'mark_sent' | null;
    reason?: string;
    carrier?: string;
    tracking_code?: string;
  }>({ visible: false, type: null });

  const [confirmDialog, setConfirmDialog] = useState<{
    visible: boolean;
    type: 'danger' | 'warning' | 'info' | 'success';
    title: string;
    message: string;
    details?: string[];
    onConfirm: () => void;
  }>({
    visible: false,
    type: 'warning',
    title: '',
    message: '',
    onConfirm: () => {},
  });

  const [successDialog, setSuccessDialog] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [errorDialog, setErrorDialog] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'credit_card' | 'debit_card' | 'pix' | 'bank_transfer' | 'installments' | 'loyalty_points'>('pix');
  const [installments, setInstallments] = useState(1);
  const headerAnim = useRef(new Animated.Value(0)).current;
  const contentAnim = useRef(new Animated.Value(0)).current;

  /**
   * Query: Buscar detalhes do envio
   */
  const { data: shipment, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['conditional-shipment', shipmentId],
    queryFn: () => getShipment(shipmentId),
    enabled: isValidId,
    retry: false,
  });

  /**
   * Estado de refresh
   */
  const [refreshing, setRefreshing] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refetch();
    setRefreshing(false);
  }, [refetch]);

  /**
   * Inicializar estado de processamento quando dados carregarem
   */
  useEffect(() => {
    if (isValidId && shipment?.items && !hasShipmentDraft) {
      initializeShipmentDraft(
        shipmentId,
        shipment.items.map((item) => ({
          id: item.id,
          quantity_kept: item.quantity_kept,
          quantity_returned: item.quantity_returned,
          quantity_damaged: item.quantity_damaged,
          quantity_lost: item.quantity_lost,
          notes: item.notes || '',
        }))
      );
    }
  }, [hasShipmentDraft, initializeShipmentDraft, isValidId, shipment?.items, shipmentId]);

  /**
   * Mutation: Processar devolução
   */
  const processReturnMutation = useMutation({
    mutationFn: (data: ProcessReturnDTO) =>
      processReturn(shipmentId, data),
    onSuccess: (_, variables) => {
      // devolução mexe em estoque, vendas, despesas e cliente: atualiza tudo
      queryClient.invalidateQueries();
      resetShipmentDraft(shipmentId);

      // Verificar se há itens comprados para feedback mais preciso
      const hasKeptItems = summary.keptCount > 0;

      let message = '';
      if (variables.create_sale) {
        // Usuário clicou em "Finalizar Venda"
        message = hasKeptItems
          ? `Venda de ${formatCurrency(summary.totalKept)} finalizada com sucesso!`
          : 'Devolução processada com sucesso!';
      } else {
        // Usuário clicou em "Salvar Progresso"
        message = hasKeptItems
          ? `Progresso salvo! Venda de ${formatCurrency(summary.totalKept)} criada automaticamente.`
          : 'Progresso salvo com sucesso!';
      }

      setSuccessMessage(message);
      setSuccessDialog(true);

      if (variables.create_sale) {
        setTimeout(() => router.back(), 1500);
      }
    },
    onError: (error: any) => {
      let message = error?.response?.data?.detail || error?.message || 'Erro ao processar devolução';

      // Melhorar mensagens de erro comuns
      if (typeof message === 'string') {
        if (message.includes('PENDING') || message.includes('não foi enviado')) {
          message =
            'Este envio ainda não foi enviado ao cliente.\n\n' +
            'Para processar a devolução:\n' +
            '1. Marque o envio como "Enviado"\n' +
            '2. Aguarde o retorno dos produtos\n' +
            '3. Depois volte aqui para processar';
        } else if (message.includes('COMPLETED') || message.includes('finalizado')) {
          message = 'Este envio já foi finalizado e não pode mais ser editado.';
        } else if (message.includes('CANCELLED') || message.includes('cancelado')) {
          message = 'Este envio foi cancelado e não pode ser processado.';
        }
      }

      setErrorMessage(message);
      setErrorDialog(true);
    },
  });

  /**
   * Mutation: Cancelar envio
   */
  const cancelMutation = useMutation({
    mutationFn: (reason: string) => cancelShipment(shipmentId, reason),
    onSuccess: () => {
      queryClient.invalidateQueries(); // o estoque reservado volta
      resetShipmentDraft(shipmentId);
      setSuccessMessage('Envio cancelado com sucesso!');
      setSuccessDialog(true);
      setTimeout(() => router.replace('/(tabs)/conditional'), 1500);
    },
    onError: (error: any) => {
      const message = error?.response?.data?.detail || error?.message || 'Erro ao cancelar envio';
      setErrorMessage(message);
      setErrorDialog(true);
    },
  });

  /**
   * Mutation: Marcar como enviado
   */
  const markAsSentMutation = useMutation({
    mutationFn: (data: { carrier?: string; tracking_code?: string; sent_notes?: string }) =>
      markAsSent(shipmentId, data),
    onSuccess: () => {
      queryClient.invalidateQueries();
      setSuccessMessage('Envio marcado como enviado com sucesso!');
      setSuccessDialog(true);
    },
    onError: (error: any) => {
      const message = error?.response?.data?.detail || error?.message || 'Erro ao marcar como enviado';
      setErrorMessage(message);
      setErrorDialog(true);
    },
  });


  /**
   * Atualizar item individual
   */
  const updateItem = useCallback((itemId: number, updates: Record<string, any>) => {
    updateShipmentItem(shipmentId, itemId, updates);
  }, [shipmentId, updateShipmentItem]);

  /**
   * Ações rápidas para items
   */
  const handleBuyAll = useCallback((item: ConditionalShipmentItem) => {
    updateItem(item.id, {
      quantity_kept: item.quantity_sent,
      quantity_returned: 0,
      quantity_damaged: 0,
      quantity_lost: 0,
    });
  }, [updateItem]);

  const handleReturnAll = useCallback((item: ConditionalShipmentItem) => {
    updateItem(item.id, {
      quantity_kept: 0,
      quantity_returned: item.quantity_sent,
      quantity_damaged: 0,
      quantity_lost: 0,
    });
  }, [updateItem]);

  /**
   * Volta do condicional: cada etiqueta bipada marca 1 peça daquela cor/tamanho como devolvida.
   * Lê o rascunho direto do store (leituras seguidas não podem partir do valor antigo).
   */
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null);
  const handleReturnScan = useCallback(async (code: string) => {
    if (!shipment?.items) return;
    try {
      const found = await lookupCode(code);
      if (!found) {
        playScan('error');
        setScanStatus({ kind: 'error', text: 'Código ' + code + ' não encontrado nesta loja.' });
        return;
      }
      const drafts = useConditionalProcessingStore.getState().drafts[shipmentId] ?? {};
      const r = markReturnedPiece(shipment.items, drafts, found);
      if (r.itemId != null && r.updates) updateItem(r.itemId, r.updates);
      playScan(r.outcome.kind);
      setScanStatus(r.outcome);
    } catch (e: any) {
      playScan('error');
      setScanStatus({ kind: 'error', text: e?.message || 'Não foi possível consultar o código. Tente de novo.' });
    }
  }, [shipment?.items, shipmentId, updateItem]);

  // "Ela ficou com o resto": o que não foi bipado nem marcado vira comprado
  const handleKeepRest = useCallback(() => {
    if (!shipment?.items) return;
    const drafts = useConditionalProcessingStore.getState().drafts[shipmentId] ?? {};
    const changes = keepTheRest(shipment.items, drafts);
    changes.forEach((c) => updateItem(c.itemId, { quantity_kept: c.quantity_kept }));
    const pieces = changes.reduce((sum, c) => sum + c.quantity_kept - (drafts[c.itemId]?.quantity_kept ?? 0), 0);
    setScanStatus(pieces > 0
      ? { kind: 'ok', text: `${pieces} ${pieces === 1 ? 'peça marcada' : 'peças marcadas'} como comprada${pieces === 1 ? '' : 's'}` }
      : { kind: 'warn', text: 'Todas as peças já estão marcadas.' });
  }, [shipment?.items, shipmentId, updateItem]);

  const handleOpenCancelModal = useCallback(() => {
    setActiveModal({ visible: true, type: 'cancel', reason: '' });
  }, []);

  const handleOpenMarkSentModal = useCallback(() => {
    setActiveModal({ visible: true, type: 'mark_sent', carrier: '', tracking_code: '' });
  }, []);

  const handleOpenLossScreen = useCallback((item: ConditionalShipmentItem) => {
    router.push({
      pathname: '/(tabs)/stock-losses/register' as any,
      params: {
        shipmentId: shipmentId.toString(),
        itemId: item.id.toString(),
        productName: item.product_name || `Produto #${item.product_id}`,
        variantLabel: [item.variant_color, item.variant_size].filter(Boolean).join(' · '),
        quantitySent: item.quantity_sent.toString(),
        unitCost: String(item.unit_cost ?? item.unit_price),
      },
    });
  }, [router, shipmentId]);

  /**
   * Calcular resumo financeiro
   */
  const summary = useMemo(() => {
    if (!shipment?.items) {
      return {
        totalSent: 0,
        totalKept: 0,
        totalReturned: 0,
        totalLossExpense: 0,
        sentCount: 0,
        keptCount: 0,
        returnedCount: 0,
        damagedCount: 0,
        lostCount: 0,
      };
    }

    let totalSent = 0;
    let totalKept = 0;
    let totalReturned = 0;
    let totalLossExpense = 0;
    let sentCount = 0;
    let keptCount = 0;
    let returnedCount = 0;
    let damagedCount = 0;
    let lostCount = 0;

    shipment.items.forEach((item) => {
      const processing = processingItems[item.id];
      if (!processing) return;

      totalSent += item.quantity_sent * item.unit_price;
      totalKept += processing.quantity_kept * item.unit_price;
      totalReturned += processing.quantity_returned * item.unit_price;
      totalLossExpense += processing.quantity_lost * (item.unit_cost ?? item.unit_price);
      sentCount += item.quantity_sent;
      keptCount += processing.quantity_kept;
      returnedCount += processing.quantity_returned;
      damagedCount += processing.quantity_damaged;
      lostCount += processing.quantity_lost;
    });

    return {
      totalSent,
      totalKept,
      totalReturned,
      totalLossExpense,
      sentCount,
      keptCount,
      returnedCount,
      damagedCount,
      lostCount,
    };
  }, [shipment, processingItems]);

  /**
   * Validar se todos items foram processados
   */
  const isFullyProcessed = useMemo(() => {
    if (!shipment?.items) return false;

    return shipment.items.every((item) => {
      const processing = processingItems[item.id];
      if (!processing) return false;

      const total =
        processing.quantity_kept +
        processing.quantity_returned +
        processing.quantity_damaged +
        processing.quantity_lost;

      return total === item.quantity_sent;
    });
  }, [shipment, processingItems]);

  /**
   * Finalizar venda
   */
  const handleFinalizeSale = useCallback(() => {
    // Validar se o envio foi enviado
    if (shipment?.status === 'PENDING') {
      setErrorMessage(
        'Este envio ainda não foi enviado ao cliente.\n\n' +
        'Para processar a devolução:\n' +
        '1. Marque o envio como "Enviado"\n' +
        '2. Aguarde o retorno dos produtos\n' +
        '3. Depois volte aqui para processar'
      );
      setErrorDialog(true);
      return;
    }

    if (!isFullyProcessed) {
      setErrorMessage('Todos os items devem ser processados antes de finalizar');
      setErrorDialog(true);
      return;
    }

    if (!shipment?.items) return;

    const items: ProcessReturnItemDTO[] = shipment.items.map((item) => {
      const processing = processingItems[item.id];

      let status: ShipmentItemStatus = 'SENT';
      if (processing.quantity_kept > 0) status = 'KEPT';
      else if (processing.quantity_returned > 0) status = 'RETURNED';
      else if (processing.quantity_damaged > 0) status = 'DAMAGED';
      else if (processing.quantity_lost > 0) status = 'LOST';

      return {
        id: item.id,
        quantity_kept: processing.quantity_kept,
        quantity_returned: processing.quantity_returned,
        quantity_damaged: processing.quantity_damaged,
        quantity_lost: processing.quantity_lost,
        status,
        notes: processing.notes || undefined,
      };
    });

    const effectivePaymentMethod = paymentMethod === 'credit_card' && installments > 1
      ? 'installments'
      : paymentMethod;

    const details = [
      `Total da venda: ${formatCurrency(summary.totalKept)}`,
      `Peças compradas: ${summary.keptCount}`,
      `Peças devolvidas: ${summary.returnedCount}`,
    ];

    if (summary.damagedCount > 0) {
      details.push(`Peças danificadas: ${summary.damagedCount}`);
    }
    if (summary.lostCount > 0) {
      details.push(`Peças perdidas: ${summary.lostCount}`);
      details.push(`Despesa prevista por perda: ${formatCurrency(summary.totalLossExpense)}`);
    }
    if (summary.keptCount > 0) {
      details.push(`Forma de pagamento: ${translatePaymentMethod(effectivePaymentMethod)}`);
      if (paymentMethod === 'credit_card') {
        details.push(`Parcelamento: ${installments === 1 ? 'A vista' : `${installments}x`}`);
      }
    }

    setConfirmDialog({
      visible: true,
      type: 'success',
      title: 'Confirmar Finalização',
      message: summary.keptCount > 0
        ? 'Isso irá criar uma venda para os itens comprados e devolver o estoque não vendido. O envio será marcado como CONCLUÍDO.'
        : 'Isso irá processar a devolução completa e marcar o envio como CONCLUÍDO.',
      details,
      onConfirm: () => {
        setConfirmDialog({ ...confirmDialog, visible: false });
        processReturnMutation.mutate({
          items,
          create_sale: true,
          payment_method: effectivePaymentMethod,
          notes: paymentMethod === 'credit_card'
            ? `Pagamento no credito (${installments === 1 ? 'a vista' : `${installments}x`})`
            : undefined,
        });
      },
    });
  }, [isFullyProcessed, shipment, processingItems, summary, processReturnMutation, paymentMethod, installments]);

  /**
   * Cancelar envio
   */
  const handleCancelShipment = useCallback(() => {
    const { reason } = activeModal;

    if (!reason || reason.trim().length < 5) {
      // o servidor exige ao menos 5 caracteres. Aviso dentro do formulário: um diálogo abriria ATRÁS dele
      setCancelReasonError('Escreva o motivo do cancelamento (pelo menos 5 letras).');
      return;
    }
    setCancelReasonError('');

    setActiveModal({ visible: false, type: null });

    setConfirmDialog({
      visible: true,
      type: 'danger',
      title: 'Confirmar Cancelamento',
      message: 'Todo o estoque será devolvido. Esta ação não pode ser desfeita.',
      details: [`Motivo: ${reason}`],
      onConfirm: () => {
        setConfirmDialog({ ...confirmDialog, visible: false });
        cancelMutation.mutate(reason);
      },
    });
  }, [activeModal, cancelMutation]);

  /**
   * Marcar como enviado
   */
  const handleMarkAsSent = useCallback((data: { carrier?: string; tracking_code?: string; sent_notes?: string }) => {
    // dados chegam direto do modal: ler do estado aqui pegava o valor antigo (vazio) e perdia o que foi digitado
    const { carrier, tracking_code, sent_notes } = data;

    setActiveModal({ visible: false, type: null });

    const details = [];
    if (carrier) details.push(`Transportadora: ${carrier}`);
    if (tracking_code) details.push(`Rastreio: ${tracking_code}`);
    if (sent_notes) details.push(`Observações: ${sent_notes}`);

    setConfirmDialog({
      visible: true,
      type: 'info',
      title: 'Confirmar Envio',
      message: 'O prazo de devolução será iniciado a partir de agora.',
      details: details.length > 0 ? details : undefined,
      onConfirm: () => {
        setConfirmDialog({ ...confirmDialog, visible: false });
        markAsSentMutation.mutate({ carrier, tracking_code, sent_notes });
      },
    });
  }, [markAsSentMutation]);

  useFocusEffect(
    useCallback(() => {
      headerAnim.setValue(0);
      contentAnim.setValue(0);

      Animated.spring(headerAnim, {
        toValue: 1,
        useNativeDriver: true,
        damping: 14,
        stiffness: 125,
        mass: 0.9,
      }).start();

      Animated.spring(contentAnim, {
        toValue: 1,
        useNativeDriver: true,
        damping: 16,
        stiffness: 115,
        mass: 1,
        delay: 140,
      }).start();
    }, [contentAnim, headerAnim])
  );


  // Loading state
  if (isLoading) {
    return (
      <View style={styles.container}>
        <PageHeader
          title="Envio Condicional"
          subtitle="Carregando..."
          showBackButton
          onBack={() => goBackOr(router, '/(tabs)/conditional')}
        />
        <ScreenLoader message="Carregando envio..." />
      </View>
    );
  }

  if (isError || !shipment) {
    const detail = error instanceof Error
      ? error.message
      : 'Não foi possível carregar os dados do envio. Tente novamente.';

    return (
      <View style={styles.container}>
        <PageHeader
          title="Envio Condicional"
          subtitle="Falha ao carregar"
          showBackButton
          onBack={() => goBackOr(router, '/(tabs)/conditional')}
        />

        <View style={styles.centerContainer}>
          <View style={styles.errorCard}>
            <Ionicons name="cloud-offline-outline" size={40} color={Colors.light.warning} />
            <Text style={styles.errorTitle}>Erro ao carregar</Text>
            <Text style={styles.errorText}>{detail}</Text>

            <TouchableOpacity style={styles.retryButton} onPress={() => refetch()} activeOpacity={0.75}>
              <Text style={styles.retryButtonText}>Tentar Novamente</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  // Topo: como o envio está e o que fazer agora (utils/conditionalView.ts)
  const now = new Date();
  const hero = heroCopy(shipment, now);
  const heroTone = TONE_COLORS[hero.tone];
  const isOpen = shipment.status === 'SENT' || shipment.status === 'OVERDUE';
  const isPending = shipment.status === 'PENDING';
  const deadlineDate = parseUtc(shipment.deadline);
  const departureDate = parseUtc(shipment.departure_datetime);
  const sentDate = parseUtc(shipment.sent_at);
  const returnedDate = parseUtc(shipment.returned_at);
  const totalValue = shipment.items.reduce((acc, it) => acc + it.quantity_sent * it.unit_price, 0);
  const totalPieces = shipment.items.reduce((acc, it) => acc + it.quantity_sent, 0);
  const missingPieces = shipment.items.reduce((acc, it) => {
    const p = processingItems[it.id];
    const done = p ? p.quantity_kept + p.quantity_returned + p.quantity_damaged + p.quantity_lost : 0;
    return acc + Math.max(0, it.quantity_sent - done);
  }, 0);
  const wa = whatsappLink(shipment.customer_phone);
  const busy = processReturnMutation.isPending || cancelMutation.isPending || markAsSentMutation.isPending;
  const showResult = (isFinalStatus(shipment.status) && shipment.status !== 'CANCELLED') || (isOpen && missingPieces < totalPieces);

  const dateRows: { label: string; value: string; tone?: string }[] = [];
  if (isPending && departureDate) dateRows.push({ label: 'Saída marcada', value: formatDateTime(shipment.departure_datetime!) });
  if (sentDate) dateRows.push({ label: 'Saiu', value: formatDateTime(shipment.sent_at!) });
  if (deadlineDate && !isFinalStatus(shipment.status)) {
    dateRows.push({ label: 'Devolver até', value: formatDateTime(shipment.deadline!), tone: hero.tone === 'danger' ? Colors.light.error : undefined });
  }
  if (returnedDate && isFinalStatus(shipment.status)) dateRows.push({ label: shipment.status === 'CANCELLED' ? 'Cancelado' : 'Voltou', value: formatDateTime(shipment.returned_at!) });

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={brandingColors.primary} />
      <Animated.View
        style={{
          opacity: headerAnim,
          transform: [
            { scale: headerAnim.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) },
          ],
        }}
      >
        <PageHeader
          title={shipment.customer_name || `Cliente #${shipment.customer_id}`}
          subtitle={`Condicional #${shipment.id} · ${totalPieces} ${totalPieces === 1 ? 'peça' : 'peças'} · ${formatCurrency(totalValue)}`}
          showBackButton
          onBack={() => goBackOr(router, '/(tabs)/conditional')}
        />
      </Animated.View>

      <Animated.View
        style={{
          flex: 1,
          opacity: contentAnim,
          transform: [
            { translateY: contentAnim.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) },
          ],
        }}
      >
        <ScrollView
          style={styles.scrollContent}
          contentContainerStyle={[styles.scrollContainer, desktopContent]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              colors={[brandingColors.primary]}
            />
          }
        >
        {/* 1. Como está e o que fazer agora */}
        <View
          style={[styles.hero, { backgroundColor: heroTone.bg, borderColor: heroTone.border }]}
          accessibilityRole="summary"
        >
          <View style={[styles.heroIcon, { backgroundColor: Colors.light.card }]}>
            <Ionicons name={hero.icon as any} size={22} color={heroTone.fg} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.heroTitle, { color: heroTone.fg }]}>{hero.title}</Text>
            <Text style={styles.heroDetail}>{hero.detail}</Text>
          </View>
        </View>

        <FormGrid>
        {/* 2. Cliente e datas, compacto */}
        <View style={styles.box}>
          <View style={styles.customerRow}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initials(shipment.customer_name)}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.customerName} numberOfLines={1}>{shipment.customer_name || `Cliente #${shipment.customer_id}`}</Text>
              {!!shipment.customer_phone && <Text style={styles.hint}>{formatPhone(shipment.customer_phone)}</Text>}
            </View>
          </View>
          {(!!wa || !!shipment.customer_phone) && (
            <View style={styles.contactRow}>
              {!!wa && (
                <AppButton variant="secondary" size="sm" icon="logo-whatsapp" label="WhatsApp" style={{ flex: 1 }}
                  onPress={() => Linking.openURL(wa)} />
              )}
              {!!shipment.customer_phone && (
                <AppButton variant="outlined" size="sm" icon="call-outline" label="Ligar" style={{ flex: 1 }}
                  onPress={() => Linking.openURL(`tel:${String(shipment.customer_phone).replace(/\D/g, '')}`)} />
              )}
            </View>
          )}
          {!!shipment.shipping_address && (
            <View style={styles.lineRow}>
              <Ionicons name="location-outline" size={16} color={Colors.light.textSecondary} />
              <Text style={styles.lineText}>{shipment.shipping_address}</Text>
            </View>
          )}
          {dateRows.map((r) => (
            <View key={r.label} style={styles.kvRow}>
              <Text style={styles.kvKey}>{r.label}</Text>
              <Text style={[styles.kvValue, r.tone ? { color: r.tone } : null]}>{r.value}</Text>
            </View>
          ))}
          {!!shipment.notes && (
            <TouchableOpacity
              onPress={() => setNotesOpen((v) => !v)}
              style={styles.notesToggle}
              accessibilityRole="button"
              accessibilityState={{ expanded: notesOpen }}
              hitSlop={{ top: 8, bottom: 8 }}
            >
              <Ionicons name="document-text-outline" size={16} color={Colors.light.textSecondary} />
              <Text style={styles.notesToggleText} numberOfLines={notesOpen ? undefined : 1}>
                {notesOpen ? shipment.notes : `Observação: ${shipment.notes}`}
              </Text>
              <Ionicons name={notesOpen ? 'chevron-up' : 'chevron-down'} size={16} color={Colors.light.textSecondary} />
            </TouchableOpacity>
          )}
        </View>

        {/* 3. Resultado: só depois que algo foi marcado (antes mostrava "comprou R$ 0,00") */}
        {showResult && (
          <View style={styles.box}>
            <Text style={styles.cardTitle}>{isOpen ? 'Até agora' : 'Resultado'}</Text>
            <View style={styles.kvRow}>
              <Text style={styles.kvKeyStrong}>Ficou com {summary.keptCount} de {summary.sentCount} {summary.sentCount === 1 ? 'peça' : 'peças'}</Text>
              <Text style={[styles.kvValueStrong, { color: Colors.light.successDark }]}>{formatCurrency(summary.totalKept)}</Text>
            </View>
            <View style={styles.kvRow}>
              <Text style={styles.kvKey}>Voltou ao estoque ({summary.returnedCount})</Text>
              <Text style={styles.kvValue}>{formatCurrency(summary.totalReturned)}</Text>
            </View>
            {(summary.damagedCount > 0 || summary.lostCount > 0) && (
              <View style={styles.kvRow}>
                <Text style={styles.kvKey}>
                  {[summary.damagedCount > 0 && `${summary.damagedCount} danificada${summary.damagedCount === 1 ? '' : 's'}`,
                    summary.lostCount > 0 && `${summary.lostCount} perdida${summary.lostCount === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                </Text>
                {summary.totalLossExpense > 0 && (
                  <Text style={[styles.kvValue, { color: Colors.light.error }]}>Prejuízo {formatCurrency(summary.totalLossExpense)}</Text>
                )}
              </View>
            )}
          </View>
        )}
        </FormGrid>

        {/* 4. Peças */}
        <View style={styles.sectionHead}>
          <Text style={styles.sectionHeadTitle}>Peças</Text>
          {isOpen && (
            <Text style={styles.hint}>
              {missingPieces === 0 ? 'Tudo marcado' : `Falta marcar ${missingPieces} de ${totalPieces}`}
            </Text>
          )}
        </View>

        {isOpen && (
          <View style={styles.box}>
            <Text style={styles.cardTitle}>Bipe as peças que voltaram</Text>
            <Text style={styles.hint}>Cada etiqueta conta 1 peça devolvida. O que não voltar, marque como "Ficou" ou toque em "Ela ficou com o resto".</Text>
            <ScanBar
              onCode={handleReturnScan}
              status={scanStatus}
              placeholder="Bipe ou digite o código da etiqueta"
              paused={activeModal.visible}
            />
            {missingPieces > 0 && (
              <AppButton variant="outlined" size="md" icon="bag-check-outline" label="Ela ficou com o resto" onPress={handleKeepRest} fullWidth />
            )}
          </View>
        )}

        {shipment.items.map((item) => {
          const processing = processingItems[item.id] || {
            quantity_kept: 0, quantity_returned: 0, quantity_damaged: 0, quantity_lost: 0, notes: '',
          };
          const decision = itemDecision(processing, item.quantity_sent);
          const variantText = [item.variant_color, item.variant_size].filter(Boolean).join(' · ');
          const lineTotal = item.quantity_sent * item.unit_price;
          const single = item.quantity_sent === 1;

          return (
            <View key={item.id} style={[styles.box, styles.itemCard, isOpen && decision === 'none' && styles.itemCardTodo]}>
              <View style={styles.itemTop}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.itemName} numberOfLines={2}>{item.product_name || `Produto #${item.product_id}`}</Text>
                  <Text style={styles.hint} numberOfLines={1}>
                    {[variantText, item.variant_code].filter(Boolean).join('  ·  ') || ' '}
                  </Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={styles.itemPrice}>{formatCurrency(lineTotal)}</Text>
                  {!single && <Text style={styles.hint}>{item.quantity_sent} × {formatCurrency(item.unit_price)}</Text>}
                </View>
              </View>

              {/* devolução: Ficou / Voltou (peça única) ou quantidades (várias peças iguais) */}
              {isOpen && (
                <>
                  {single ? (
                    <View style={styles.segment} accessibilityRole="radiogroup">
                      {([
                        { key: 'kept', label: 'Ficou', icon: 'bag-check-outline', onPress: () => handleBuyAll(item) },
                        { key: 'returned', label: 'Voltou', icon: 'return-up-back-outline', onPress: () => handleReturnAll(item) },
                      ] as const).map((o) => {
                        const on = decision === o.key;
                        return (
                          <TouchableOpacity
                            key={o.key}
                            onPress={o.onPress}
                            style={[styles.segmentBtn, on && (o.key === 'kept' ? styles.segmentKept : styles.segmentReturned)]}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: on }}
                            accessibilityLabel={`${o.label}: ${item.product_name ?? ''}`}
                            activeOpacity={0.75}
                          >
                            <Ionicons name={(on ? 'checkmark-circle' : o.icon) as any} size={18}
                              color={on ? Colors.light.white : Colors.light.textSecondary} />
                            <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{o.label}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ) : (
                    <>
                      <View style={styles.inputRow}>
                        <TextInput
                          label="Ficou com"
                          value={processing.quantity_kept.toString()}
                          onChangeText={(text) => {
                            const max = item.quantity_sent - processing.quantity_returned - processing.quantity_damaged - processing.quantity_lost;
                            const num = Math.min(Math.max(0, max), parseInt(text.replace(/\D/g, ''), 10) || 0);
                            updateItem(item.id, { quantity_kept: num });
                          }}
                          keyboardType="numeric"
                          mode="outlined"
                          dense
                          style={styles.quantityInput}
                        />
                        <TextInput
                          label="Voltou"
                          value={processing.quantity_returned.toString()}
                          onChangeText={(text) => {
                            const max = item.quantity_sent - processing.quantity_kept - processing.quantity_damaged - processing.quantity_lost;
                            const num = Math.min(Math.max(0, max), parseInt(text.replace(/\D/g, ''), 10) || 0);
                            updateItem(item.id, { quantity_returned: num });
                          }}
                          keyboardType="numeric"
                          mode="outlined"
                          dense
                          style={styles.quantityInput}
                        />
                      </View>
                      <View style={styles.contactRow}>
                        <AppButton variant="outlined" size="sm" label="Ficou com todas" style={{ flex: 1 }} onPress={() => handleBuyAll(item)} />
                        <AppButton variant="outlined" size="sm" label="Voltaram todas" style={{ flex: 1 }} onPress={() => handleReturnAll(item)} />
                      </View>
                    </>
                  )}

                  {(processing.quantity_damaged > 0 || processing.quantity_lost > 0) && (
                    <Text style={styles.lossText}>
                      {[processing.quantity_damaged > 0 && `${processing.quantity_damaged} danificada${processing.quantity_damaged === 1 ? '' : 's'}`,
                        processing.quantity_lost > 0 && `${processing.quantity_lost} perdida${processing.quantity_lost === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
                    </Text>
                  )}
                  <AppButton
                    variant="text"
                    size="sm"
                    icon="alert-circle-outline"
                    label="Voltou com defeito ou se perdeu?"
                    onPress={() => handleOpenLossScreen(item)}
                    style={{ alignSelf: 'flex-start' }}
                  />
                </>
              )}

              {/* finalizado: uma linha com o que aconteceu */}
              {shipment.status === 'CANCELLED' && (
                <Text style={styles.itemResult}>Voltou ao estoque</Text>
              )}
              {isFinalStatus(shipment.status) && shipment.status !== 'CANCELLED' && (
                <Text style={styles.itemResult}>
                  {[processing.quantity_kept > 0 && `Ficou ${processing.quantity_kept}`,
                    processing.quantity_returned > 0 && `Voltou ${processing.quantity_returned}`,
                    processing.quantity_damaged > 0 && `Danificada ${processing.quantity_damaged}`,
                    processing.quantity_lost > 0 && `Perdida ${processing.quantity_lost}`].filter(Boolean).join(' · ') || 'Sem registro'}
                  {processing.notes ? ` · ${processing.notes}` : ''}
                </Text>
              )}
            </View>
          );
        })}

        {/* 5. Pagamento: só quando a cliente ficou com alguma peça */}
        {isOpen && summary.keptCount > 0 && (
          <View style={styles.box}>
            <Text style={styles.cardTitle}>Como ela vai pagar {formatCurrency(summary.totalKept)}</Text>
            <View style={styles.paymentChips} accessibilityRole="radiogroup">
              {([
                { key: 'pix', label: 'Pix' },
                { key: 'cash', label: 'Dinheiro' },
                { key: 'credit_card', label: 'Crédito' },
                { key: 'debit_card', label: 'Débito' },
              ] as const).map(({ key, label }) => {
                const on = paymentMethod === key;
                return (
                  <TouchableOpacity
                    key={key}
                    onPress={() => { setPaymentMethod(key); if (key !== 'credit_card') setInstallments(1); }}
                    style={[styles.payChip, on && styles.payChipOn]}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    activeOpacity={0.75}
                  >
                    {on && <Ionicons name="checkmark" size={16} color={brandingColors.primary} />}
                    <Text style={[styles.payChipText, on && { color: brandingColors.primary }]}>{label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {paymentMethod === 'credit_card' && (
              <HScroll showsHorizontalScrollIndicator={false}>
                <View style={styles.installmentChipsRow}>
                  {installmentOptions.map((opt) => {
                    const on = installments === opt.value;
                    return (
                      <TouchableOpacity
                        key={opt.value}
                        style={[styles.installmentChip, on && { backgroundColor: brandingColors.primary + '15', borderColor: brandingColors.primary }]}
                        onPress={() => setInstallments(opt.value)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on }}
                        activeOpacity={0.75}
                      >
                        <Text style={[styles.installmentChipText, on && { color: brandingColors.primary }]}>{opt.label}</Text>
                        {opt.value > 1 && <Text style={styles.installmentChipSubText}>{formatCurrency(summary.totalKept / opt.value)}</Text>}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </HScroll>
            )}
          </View>
        )}

        {/* ação destrutiva longe da principal */}
        {(isPending || isOpen) && (
          <AppButton
            variant="text"
            size="md"
            icon="close-circle-outline"
            label="Cancelar envio"
            textColor={Colors.light.error}
            onPress={handleOpenCancelModal}
            disabled={busy}
            style={{ alignSelf: 'center', marginTop: theme.spacing.md }}
          />
        )}
        </ScrollView>

        {/* 6. Ação principal sempre à vista */}
        {(isPending || isOpen) && (
          <View style={styles.footer}>
            {isPending ? (
              <AppButton
                variant="primary"
                size="lg"
                icon="send-outline"
                label="Marcar como enviado"
                onPress={handleOpenMarkSentModal}
                loading={markAsSentMutation.isPending}
                disabled={busy}
                fullWidth
              />
            ) : (
              <AppButton
                variant="primary"
                size="lg"
                icon={missingPieces > 0 ? 'ellipse-outline' : 'checkmark-circle-outline'}
                label={finishLabel(missingPieces, summary.keptCount, summary.totalKept)}
                onPress={handleFinalizeSale}
                loading={processReturnMutation.isPending}
                disabled={missingPieces > 0 || busy}
                fullWidth
              />
            )}
          </View>
        )}
      </Animated.View>

      {/* Modal Cancelar Envio */}
      <BottomSheet
        visible={activeModal.visible && activeModal.type === 'cancel'}
        onDismiss={() => setActiveModal({ visible: false, type: null })}
        title="Cancelar Envio"
        subtitle="Todo o estoque será devolvido"
        icon="close-circle-outline"
        actions={[
          { label: 'Voltar', onPress: () => setActiveModal({ visible: false, type: null }), variant: 'secondary' },
          { label: 'Confirmar Cancelamento', onPress: handleCancelShipment, variant: 'danger', loading: cancelMutation.isPending },
        ]}
      >
        <TextInput
          label="Motivo do cancelamento *"
          value={activeModal.reason}
          onChangeText={(text) => {
            setActiveModal({ ...activeModal, reason: text });
            if (cancelReasonError) setCancelReasonError('');
          }}
          error={!!cancelReasonError}
          mode="outlined"
          multiline
          numberOfLines={4}
          style={styles.modalInput}
          autoFocus
        />
        {!!cancelReasonError && (
          <Text style={styles.cancelReasonError}>{cancelReasonError}</Text>
        )}

      </BottomSheet>

      {/* Modal Marcar como Enviado - UX Melhorada */}
      <MarkAsSentModal
        visible={activeModal.visible && activeModal.type === 'mark_sent'}
        onDismiss={() => setActiveModal({ visible: false, type: null })}
        onConfirm={(data) => handleMarkAsSent(data)}
        loading={markAsSentMutation.isPending}
      />


      {/* Confirm Dialog */}
      <ConfirmDialog
        visible={confirmDialog.visible}
        type={confirmDialog.type}
        title={confirmDialog.title}
        message={confirmDialog.message}
        details={confirmDialog.details}
        onConfirm={confirmDialog.onConfirm}
        onCancel={() => setConfirmDialog({ ...confirmDialog, visible: false })}
        loading={processReturnMutation.isPending || cancelMutation.isPending}
      />

      {/* Success Dialog */}
      <ConfirmDialog
        visible={successDialog}
        type="success"
        title="Sucesso"
        message={successMessage}
        onConfirm={() => setSuccessDialog(false)}
        confirmText="OK"
        cancelText=""
      />

      {/* Error Dialog */}
      <ConfirmDialog
        visible={errorDialog}
        type="danger"
        title="Erro"
        message={errorMessage}
        onConfirm={() => setErrorDialog(false)}
        confirmText="OK"
        cancelText=""
      />
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  hero: {
    flexDirection: 'row', gap: theme.spacing.md, alignItems: 'flex-start',
    padding: theme.spacing.md, borderRadius: theme.borderRadius.xl, borderWidth: 1, marginBottom: theme.spacing.md,
  },
  heroIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  heroTitle: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.bold },
  heroDetail: { marginTop: 4, fontSize: theme.fontSize.md, lineHeight: 21, color: Colors.light.text },
  box: {
    backgroundColor: Colors.light.card, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border,
    padding: theme.spacing.md, gap: theme.spacing.sm, marginBottom: theme.spacing.md, ...theme.shadows.sm,
  },
  cardTitle: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  hint: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, lineHeight: 19 },
  customerRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: brand + '18', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: brand, fontWeight: theme.fontWeight.bold, fontSize: theme.fontSize.md },
  customerName: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  contactRow: { flexDirection: 'row', gap: theme.spacing.sm },
  lineRow: { flexDirection: 'row', gap: theme.spacing.sm, alignItems: 'flex-start' },
  lineText: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.text, lineHeight: 20 },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: theme.spacing.md },
  kvKey: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  kvValue: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  kvKeyStrong: { flex: 1, fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  kvValueStrong: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.bold },
  notesToggle: { flexDirection: 'row', gap: theme.spacing.sm, alignItems: 'center', paddingVertical: 6, minHeight: 44 },
  notesToggleText: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.text },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: theme.spacing.sm, marginBottom: theme.spacing.sm },
  sectionHeadTitle: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  itemCardTodo: { borderColor: brand + '55' },
  itemTop: { flexDirection: 'row', gap: theme.spacing.md, alignItems: 'flex-start' },
  itemPrice: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  itemResult: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  lossText: { fontSize: theme.fontSize.sm, color: Colors.light.warningDarker, fontWeight: theme.fontWeight.semibold },
  segment: { flexDirection: 'row', gap: theme.spacing.sm },
  segmentBtn: {
    flex: 1, minHeight: 44, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: Colors.light.border,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: Colors.light.card,
  },
  segmentKept: { backgroundColor: Colors.light.successDark, borderColor: Colors.light.successDark },
  segmentReturned: { backgroundColor: Colors.light.textStrong, borderColor: Colors.light.textStrong },
  segmentText: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  segmentTextOn: { color: Colors.light.white },
  payChip: {
    minHeight: 44, paddingHorizontal: theme.spacing.md, borderRadius: theme.borderRadius.full, borderWidth: 1,
    borderColor: Colors.light.border, flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: Colors.light.card,
  },
  payChipOn: { borderColor: brand, backgroundColor: brand + '12' },
  payChipText: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  footer: {
    paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.sm, paddingBottom: theme.spacing.md,
    backgroundColor: Colors.light.card, borderTopWidth: 1, borderTopColor: Colors.light.border,
  },
  cancelReasonError: {
    marginTop: 6,
    fontSize: 13,
    color: Colors.light.error,
  },
  container: {
    flex: 1,
    backgroundColor: Colors.light.background,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.light.background,
    paddingHorizontal: theme.spacing.md,
  },
  errorCard: {
    width: '100%',
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    alignItems: 'center',
    padding: theme.spacing.lg,
    ...theme.shadows.sm,
  },
  errorTitle: {
    marginTop: theme.spacing.sm,
    fontSize: theme.fontSize.lg,
    fontWeight: '700',
    color: Colors.light.text,
  },
  errorText: {
    marginTop: theme.spacing.xs,
    textAlign: 'center',
    color: Colors.light.textSecondary,
    lineHeight: 20,
  },
  retryButton: {
    marginTop: theme.spacing.md,
    minHeight: 46,
    paddingHorizontal: theme.spacing.lg,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.light.backgroundSecondary,
  },
  retryButtonText: {
    color: Colors.light.text,
    fontWeight: '700',
    fontSize: theme.fontSize.base,
  },
  scrollContent: {
    flex: 1,
  },
  scrollContainer: {
    padding: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  itemCard: {
    marginBottom: 12,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.border,
    ...theme.shadows.sm,
  },
  itemName: {
    fontWeight: '700',
    color: Colors.light.text,
  },
  inputRow: {
    flexDirection: 'row',
    gap: 12,
  },
  quantityInput: {
    flex: 1,
  },
  paymentChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  installmentChipsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  installmentChip: {
    minWidth: 66,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  installmentChipText: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
    fontWeight: '700',
  },
  installmentChipSubText: {
    marginTop: 2,
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    fontWeight: '500',
  },
  modalInput: {
    marginBottom: 16,
  },
  // Styles para PARTIAL_RETURN
  // Estilos para banner de instrução URGENTE
  // Estilos para card consolidado de informações
  // Estilos para item de produto compacto
});
