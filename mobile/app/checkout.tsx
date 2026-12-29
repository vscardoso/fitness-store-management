/**
 * Tela de Checkout - Finalizar Venda
 * Permite adicionar pagamentos, ver resumo e confirmar venda
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavReady } from '@/hooks/useNavReady';
import { View, StyleSheet, ScrollView, TouchableOpacity, Text, TextInput } from 'react-native';
import KeyboardAwareScreen from '@/components/ui/KeyboardAwareScreen';
import CustomerSelectionModal from '@/components/sale/CustomerSelectionModal';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import useBackToList from '@/hooks/useBackToList';
import { useCart } from '@/hooks/useCart';
import { useConditionalCartStore } from '@/store/cartStore';
import { useConditionalProcessingStore } from '@/store/conditionalProcessingStore';
import { getShipment, processReturn } from '@/services/conditionalService';
import { checkoutNote, decisionCounts, returnItems } from '@/utils/conditionalCheckout';
import { useCreateSale } from '@/hooks';
import { getCustomerById } from '@/services/customerService';
import { getPaymentDiscounts, type PaymentDiscount } from '@/services/paymentDiscountService';
import { pixGenerateQR, listTerminals, createOrder, terminalStart } from '@/services/pdvService';
import type { PDVTerminal } from '@/types/pdv';
import { getProductById } from '@/services/productService';
import { Colors, theme, VALUE_COLORS } from '@/constants/Colors';
import { formatCurrency, formatPercent, discountInCents, roundCents } from '@/utils/format';
import { balanceToPay, cashDelivery, exceedsBalance, sumPaid } from '@/utils/paymentBalance';
import { centsDigits } from '@/utils/cashMoney';
import { haptics } from '@/utils/haptics';
import { dismissKeyboard } from '@/utils/dismissKeyboard';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import AppButton from '@/components/ui/AppButton';
import { skipLoading } from '@/utils/apiHelpers';
import {
  validateCheckout,
  validatePayments,
  validateCartStock,
  formatValidationErrors,
} from '@/utils/validation';
import { PaymentMethod } from '@/types';
import type { Customer } from '@/types';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { useBrandingColors } from '@/store/brandingStore';
import { useAuth } from '@/hooks/useAuth';
import { isAdminRole } from '@/utils/roles';
import VoucherCard from '@/components/checkout/VoucherCard';

import { Money } from '@/components/ui/PriceDisplay';
import HScroll from '@/components/ui/HScroll';
import { FEATURES } from '@/constants/features';
import { useDesktopContentStyle, useIsDesktop } from '@/hooks/useLayout';
import DateTimeInput from '@/components/ui/DateTimeInput';
import { dateToIso } from '@/utils/dateBr';
import LoyaltyRedeemCard from '@/components/checkout/LoyaltyRedeemCard';
import { FIADO_INTERVALS, type FiadoInterval, defaultFirstDue, dueDates, maxFiadoInstallments, splitAmount } from '@/utils/fiadoPlan';
import { parseApiError } from '@/utils/apiError';
import { errorStatus } from '@/utils/friendlyError';
/**
 * Métodos de pagamento disponíveis
 */
const paymentMethods: { value: PaymentMethod | 'MIXED' | 'TERMINAL'; label: string; icon: string }[] = [
  { value: PaymentMethod.DEBIT_CARD, label: 'Débito', icon: 'card-outline' },
  { value: PaymentMethod.CREDIT_CARD, label: 'Crédito', icon: 'card-outline' },
  { value: PaymentMethod.CASH, label: 'Dinheiro', icon: 'cash-outline' },
  // Com maquininha integrada o PIX passa pelo seletor de terminal; sem ela é um pagamento comum, confirmado pela lojista
  { value: (FEATURES.maquininhas ? 'TERMINAL' : PaymentMethod.PIX) as any, label: 'PIX', icon: 'qr-code-outline' },
  { value: PaymentMethod.ON_ACCOUNT, label: 'Crediário', icon: 'book-outline' },
  { value: 'MIXED', label: '2 Métodos', icon: 'swap-horizontal-outline' },
];

/**
 * Opções de parcelamento
 */
const installmentOptions = Array.from({ length: 12 }, (_, i) => ({
  value: i + 1,
  label: i === 0 ? 'À vista' : `${i + 1}x`,
}));

/** O servidor manda "7.00": na tela vira "7%" (ou "7,5%"). */
const discountPercentText = (value: number | string) => {
  const n = Number(value);
  return formatPercent(n, Number.isInteger(n) ? 0 : Number.isInteger(Math.round(n * 1000) / 100) ? 1 : 2);
};

export default function CheckoutScreen() {
  const desktopContent = useDesktopContentStyle();
  const isDesktop = useIsDesktop();
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  // `?conditional=<id>`: é a venda das peças que a cliente ficou num envio condicional. É o MESMO checkout do PDV (formas
  // de pagamento, parcelas, crediário, pontos e troco); muda o carrinho (o do condicional, separado do PDV), que o
  // envio já fecha e entrega devolvendo ao estoque o que não foi vendido junto com a venda, numa operação só.
  const { conditional } = useLocalSearchParams<{ conditional?: string }>();
  const conditionalId = /^\d+$/.test(String(conditional ?? '')) ? Number(conditional) : null;
  const isConditional = conditionalId !== null;
  const exitRoute = isConditional ? `/(tabs)/conditional/${conditionalId}` : '/(tabs)/sale';
  const cart = useCart(isConditional ? useConditionalCartStore : undefined);
  const router = useRouter();
  const queryClient = useQueryClient();
  const { goBack } = useBackToList(exitRoute);
  const createSaleMutation = useCreateSale();
  const { data: conditionalShipment } = useQuery({
    queryKey: ['conditional-shipment', conditionalId],
    queryFn: () => getShipment(conditionalId as number),
    enabled: isConditional,
    retry: false,
    meta: { ownError: true },
  });
  const conditionalDrafts = useConditionalProcessingStore((s) => (conditionalId !== null ? s.drafts[conditionalId] : undefined));
  const resetConditionalDraft = useConditionalProcessingStore((s) => s.resetShipmentDraft);
  const processReturnMutation = useMutation({
    mutationFn: (data: Parameters<typeof processReturn>[1]) => processReturn(conditionalId as number, data),
    meta: { ownError: true },
  });

  // Estado local
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod | 'MIXED' | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [installments, setInstallments] = useState(1);
  const [pendingCreditCard, setPendingCreditCard] = useState(false);
  const [pendingTerminal, setPendingTerminal] = useState(false);
  // crediário: parcelas, intervalo e primeiro vencimento (mandados junto do pagamento on_account)
  const [pendingFiado, setPendingFiado] = useState(false);
  const [fiadoInstallments, setFiadoInstallments] = useState(1);
  const [fiadoInterval, setFiadoInterval] = useState<FiadoInterval>(30);
  const [fiadoFirstDue, setFiadoFirstDue] = useState<Date>(() => defaultFirstDue(30));
  const [terminalPaymentType, setTerminalPaymentType] = useState<'credit_card' | 'debit_card' | 'pix'>('credit_card');
  const [terminalInstallments, setTerminalInstallments] = useState(1);
  const [selectedTerminal, setSelectedTerminal] = useState<PDVTerminal | null>(null);
  const [terminals, setTerminals] = useState<PDVTerminal[]>([]);
  const [loadingTerminals, setLoadingTerminals] = useState(false);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingCustomer, setLoadingCustomer] = useState(false);
  const [cashReceived, setCashReceived] = useState('');
  const [isMixedMode, setIsMixedMode] = useState(false);
  const [paymentDiscounts, setPaymentDiscounts] = useState<PaymentDiscount[]>([]);
  const [availableDiscount, setAvailableDiscount] = useState<PaymentDiscount | null>(null);
  // resumo das peças recolhido no celular (a pessoa acabou de ver o carrinho); no notebook fica aberto
  const [showItems, setShowItems] = useState(false);
  const [customerModalVisible, setCustomerModalVisible] = useState(false);

  // Calcular total final com desconto aplicável
  // Se modo misto ou sem pagamentos: usa availableDiscount
  // Se tem pagamento único: busca desconto do método usado
  // Pontos de fidelidade usados como pagamento (cashback): quanto da compra (R$) a cliente paga com pontos
  const [pointsUse, setPointsUse] = useState(0);
  // Vale-compras (só administrador): parte da compra que a loja não cobra. A venda sai pelo preço cheio, então com vale
  // não há desconto por forma de pagamento (o servidor também não aplica: o vale conta como uma segunda forma).
  const { user } = useAuth();
  const canUseVoucher = isAdminRole(user?.role) && !isConditional;
  const [voucherUse, setVoucherUse] = useState(0);
  const [voucherNote, setVoucherNote] = useState('');
  const creditUse = Math.round((pointsUse + voucherUse) * 100) / 100;
  const finalTotalBeforePoints = useMemo(() => {
    if (isMixedMode || voucherUse > 0) {
      return cart.total; // Sem desconto em modo misto nem com vale
    }

    // Se tem pagamento único, usar desconto do método do pagamento
    if (cart.payments.length === 1) {
      const paymentMethod = cart.payments[0].method;
      const discount = paymentDiscounts.find(
        d => d.payment_method === paymentMethod && d.is_active
      );
      if (discount) {
        return cart.total - discountInCents(cart.total, discount.discount_percentage);
      }
    }

    // Se não tem pagamentos, usar availableDiscount do método selecionado
    if (cart.payments.length === 0 && availableDiscount) {
      return cart.total - discountInCents(cart.total, availableDiscount.discount_percentage);
    }

    return cart.total;
  }, [cart.total, cart.payments, isMixedMode, voucherUse, availableDiscount, paymentDiscounts]);
  // o que falta pagar com dinheiro, cartão ou PIX depois de descontar os pontos e o vale
  const finalTotal = Math.max(0, Math.round((finalTotalBeforePoints - creditUse) * 100) / 100);
  const creditCoversAll = creditUse > 0 && finalTotal <= 0.005;
  // quanto falta receber, em centavos exatos (negativo = troco). Toda comparação de "pagou o bastante" usa ESTE número:
  // `finalTotal - cart.totalPaid` direto dá 39.599999999999994 para 239,60 - 200 e recusava os 39,60 certos.
  const remainingToPay = balanceToPay(finalTotal, cart.totalPaid);

  // Desconto aplicado (para exibição)
  const appliedDiscount = useMemo(() => {
    if (isMixedMode || voucherUse > 0) return null;
    
    // Se tem pagamento único, buscar desconto do método
    if (cart.payments.length === 1) {
      const paymentMethod = cart.payments[0].method;
      return paymentDiscounts.find(
        d => d.payment_method === paymentMethod && d.is_active
      ) || null;
    }
    
    // Se não tem pagamentos, usar availableDiscount
    if (cart.payments.length === 0) {
      return availableDiscount;
    }
    
    return null;
  }, [cart.payments, isMixedMode, voucherUse, availableDiscount, paymentDiscounts]);

  const invalidateProductQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['grouped-products'] });
    queryClient.invalidateQueries({ queryKey: ['grouped-products-modal'] });
    queryClient.invalidateQueries({ queryKey: ['products-inventory'] });
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['low-stock'] });
  };

  // sem cliente não há pontos para usar
  useEffect(() => { if (!cart.customer_id && pointsUse !== 0) setPointsUse(0); }, [cart.customer_id, pointsUse]);
  // carrinho esvaziado (venda concluída ou itens removidos): o vale não vale mais; quem perdeu a permissão também não usa
  useEffect(() => {
    if (voucherUse > 0 && (cart.items.length === 0 || !canUseVoucher)) { setVoucherUse(0); setVoucherNote(''); }
  }, [cart.items.length, canUseVoucher, voucherUse]);
  const applyVoucher = useCallback((amount: number, note: string) => { setVoucherUse(amount); setVoucherNote(note); }, []);
  const removeVoucher = useCallback(() => { setVoucherUse(0); setVoucherNote(''); }, []);

  // Pontos ou vale mudaram com UMA forma de pagamento já escolhida: o valor dela acompanha o que falta pagar
  // (senão a forma cobre o total cheio e o servidor recusa por "pago acima do total").
  const lastCreditUse = useRef(0);
  useEffect(() => {
    if (lastCreditUse.current === creditUse) return;
    lastCreditUse.current = creditUse;
    if (isMixedMode || cart.payments.length !== 1) return;
    const only = cart.payments[0];
    cart.clearPayments();
    if (finalTotal > 0.005) {
      cart.addPayment(only.method, finalTotal, only.installments || 1);
    } else {
      // os pontos e o vale cobrem a compra inteira: não sobra nada para as outras formas
      setSelectedMethod(null);
      setPendingCreditCard(false);
      setPendingFiado(false);
    }
  }, [creditUse]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGoBack = () => {
    goBack();
  };

  // Estado para controlar diálogos de confirmação
  const [dialog, setDialog] = useState<{
    visible: boolean;
    type: 'danger' | 'warning' | 'info' | 'success';
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    onConfirm: () => void;
  }>({
    visible: false,
    type: 'warning',
    title: '',
    message: '',
    onConfirm: () => {},
  });

  /**
   * Carregar terminais PDV disponíveis
   */
  const loadTerminals = async () => {
    if (isConditional) return;   // condicional: pagamento registrado pela lojista, sem maquininha nem PIX integrado
    setLoadingTerminals(true);
    try {
      const list = await listTerminals();
      const active = list.filter((t: PDVTerminal) => t.is_active && t.is_configured);
      setTerminals(active);
      if (active.length === 1) setSelectedTerminal(active[0]);
    } catch {
      // silencioso
    } finally {
      setLoadingTerminals(false);
    }
  };

  /**
   * Limpar pagamentos sempre que a tela ganhar foco
   * Isso garante que cada entrada no checkout inicia com estado limpo de pagamentos
   */
  useFocusEffect(
    useCallback(() => {
      // Limpar todos os pagamentos ao entrar na tela
      cart.clearPayments();

      // Resetar estados locais
      setPaymentAmount('');
      setCashReceived('');
      setSelectedMethod(null);
      setInstallments(1);
      setIsMixedMode(false);
      setPendingCreditCard(false);
      setPendingTerminal(false);
      setSelectedTerminal(null);
      setTerminalInstallments(1);
      setTerminalPaymentType('credit_card');
      loadTerminals();
    }, [])
  );

  /**
   * Redirecionar se carrinho vazio
   * Suprimido quando a venda acabou de ser concluída (cart.clear() é chamado
   * antes de navegar para a tela de sucesso — sem essa flag, este efeito
   * vence a corrida e joga o usuário de volta ao PDV antes da navegação).
   */
  const skipEmptyCartRedirect = useRef(false);
  const navReady = useNavReady();
  useEffect(() => {
    if (!navReady || skipEmptyCartRedirect.current) return;
    if (!cart.hasItems()) {
      // PDV: de volta ao carrinho. Condicional: de volta ao envio (carrinho vazio = recarregou a página ou nada ficou)
      router.replace(exitRoute as any);
    }
  }, [cart.items, navReady]);

  /**
   * Buscar dados do cliente
   */
  useEffect(() => {
    if (cart.customer_id) {
      loadCustomer();
    }
  }, [cart.customer_id]);

  /**
   * Buscar descont configure dos
   */
  useEffect(() => {
    const loadDiscounts = async () => {
      try {
        const discounts = await getPaymentDiscounts(true);
        setPaymentDiscounts(discounts);
      } catch (error) {
        console.error('Erro ao carregar descontos:', error);
      }
    };
    loadDiscounts();
  }, []);

  /**
   * Revalidar preços e status dos produtos ao abrir o checkout.
   * - Produto desativado → removido do carrinho com aviso
   * - Preço alterado → aviso (item permanece no carrinho com preço original)
   */
  useEffect(() => {
    // condicional: o preço é o combinado quando o envio saiu e a peça já está fora do estoque (nada a revalidar)
    if (cart.items.length === 0 || isConditional) return;
    let cancelled = false;

    const snapshot = [...cart.items];

    (async () => {
      const results = await Promise.all(
        snapshot.map(async (item) => {
          try {
            const latest = await getProductById(item.product_id, skipLoading());
            if (!latest || !latest.is_active) {
              return { type: 'removed' as const, item };
            }
            const currentVariant = item.variant_id
              ? latest.variants?.find((v: any) => v.id === item.variant_id)
              : null;
            const currentPrice = currentVariant
              ? Number(currentVariant.price)
              : Number(latest.price ?? (latest as any).sale_price);
            if (currentPrice > 0 && Math.abs(currentPrice - item.unit_price) > 0.001) {
              return { type: 'price_changed' as const, item, currentPrice };
            }
            return null;
          } catch {
            return null;
          }
        })
      );

      if (cancelled) return;

      const warnings: string[] = [];
      for (const result of results) {
        if (!result) continue;
        if (result.type === 'removed') {
          cart.removeItem(result.item.cart_key);
          warnings.push(`"${result.item.product.name}" foi removido (produto inativo).`);
        } else if (result.type === 'price_changed') {
          const { item, currentPrice } = result;
          warnings.push(
            `"${item.product.name}"${item.variant_label ? ` (${item.variant_label})` : ''}: preço atualizado de ${formatCurrency(item.unit_price)} para ${formatCurrency(currentPrice)}.`,
          );
        }
      }

      if (warnings.length > 0) {
        setDialog({
          visible: true,
          type: 'warning',
          title: 'Carrinho atualizado',
          message: warnings.join('\n\n'),
          confirmText: 'Entendi',
          cancelText: '',
          onConfirm: () => setDialog(d => ({ ...d, visible: false })),
        });
      }
    })();

    return () => { cancelled = true; };
  }, []);

  /**
   * Calcular desconto disponível quando mudar método de pagamento
   */
  useEffect(() => {
    if (!selectedMethod || selectedMethod === 'MIXED' || isMixedMode) {
      setAvailableDiscount(null);
      return;
    }

    const discount = paymentDiscounts.find(
      d => d.payment_method === selectedMethod && d.is_active
    );
    setAvailableDiscount(discount || null);
  }, [selectedMethod, paymentDiscounts, isMixedMode]);

  /**

  /**
   * Carregar dados do cliente
   */
  const loadCustomer = async () => {
    if (!cart.customer_id) return;

    try {
      setLoadingCustomer(true);
      const data = await getCustomerById(cart.customer_id);
      setCustomer(data);
    } catch (error: any) {
      const is404 = errorStatus(error) === 404;
      if (is404) {
        // Cliente não existe mais (DB recriado ou excluído) — limpa silenciosamente
        cart.setCustomer(undefined);
        setCustomer(null);
        return;
      }
      console.error('Erro ao carregar cliente:', error);
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Erro',
        message: 'Não foi possível carregar dados do cliente',
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
    } finally {
      setLoadingCustomer(false);
    }
  };

  /**
   * Formatar entrada de valor
   */
  const formatMoneyInput = (text: string): string => {
    // Remove tudo exceto números
    const numbers = text.replace(/\D/g, '');

    if (!numbers) return '';

    // Converte para número com centavos
    const value = parseFloat(numbers) / 100;

    // Formata como moeda sem o símbolo R$
    return value.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  /**
   * Parse do valor formatado para número
   */
  const parseMoneyInput = (text: string): number => {
    const numbers = text.replace(/\D/g, '');
    return parseFloat(numbers) / 100;
  };

  /**
   * Calcular total com desconto para um método específico
   * Usado para evitar race condition do useEffect
   */
  const calculateTotalWithDiscount = (method: PaymentMethod): number => {
    // o que a forma de pagamento cobre já desconta a parte paga com pontos (cashback) e com vale-compras
    const afterPoints = (value: number) => Math.max(0, roundCents(value - creditUse));

    if (isMixedMode || voucherUse > 0) {
      return afterPoints(cart.total);
    }

    const discount = paymentDiscounts.find(
      d => d.payment_method === method && d.is_active
    );

    if (discount) {
      return afterPoints(cart.total - discountInCents(cart.total, discount.discount_percentage));
    }

    return afterPoints(cart.total);
  };

  // parte da venda no crediário, em "2 métodos" (uma só: a segunda soma na primeira, com o mesmo plano de parcelas)
  const fiadoPart = cart.payments.find((p) => p.method === PaymentMethod.ON_ACCOUNT);
  const addPart = (method: PaymentMethod, amount: number) => {
    if (method !== PaymentMethod.ON_ACCOUNT) { cart.addPayment(method, amount, installments); return; }
    const total = roundCents(amount + (fiadoPart?.amount ?? 0));
    const times = fiadoPart ? Math.min(fiadoPart.installments || 1, maxFiadoInstallments(total)) : 1;
    if (fiadoPart) cart.removePayment(cart.payments.indexOf(fiadoPart));
    setFiadoInstallments(times);
    cart.addPayment(method, total, times);
  };

  /**
   * Adicionar pagamento
   */
  const handleAddPayment = () => {
    // Se não está no modo misto, mostrar aviso
    if (!isMixedMode) {
      setDialog({
        visible: true,
        type: 'info',
        title: 'Modo de pagamento',
        message: 'Para pagamento único, toque diretamente no botão PIX, Cartão ou Dinheiro. Use "2 Métodos" apenas para dividir o pagamento.',
        confirmText: 'Entendi',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
      return;
    }

    const amount = parseMoneyInput(paymentAmount);

    if (isNaN(amount) || amount <= 0) {
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Valor inválido',
        message: 'Digite um valor válido para o pagamento',
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
      haptics.warning();
      return;
    }

    // selectedMethod deve ser um PaymentMethod válido no modo misto
    if (!selectedMethod || selectedMethod === 'MIXED') {
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Selecione a forma',
        message: 'Escolha PIX, Cartão ou Dinheiro para adicionar o pagamento.',
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
      return;
    }

    // Crediário também precisa de cliente aqui: antes aceitava e só falhava ao confirmar a venda
    if (selectedMethod === PaymentMethod.ON_ACCOUNT && !cart.customer_id) {
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Crediário precisa de cliente',
        message: 'Escolha a cliente que vai pagar depois.',
        confirmText: 'Escolher cliente',
        cancelText: 'Agora não',
        onConfirm: () => { setDialog((d) => ({ ...d, visible: false })); setCustomerModalVisible(true); },
      });
      return;
    }

    // Verificar se excede total
    const totalRemaining = remainingToPay;

    if (exceedsBalance(amount, totalRemaining)) {
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Valor excede total',
        message: `O pagamento excede o valor restante. Deseja adicionar ${formatCurrency(totalRemaining)}?`,
        confirmText: 'Adicionar',
        cancelText: 'Cancelar',
        onConfirm: () => {
          addPart(selectedMethod, totalRemaining);
          setPaymentAmount('');
          setCashReceived('');
          haptics.success();
          setDialog((d) => ({ ...d, visible: false }));
        },
      });
      return;
    }

    // Adicionar pagamento
    addPart(selectedMethod, amount);
    setPaymentAmount('');
    setCashReceived('');
    haptics.light();
  };

  /**
   * Remover pagamento
   */
  const handleRemovePayment = (index: number) => {
    haptics.light();
    cart.removePayment(index);
  };

  // dinheiro na mão: a parte da venda paga em dinheiro x o que a cliente entregou (falta ou troco)
  const cashPart = sumPaid(cart.payments.filter((p) => p.method === PaymentMethod.CASH).map((p) => p.amount));
  const cashReceivedValue = cashReceived ? parseMoneyInput(cashReceived) : null;
  const cash = cashDelivery(cashPart, cashReceivedValue);

  /** A cliente deu menos em dinheiro: vira pagamento em 2 meios já com o que ela entregou, sem digitar de novo. */
  const splitCashShort = () => {
    if (!cashReceivedValue) return;
    cart.clearPayments();
    setPendingCreditCard(false);
    setPendingFiado(false);
    setPendingTerminal(false);
    setIsMixedMode(true);
    setSelectedMethod(null);
    cart.addPayment(PaymentMethod.CASH, cashReceivedValue, 1);
    setPaymentAmount('');
    haptics.selection();
  };

  /**
   * Crediário: parcelas, intervalo e primeiro vencimento. O mesmo bloco vale para a venda toda no crediário e para a parte dele
   * em "2 métodos" (antes, dividindo o pagamento, saía sempre 1 vez para daqui a um mês, sem perguntar).
   */
  const fiadoPlanBlock = (total: number, onInstallments: (n: number) => void, part = false) => {
    const values = splitAmount(total, fiadoInstallments);
    const dates = dueDates(fiadoFirstDue, fiadoInstallments, fiadoInterval);
    return (
      <View style={styles.installmentPicker}>
        <View style={styles.installmentPickerHeader}>
          <View style={styles.installmentPickerIconWrap}>
            <Ionicons name="book-outline" size={14} color={brandingColors.primary} />
          </View>
          <View style={styles.installmentPickerHeaderText}>
            <Text style={styles.installmentPickerLabel}>Crediário para {customer?.full_name || 'a cliente'}</Text>
            <Text style={styles.installmentPickerHint}>{part ? `Em quantas vezes ela vai pagar os ${formatCurrency(total)}` : 'Em quantas vezes ela vai pagar'}</Text>
          </View>
        </View>
        <View style={styles.installmentGrid}>
            {installmentOptions.map((opt) => {
              const tooMany = opt.value > maxFiadoInstallments(total);
              return (
              <TouchableOpacity
                key={opt.value}
                disabled={tooMany}
                style={[styles.installmentChip, fiadoInstallments === opt.value && styles.installmentChipActive, tooMany && { opacity: 0.4 }]}
                accessibilityRole="radio"
                accessibilityState={{ selected: fiadoInstallments === opt.value, disabled: tooMany }}
                onPress={() => {
                  setFiadoInstallments(opt.value);
                  onInstallments(opt.value);
                  haptics.selection();
                }}
              >
                <Text style={[styles.installmentChipText, fiadoInstallments === opt.value && styles.installmentChipTextActive]}>
                  {opt.value === 1 ? '1 vez' : opt.label}
                </Text>
                {opt.value > 1 && (
                  <Text style={[styles.installmentChipSub, fiadoInstallments === opt.value && styles.installmentChipSubActive]}>
                    {/* a parcela de verdade (a sobra dos centavos vai na última, como o servidor grava) */}
                    {formatCurrency(splitAmount(total, opt.value)[0])}
                  </Text>
                )}
              </TouchableOpacity>
              );
            })}
        </View>
        {maxFiadoInstallments(total) < 12 && (
          <Text style={styles.installmentPickerHint}>Parcela mínima R$ 1,00</Text>
        )}
        {fiadoInstallments > 1 && (
          <View style={[styles.installmentChipsRow, { marginTop: 10 }]}>
            {FIADO_INTERVALS.map((iv) => (
              <TouchableOpacity
                key={iv.value}
                style={[styles.installmentChip, fiadoInterval === iv.value && styles.installmentChipActive]}
                onPress={() => { setFiadoInterval(iv.value); setFiadoFirstDue(defaultFirstDue(iv.value)); haptics.selection(); }}
              >
                <Text style={[styles.installmentChipText, fiadoInterval === iv.value && styles.installmentChipTextActive]}>{iv.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
        <View style={{ marginTop: 10 }}>
          <DateTimeInput
            label={fiadoInstallments > 1 ? 'Primeiro vencimento' : 'Vencimento'}
            mode="date"
            value={fiadoFirstDue}
            minimumDate={new Date()}
            onChange={(d) => { if (d) setFiadoFirstDue(d); }}
          />
        </View>
        <Text style={[styles.installmentPickerHint, { marginTop: 8 }]}>
          {values.map((v, k) => `${dates[k].toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}: ${formatCurrency(v)}`).join('  ·  ')}
        </Text>

      </View>
    );
  };

  /**
   * Preencher valor restante
   */
  const handleFillRemaining = () => {
    setPaymentAmount(formatMoneyInput(centsDigits(Math.max(0, remainingToPay))));
    haptics.light();
  };

  /**
   * Gera QR Code PIX sem criar venda.
   * Venda só é criada após operador confirmar o recebimento em pix-checkout.
   */
  const executePixGenerateQR = async (totalAmount: number) => {
    setLoading(true);
    try {
      const result = await pixGenerateQR(totalAmount);
      haptics.success();
      // Não limpa o carrinho aqui — ele é necessário em pix-checkout para criar a venda na confirmação
      router.replace({
        pathname: '/(tabs)/pdv/pix-checkout',
        params: {
          amount: String(totalAmount),
          payment_id: result.payment_id ?? '',
          qr_code: result.qr_code,
          qr_code_base64: result.qr_code_base64,
          expires_at: result.expires_at ?? '',
          is_generic: String(result.is_generic ?? true),
        },
      });
    } catch (error: any) {
      haptics.error();
      const detail: string = parseApiError(error);
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Erro ao gerar PIX',
        message: detail || 'Erro ao gerar QR Code PIX. Tente novamente.',
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog(d => ({ ...d, visible: false })),
      });
    } finally {
      setLoading(false);
    }
  };

  /**
   * Executa envio para maquininha após confirmação do operador
   */
  const executeTerminalStart = async (saleData: any) => {
    if (!selectedTerminal) return;
    setLoading(true);
    try {
      const result = await terminalStart({
        ...saleData,
        terminal_id: selectedTerminal.id,
        payment_type: terminalPaymentType,
        installments: terminalInstallments,
        items: saleData.items.map((i: any) => ({ ...i, discount_amount: i.discount_amount ?? 0 })),
      });
      haptics.success();
      invalidateProductQueries();
      skipEmptyCartRedirect.current = true;
      cart.clear();
      router.replace({
        pathname: '/(tabs)/pdv/terminal-checkout',
        params: {
          sale_id: String(result.sale_id),
          amount: String(result.total_amount),
          sale_number: result.sale_number,
          terminal_name: `${result.terminal_name} (${result.provider})`,
          payment_type: terminalPaymentType,
          installments: String(terminalInstallments),
        },
      });
    } catch (err: any) {
      haptics.error();
      const detail = parseApiError(err);
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Erro na maquininha',
        message: detail,
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog(d => ({ ...d, visible: false })),
      });
    } finally {
      setLoading(false);
    }
  };

  /**
   * Finalizar venda
   */
  const handleFinalizeSale = async () => {
    // Validação completa usando validation utils
    const validation = creditCoversAll
      ? (cart.items.length > 0 ? { isValid: true, errors: [] as string[] } : { isValid: false, errors: ['O carrinho está vazio'] })
      : validateCheckout(cart.items, cart.payments, finalTotal);

    if (!validation.isValid) {
      haptics.error();
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Validação falhou',
        message: formatValidationErrors(validation.errors),
        confirmText: 'Revisar',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
      return;
    }

    // Validação adicional: pagamento deve cobrir total
    if (remainingToPay > 0) {
      haptics.warning();
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Pagamento incompleto',
        message: `Valor pago: ${formatCurrency(cart.totalPaid)}\nTotal: ${formatCurrency(finalTotal)}\n\nO valor pago deve cobrir o total da venda`,
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
      return;
    }

    haptics.heavy();
    setLoading(true);

    try {
      // condicional: as peças já saíram do estoque quando o envio foi montado (o servidor usa as reservadas dele)
      const stockChecks = await Promise.all(
        (isConditional ? [] : cart.items).map(async (item) => {
          const itemLabel = item.variant_label
            ? `${item.product.name} (${item.variant_label})`
            : item.product.name;

          let latestProduct: any;
          try {
            latestProduct = await getProductById(item.product_id, skipLoading());
          } catch (error: any) {
            const detail = parseApiError(error);
            throw new Error(`Não foi possível validar estoque de ${itemLabel}. ${detail}`);
          }

          const latestVariant = item.variant_id
            ? latestProduct?.variants?.find((variant: any) => variant?.id === item.variant_id)
            : undefined;
          const availableStock = item.variant_id
            ? Number(latestVariant?.current_stock ?? 0)
            : Number(latestProduct?.current_stock ?? 0);

          return {
            item,
            itemLabel,
            availableStock,
          };
        })
      );

      const unavailableItem = stockChecks.find(({ item, availableStock }) => item.quantity > availableStock);

      if (unavailableItem) {
        haptics.warning();
        setDialog({
          visible: true,
          type: 'warning',
          title: 'Estoque insuficiente',
          message: `${unavailableItem.itemLabel}: disponível ${unavailableItem.availableStock}, solicitado ${unavailableItem.item.quantity}.`,
          confirmText: 'Voltar ao carrinho',
          cancelText: 'Fechar',
          onConfirm: () => {
            setDialog((d) => ({ ...d, visible: false }));
            router.back();
          },
        });
        return;
      }

      // Mapear items para formato da API
      const items = cart.items.map(item => ({
        product_id: item.product_id,
        ...(item.variant_id ? { variant_id: item.variant_id } : {}),
        quantity: item.quantity,
        unit_price: item.unit_price,
        discount_amount: item.discount,
      }));

      // Mapear payments para formato da API
      const payments = cart.payments.map(p => ({
        payment_method: p.method,
        amount: p.amount,
        installments: p.installments || 1,
        // crediário: vencimentos escolhidos na tela (na venda toda ou só na parte do crediário)
        ...(p.method === PaymentMethod.ON_ACCOUNT ? { first_due_date: dateToIso(fiadoFirstDue), interval_days: fiadoInterval } : {}),
      }));

      // parte paga com pontos (cashback): o servidor tira os pontos e não conta essa parte para ganhar pontos novos
      if (pointsUse > 0) {
        payments.push({ payment_method: 'loyalty_points' as any, amount: pointsUse, installments: 1 });
      }

      // vale-compras (só administrador): o servidor grava o motivo na venda e a parte do vale vira linha própria no Resultado do mês
      if (voucherUse > 0 && canUseVoucher) {
        payments.push({ payment_method: 'voucher', amount: voucherUse, installments: 1, payment_reference: voucherNote.trim() } as any);
      }

      // Determinar método de pagamento principal
      // Se há múltiplos pagamentos, usa o de maior valor
      const mainPaymentMethod = cart.payments.length > 0
        ? cart.payments.reduce((prev, current) =>
            (current.amount > prev.amount) ? current : prev
          ).method
        : (voucherUse > pointsUse ? ('voucher' as any) : pointsUse > 0 ? ('loyalty_points' as any) : PaymentMethod.CASH);

      // Preparar dados da venda
      const saleData: any = {
        payment_method: mainPaymentMethod,
        items,
        payments,
        discount_amount: cart.discount,
        tax_amount: 0,
        notes: cart.notes,
      };
      if (cart.gifts.length > 0) {
        saleData.gifts = cart.gifts.map((g) => ({ variant_id: g.variant_id, quantity: g.quantity }));
      }

      // Adicionar customer_id apenas se houver cliente selecionado
      if (cart.customer_id) {
        saleData.customer_id = cart.customer_id;
      }

      // troco: guardado antes de limpar o carrinho (é o que a cliente entregou menos a parte em dinheiro)
      const change = cash.change;

      // Venda de um envio condicional: UMA chamada que cria a venda das peças que ficaram E devolve ao estoque as que
      // não foram vendidas (tudo ou nada: se o pagamento falhar, nada é gravado e o envio continua aberto).
      if (isConditional) {
        if (!conditionalShipment || !conditionalDrafts) {
          setDialog({
            visible: true,
            type: 'warning',
            title: 'Envio não carregou',
            message: 'Volte ao envio e toque em "Concluir e vender" de novo.',
            confirmText: 'Voltar ao envio',
            cancelText: '',
            onConfirm: () => { setDialog((d) => ({ ...d, visible: false })); router.replace(exitRoute as any); },
          });
          return;
        }
        processReturnMutation.mutate(
          {
            items: returnItems(conditionalShipment.items, conditionalDrafts),
            create_sale: true,
            payments,
            discount_amount: cart.discount,
            notes: cart.notes,
          },
          {
            onSuccess: (shipment) => {
              haptics.success();
              // devolução mexe em estoque, vendas, despesas e cliente: atualiza tudo
              queryClient.invalidateQueries();
              resetConditionalDraft(conditionalId as number);
              skipEmptyCartRedirect.current = true;
              cart.clear();
              if (shipment?.sale_number) {
                dismissKeyboard();   // web: tira o foco do botão antes de a tela sair (senão o navegador avisa de aria-hidden com foco dentro)
                router.replace({
                  pathname: '/checkout/success',
                  params: {
                    sale_number: shipment.sale_number,
                    from: 'conditional',
                    ...(change > 0 ? { change: change.toFixed(2) } : {}),
                  },
                });
              } else {
                router.replace(exitRoute as any);
              }
            },
            onError: (error: any) => {
              haptics.error();
              const detail = parseApiError(error);
              const text = typeof detail === 'string' && detail ? detail : 'Erro ao concluir o envio.';
              // recusa do servidor (4xx): nada foi gravado. Rede caída ou erro 5xx: pode ter concluído e só a resposta se perdeu.
              // O interceptor do api.ts entrega `status` no erro, não `response`.
              const refused = error?.status >= 400 && error?.status < 500;
              const tail = refused
                ? '\n\nNada foi salvo: o envio continua aberto e as peças continuam como estavam.'
                : '\n\nNão deu para confirmar. Veja em Condicionais se o envio foi concluído antes de tentar de novo.';
              setDialog({
                visible: true,
                type: 'danger',
                title: 'Não foi possível concluir',
                message: `${text}${tail}`,
                confirmText: 'OK',
                cancelText: '',
                onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
              });
            },
          },
        );
        return;
      }

      // PIX direto: sem maquininha selecionada → QR no app, confirmação manual
      const isPixOnly =
        cart.payments.length === 1 &&
        cart.payments[0].method === PaymentMethod.PIX &&
        !selectedTerminal &&
        FEATURES.pixIntegrado;

      // PIX: confirmar antes de gerar QR Code (ação irreversível — cria venda PENDING)
      if (isPixOnly) {
        setLoading(false);
        setDialog({
          visible: true,
          type: 'info',
          title: 'Confirmar Pagamento PIX',
          message: `Será gerado um QR Code para ${formatCurrency(finalTotal)}.\n\nA venda só será registrada após confirmar o recebimento.`,
          confirmText: 'Gerar QR Code',
          cancelText: 'Cancelar',
          onConfirm: () => {
            setDialog(d => ({ ...d, visible: false }));
            executePixGenerateQR(finalTotal);
          },
        });
        return;
      }

      const isTerminalPayment = !!selectedTerminal && (
        cart.payments.length === 1 &&
        (cart.payments[0].method === PaymentMethod.CREDIT_CARD ||
         cart.payments[0].method === PaymentMethod.DEBIT_CARD ||
         cart.payments[0].method === PaymentMethod.PIX)
      ) && !isMixedMode;

      if (isTerminalPayment && selectedTerminal) {
        const payLabel = terminalPaymentType === 'credit_card'
          ? terminalInstallments > 1
            ? `Crédito ${terminalInstallments}x de ${formatCurrency(finalTotal / terminalInstallments)}`
            : 'Crédito à vista'
          : terminalPaymentType === 'debit_card'
            ? 'Débito à vista'
            : 'PIX';
        const pixNote = terminalPaymentType === 'pix'
          ? '\n\nO QR Code PIX será exibido na maquininha. Aguarde o cliente escanear.'
          : '\n\nO cliente precisará pagar na maquininha.';
        setLoading(false);
        setDialog({
          visible: true,
          type: 'info',
          title: 'Enviar para Maquininha',
          message: `Cobrança de ${formatCurrency(finalTotal)} (${payLabel}) será enviada para "${selectedTerminal.name}".${pixNote}`,
          confirmText: 'Enviar para maquininha',
          cancelText: 'Cancelar',
          onConfirm: () => {
            setDialog(d => ({ ...d, visible: false }));
            executeTerminalStart(saleData);
          },
        });
        return;
      }

      // Demais métodos de pagamento: fluxo normal
      createSaleMutation.mutate(saleData, {
        onSuccess: (sale) => {
          haptics.success();

          invalidateProductQueries();

          // Limpar carrinho
          skipEmptyCartRedirect.current = true;
          cart.clear();

          // Navegar para tela de sucesso com troco (se houver)
          dismissKeyboard();   // web: tira o foco do botão antes de a tela sair (senão o navegador avisa de aria-hidden com foco dentro)
          router.replace({
            pathname: '/checkout/success',
            params: {
              sale_number: sale.sale_number,
              ...(change > 0 ? { change: change.toFixed(2) } : {}),
            }
          });
        },
        onError: (error: any) => {
          haptics.error();
          console.error('Erro ao finalizar venda:', error);

          const detail: string = parseApiError(error);
          const isStockError = detail.toLowerCase().includes('estoque insuficiente');

          const title = isStockError ? 'Estoque insuficiente' : 'Erro ao finalizar';
          const message = detail
            ? isStockError
              ? `${detail}\n\nVolte ao carrinho e ajuste a quantidade.`
              : detail
            : 'Erro ao processar venda. Tente novamente.';

          setDialog({
            visible: true,
            type: 'danger',
            title,
            message,
            confirmText: isStockError ? 'Voltar ao carrinho' : 'OK',
            cancelText: isStockError ? 'Fechar' : '',
            onConfirm: () => {
              setDialog((d) => ({ ...d, visible: false }));
              if (isStockError) router.back();
            },
          });
        },
      });

    } catch (error: any) {
      console.error('Erro inesperado:', error);
      haptics.error();

      const message = error?.message || 'Erro ao validar estoque antes da venda. Tente novamente.';
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Erro ao validar venda',
        message,
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
    } finally {
      setLoading(false);
    }
  };

  /**
   * Verificar se deve mostrar seletor de parcelas
   */
  const showInstallments = selectedMethod === PaymentMethod.CREDIT_CARD;

  /**
   * Verificar se há pagamento em dinheiro
   */
  const hasCashPayment = cart.payments.some(p => p.method === PaymentMethod.CASH);

  /**
   * Obter label do método de pagamento
   */
  const getPaymentMethodLabel = (method: PaymentMethod): string => {
    return paymentMethods.find(m => m.value === method)?.label || method;
  };


  // condicional: diz o que a venda leva e o que acontece com o resto ao concluir (a garantia de que nada se perde)
  const conditionalCounts = conditionalShipment && conditionalDrafts ? decisionCounts(conditionalShipment.items, conditionalDrafts) : null;
  const conditionalBlock = isConditional && conditionalCounts ? (
    <View style={styles.conditionalNote} accessibilityRole="summary">
      <Ionicons name="bag-handle-outline" size={20} color={brandingColors.primary} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.conditionalNoteTitle}>
          {`Condicional #${conditionalId}${conditionalShipment?.customer_name ? ` de ${conditionalShipment.customer_name}` : ''}`}
        </Text>
        <Text style={styles.conditionalNoteText}>{checkoutNote(conditionalCounts)}</Text>
      </View>
    </View>
  ) : null;

  const itemsOpen = isDesktop || showItems;
  const summaryBlock = (<>
          {/* Resumo: uma linha no celular (as peças abrem se tocar); no notebook a lista fica aberta */}
          <View style={styles.card}>
            <View style={styles.cardContent}>
              <View style={styles.sectionHeader}>
                <TouchableOpacity
                  style={{ flex: 1 }}
                  disabled={isDesktop}
                  onPress={() => setShowItems((v) => !v)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: itemsOpen }}
                  accessibilityLabel={itemsOpen ? 'Esconder as peças' : 'Ver as peças'}
                >
                  <Text style={styles.sectionTitle}>
                    {cart.itemCount} {cart.itemCount === 1 ? 'peça' : 'peças'} · {formatCurrency(cart.subtotal)}
                  </Text>
                  {!isDesktop && (
                    <View style={styles.summaryToggle}>
                      <Text style={styles.summaryToggleText}>{itemsOpen ? 'Esconder as peças' : 'Ver as peças'}</Text>
                      <Ionicons name={itemsOpen ? 'chevron-up' : 'chevron-down'} size={14} color={brandingColors.primary} />
                    </View>
                  )}
                </TouchableOpacity>
                <AppButton
                  variant="outlined"
                  size="sm"
                  icon="create-outline"
                  label="Editar"
                  onPress={handleGoBack}
                  style={styles.editCartButton}
                />
              </View>

              {itemsOpen && (
                <View style={{ marginTop: 8 }}>
              {cart.items.map((item, index) => (
                <View key={item.cart_key ?? `${item.product_id}-${item.variant_id ?? 'base'}-${index}`}>
                  {index > 0 && <View style={styles.itemDivider} />}
                  <View style={styles.cartItem}>
                    <View style={styles.cartItemInfo}>
                      <Text style={styles.cartItemName} numberOfLines={2}>
                        {item.product.name}
                      </Text>
                      {item.variant_label ? (
                        <Text style={styles.cartItemVariant} numberOfLines={1}>
                          {item.variant_label}
                        </Text>
                      ) : null}
                      <Text style={styles.cartItemQty}>
                        {item.quantity}x {formatCurrency(item.unit_price)}
                      </Text>
                      {item.discount > 0 ? (
                        <Text style={[styles.cartItemQty, styles.discountText]}>
                          desconto de {formatCurrency(item.discount)}
                        </Text>
                      ) : null}
                    </View>
                    <Text style={styles.cartItemTotal}>
                      {formatCurrency(item.quantity * item.unit_price - item.discount)}
                    </Text>
                  </View>
                </View>
              ))}
                </View>
              )}
            </View>
          </View>

</>);
  const customerBlock = (<>
          {/* 8. Cliente: dá para escolher ou trocar aqui mesmo, sem voltar ao carrinho */}
          <View style={styles.section}>
            <Text style={styles.label}>Cliente</Text>
            {cart.customer_id ? (
              loadingCustomer ? (
                <ActivityIndicator size="small" style={styles.loader} />
              ) : customer ? (
                <View style={styles.customerCard}>
                  <View style={styles.customerInfo}>
                    <Ionicons name="person" size={20} color={brandingColors.primary} />
                    <View style={styles.customerDetails}>
                      <Text style={styles.customerName}>{customer.full_name}</Text>
                      {!!customer.phone && (
                        <Text style={styles.customerPhone}>{customer.phone}</Text>
                      )}
                    </View>
                  </View>
                  {/* condicional: a venda é da cliente que recebeu o envio (crediário e pontos são dela) */}
                  {!isConditional && <AppButton variant="text" size="sm" label="Trocar" onPress={() => setCustomerModalVisible(true)} />}
                </View>
              ) : null
            ) : (
              <TouchableOpacity
                style={styles.customerPick}
                onPress={() => setCustomerModalVisible(true)}
                accessibilityRole="button"
              >
                <Ionicons name="person-add-outline" size={20} color={brandingColors.primary} />
                <Text style={styles.customerPickText}>Escolher cliente (opcional)</Text>
                <Ionicons name="chevron-forward" size={16} color={Colors.light.textTertiary} />
              </TouchableOpacity>
            )}
          </View>

</>);
  const loyaltyBlock = (<>
          {/* Pontos de fidelidade como pagamento (cashback): só com cliente e sem integração de maquininha/PIX */}
          {cart.customer_id && customer && !FEATURES.maquininhas && !FEATURES.pixIntegrado && (
            <View style={styles.section}>
              <LoyaltyRedeemCard
                customerId={cart.customer_id}
                customerName={customer.full_name}
                payable={Math.max(0, Math.round((finalTotalBeforePoints - voucherUse) * 100) / 100)}
                value={pointsUse}
                onChange={setPointsUse}
              />
            </View>
          )}

          {/* Vale-compras: só administrador, e não no envio condicional (o servidor recusa) */}
          {canUseVoucher && (
            <View style={styles.section}>
              <VoucherCard
                payable={Math.max(0, Math.round((cart.total - pointsUse) * 100) / 100)}
                value={voucherUse}
                note={voucherNote}
                onApply={applyVoucher}
                onRemove={removeVoucher}
              />
            </View>
          )}


</>);
  const paymentBlock = (<>
          {/* Formas de Pagamento */}
          <View style={styles.section}>
            <Text style={styles.label}>Formas de Pagamento</Text>

            {/* Chips de seleção sempre visíveis (exceto em modo misto) */}
            {!isMixedMode && (
              <View style={styles.paymentMethodsContainer}>
                {paymentMethods.filter(m => m.value !== 'MIXED').map((method) => {
                  const isSelected = cart.payments.length > 0
                    ? cart.payments[0].method === method.value
                    : (pendingCreditCard && method.value === PaymentMethod.CREDIT_CARD)
                      || (pendingFiado && method.value === PaymentMethod.ON_ACCOUNT);

                  return (
                    <TouchableOpacity
                      key={method.value}
                      style={[styles.paymentMethodChip, isSelected && styles.paymentMethodChipActive]}
                      onPress={() => {
                        // Se já está selecionado com pagamento, não fazer nada
                        if (isSelected && cart.payments.length > 0) {
                          return;
                        }

                        // Maquininha: mostrar seletor de terminal
                        if (method.value === 'TERMINAL') {
                          if (cart.payments.length > 0) cart.clearPayments();
                          setPendingTerminal(true);
                          setPendingCreditCard(false);
                          setTerminalPaymentType('pix');
                          setTerminalInstallments(1);
                          setSelectedTerminal(null);
                          loadTerminals();
                          haptics.selection();
                          return;
                        }

                        const paymentMethod = method.value as PaymentMethod;
                        setPendingFiado(false);

                        // Crediário: precisa de cliente; já vale em 1 vez e as vezes/vencimento mudam o pagamento na hora
                        if (paymentMethod === PaymentMethod.ON_ACCOUNT) {
                          if (!cart.customer_id) {
                            setDialog({
                              visible: true,
                              type: 'warning',
                              title: 'Crediário precisa de cliente',
                              message: 'Escolha a cliente que vai pagar depois.',
                              confirmText: 'Escolher cliente',
                              cancelText: 'Agora não',
                              onConfirm: () => { setDialog(d => ({ ...d, visible: false })); setCustomerModalVisible(true); },
                            });
                            return;
                          }
                          cart.clearPayments();
                          cart.addPayment(PaymentMethod.ON_ACCOUNT, calculateTotalWithDiscount(PaymentMethod.ON_ACCOUNT), fiadoInstallments);
                          setPendingCreditCard(false);
                          setPendingTerminal(false);
                          setSelectedMethod(paymentMethod);
                          setPendingFiado(true);
                          haptics.selection();
                          return;
                        }

                        // Cartão de crédito: já vale à vista; tocar numa parcela troca o pagamento (um botão só de confirmar, embaixo)
                        if (paymentMethod === PaymentMethod.CREDIT_CARD) {
                          cart.clearPayments();
                          cart.addPayment(PaymentMethod.CREDIT_CARD, calculateTotalWithDiscount(PaymentMethod.CREDIT_CARD), 1);
                          setSelectedMethod(paymentMethod);
                          setInstallments(1);
                          setTerminalPaymentType('credit_card');
                          setPendingCreditCard(true);
                          setPendingTerminal(false);
                          loadTerminals();
                          haptics.selection();
                          return;
                        }

                        // Débito, dinheiro e PIX: tocar numa forma troca o pagamento pelo total dela (com o desconto dela).
                        // Antes o débito somava em cima do pagamento anterior e abria "Pagamento completo".
                        setPendingCreditCard(false);
                        setPendingTerminal(false);
                        setSelectedMethod(paymentMethod);
                        if (paymentMethod === PaymentMethod.DEBIT_CARD) {
                          // débito: maquininha Cielo, sem parcelas
                          setTerminalPaymentType('debit_card');
                          setTerminalInstallments(1);
                          loadTerminals();
                        }
                        cart.clearPayments();
                        const value = calculateTotalWithDiscount(paymentMethod);
                        if (value > 0) cart.addPayment(paymentMethod, value, 1);
                        haptics.success();
                      }}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: isSelected, checked: isSelected }}
                      accessibilityLabel={isSelected ? `${method.label}, escolhido` : method.label}
                    >
                      {/* escolhido = ícone de ✓ além da cor (a cor sozinha não basta) */}
                      <Ionicons
                        name={isSelected ? 'checkmark-circle' : (method.icon as any)}
                        size={18}
                        color={isSelected ? brandingColors.primary : Colors.light.textSecondary}
                      />
                      <Text style={[styles.paymentMethodChipText, isSelected && styles.paymentMethodChipTextActive]}>
                        {method.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}

                {/* sempre à mão: a cliente pode decidir dividir depois de escolher uma forma */}
                {(
                  <TouchableOpacity
                    style={[styles.paymentMethodChip, styles.mixedModeButton]}
                    accessibilityRole="button"
                    onPress={() => {
                      cart.clearPayments();
                      setPendingCreditCard(false);
                      setPendingFiado(false);
                      setPendingTerminal(false);
                      setIsMixedMode(true);
                      setSelectedMethod(null);
                      haptics.selection();
                    }}
                  >
                    <Ionicons name="swap-horizontal-outline" size={16} color={brandingColors.primary} />
                    <Text style={styles.mixedModeButtonText}>Usar 2 métodos</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}

            {/* Crediário: parcelas, intervalo e primeiro vencimento (modo simples) */}
            {pendingFiado && !isMixedMode && (() => {
              const total = calculateTotalWithDiscount(PaymentMethod.ON_ACCOUNT);
              return fiadoPlanBlock(total, (n) => { cart.clearPayments(); cart.addPayment(PaymentMethod.ON_ACCOUNT, total, n); });
            })()}

            {/* Seletor de parcelas (crédito, modo simples) */}
            {pendingCreditCard && !isMixedMode && (
              <View style={styles.installmentPicker}>
                <View style={styles.installmentPickerHeader}>
                  <View style={styles.installmentPickerIconWrap}>
                    <Ionicons name="card-outline" size={14} color={brandingColors.primary} />
                  </View>
                  <View style={styles.installmentPickerHeaderText}>
                    <Text style={styles.installmentPickerLabel}>Pagamento no cartão</Text>
                    <Text style={styles.installmentPickerHint}>Toque em quantas vezes ela vai pagar</Text>
                  </View>
                </View>
                <View style={styles.installmentGrid}>
                    {installmentOptions.map((opt) => (
                      <TouchableOpacity
                        key={opt.value}
                        style={[styles.installmentChip, installments === opt.value && styles.installmentChipActive]}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: installments === opt.value }}
                        onPress={() => {
                          setInstallments(opt.value);
                          cart.clearPayments();
                          cart.addPayment(PaymentMethod.CREDIT_CARD, calculateTotalWithDiscount(PaymentMethod.CREDIT_CARD), opt.value);
                          haptics.selection();
                        }}
                      >
                        <Text style={[styles.installmentChipText, installments === opt.value && styles.installmentChipTextActive]}>
                          {opt.label}
                        </Text>
                        {opt.value > 1 && (
                          <Text style={[styles.installmentChipSub, installments === opt.value && styles.installmentChipSubActive]}>
                            {formatCurrency(finalTotal / opt.value)}
                          </Text>
                        )}
                      </TouchableOpacity>
                    ))}
                </View>
              </View>
            )}

            {/* Sub-UI da maquininha */}
            {pendingTerminal && !isMixedMode && (
              <View style={styles.installmentPicker}>
                {/* Header */}
                <View style={styles.installmentPickerHeader}>
                  <View style={styles.installmentPickerIconWrap}>
                    <Ionicons name="card-outline" size={14} color={brandingColors.primary} />
                  </View>
                  <View style={styles.installmentPickerHeaderText}>
                    <Text style={styles.installmentPickerLabel}>Pagamento na maquininha</Text>
                    <Text style={styles.installmentPickerHint}>Selecione o tipo e o terminal</Text>
                  </View>
                </View>

                {/* Tipo: Crédito | Débito | PIX */}
                <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                  {(['credit_card', 'debit_card', 'pix'] as const).map((type) => (
                    <TouchableOpacity
                      key={type}
                      style={[styles.installmentChip, terminalPaymentType === type && styles.installmentChipActive, { flex: 1, alignItems: 'center' }]}
                      onPress={() => { setTerminalPaymentType(type); if (type !== 'credit_card') setTerminalInstallments(1); haptics.selection(); }}
                    >
                      <Text style={[styles.installmentChipText, terminalPaymentType === type && styles.installmentChipTextActive]}>
                        {type === 'credit_card' ? 'Crédito' : type === 'debit_card' ? 'Débito' : 'PIX'}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Parcelas (apenas crédito) */}
                {terminalPaymentType === 'credit_card' && (
                  <HScroll showsHorizontalScrollIndicator={false} style={styles.installmentScroll}>
                    <View style={styles.installmentChipsRow}>
                      {installmentOptions.map((opt) => (
                        <TouchableOpacity
                          key={opt.value}
                          style={[styles.installmentChip, terminalInstallments === opt.value && styles.installmentChipActive]}
                          onPress={() => { setTerminalInstallments(opt.value); haptics.selection(); }}
                        >
                          <Text style={[styles.installmentChipText, terminalInstallments === opt.value && styles.installmentChipTextActive]}>
                            {opt.label}
                          </Text>
                          {opt.value > 1 && (
                            <Text style={[styles.installmentChipSub, terminalInstallments === opt.value && styles.installmentChipSubActive]}>
                              {formatCurrency(finalTotal / opt.value)}
                            </Text>
                          )}
                        </TouchableOpacity>
                      ))}
                    </View>
                  </HScroll>
                )}

                {/* Selecionar terminal */}
                <Text style={[styles.installmentPickerHint, { marginTop: 12, marginBottom: 8 }]}>Terminal</Text>
                {loadingTerminals ? (
                  <ActivityIndicator size="small" color={brandingColors.primary} />
                ) : terminals.length === 0 ? (
                  <View style={{ padding: 12, backgroundColor: Colors.light.backgroundSecondary, borderRadius: 8 }}>
                    <Text style={{ color: Colors.light.textSecondary, fontSize: 13, textAlign: 'center' }}>
                      Nenhum terminal configurado.{' '}
                      {FEATURES.maquininhas && (
                        <Text style={{ color: brandingColors.primary }} onPress={() => router.push('/(tabs)/pdv/terminals' as any)}>
                          Adicionar terminal
                        </Text>
                      )}
                    </Text>
                  </View>
                ) : (
                  <HScroll showsHorizontalScrollIndicator={false}>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      {terminals.map((t) => (
                        <TouchableOpacity
                          key={t.id}
                          style={[styles.installmentChip, selectedTerminal?.id === t.id && styles.installmentChipActive]}
                          onPress={() => { setSelectedTerminal(t); haptics.selection(); }}
                        >
                          <Ionicons name="card-outline" size={12} color={selectedTerminal?.id === t.id ? brandingColors.primary : Colors.light.textSecondary} />
                          <Text style={[styles.installmentChipText, selectedTerminal?.id === t.id && styles.installmentChipTextActive]}>
                            {t.name}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </HScroll>
                )}

                {/* Confirmar seleção */}
                <AppButton
                  variant="primary"
                  size="md"
                  fullWidth
                  icon="checkmark-circle-outline"
                  label={selectedTerminal ? `Usar ${selectedTerminal.name}` : 'Selecione um terminal'}
                  disabled={!selectedTerminal}
                  onPress={() => {
                    if (!selectedTerminal) return;
                    const method = terminalPaymentType === 'credit_card'
                      ? PaymentMethod.CREDIT_CARD
                      : terminalPaymentType === 'debit_card'
                        ? PaymentMethod.DEBIT_CARD
                        : PaymentMethod.PIX;
                    cart.addPayment(method, finalTotal, terminalInstallments);
                    setPendingTerminal(false);
                    haptics.success();
                  }}
                  style={{ marginTop: 12 }}
                />
              </View>
            )}

              {/* Modo misto: mostrar inputs para digitar valores */}
              {isMixedMode && (
                <>
                  <View style={styles.mixedModeHeader}>
                    <Text style={styles.mixedModeHelp}>
                      Escolha a forma e digite o valor de cada pagamento.
                    </Text>
                    <AppButton
                      variant="outlined"
                      size="sm"
                      icon="close-outline"
                      label="Cancelar"
                      onPress={() => {
                        setIsMixedMode(false);
                        cart.clearPayments();
                        setSelectedMethod(null);
                        haptics.light();
                      }}
                      style={styles.cancelMixedButton}
                    />
                  </View>

                  {/* Seleção de método no modo misto */}
                  <HScroll
                    
                    showsHorizontalScrollIndicator={false}
                    style={styles.methodsScroll}
                  >
                    {paymentMethods.filter(m => m.value !== 'MIXED').map((method) => (
                      <TouchableOpacity
                        key={method.value}
                        style={[
                          styles.methodChip,
                          selectedMethod === method.value && { backgroundColor: brandingColors.primary + '15', borderColor: brandingColors.primary },
                        ]}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: selectedMethod === method.value, checked: selectedMethod === method.value }}
                        accessibilityLabel={selectedMethod === method.value ? `${method.label}, escolhido` : method.label}
                        onPress={() => {
                          setSelectedMethod(method.value as PaymentMethod);
                          setInstallments(1);
                          haptics.selection();
                        }}
                      >
                        <Ionicons
                          name={selectedMethod === method.value ? 'checkmark-circle' : (method.icon as any)}
                          size={14}
                          color={selectedMethod === method.value ? brandingColors.primary : Colors.light.textSecondary}
                        />
                        <Text style={[
                          styles.methodChipText,
                          selectedMethod === method.value && { color: brandingColors.primary },
                        ]}>
                          {method.label}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </HScroll>

                  {/* Parcelas no modo misto (apenas crédito) */}
                  {selectedMethod === PaymentMethod.CREDIT_CARD && (
                    <View style={styles.installmentPickerMixed}>
                      <Text style={styles.installmentPickerLabel}>Parcelas:</Text>
                      <HScroll showsHorizontalScrollIndicator={false} style={styles.installmentScroll}>
                        <View style={styles.installmentChipsRow}>
                          {installmentOptions.map((opt) => (
                            <TouchableOpacity
                              key={opt.value}
                              style={[styles.installmentChip, installments === opt.value && styles.installmentChipActive]}
                              onPress={() => { setInstallments(opt.value); haptics.selection(); }}
                            >
                              <Text style={[styles.installmentChipText, installments === opt.value && styles.installmentChipTextActive]}>
                                {opt.label}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                      </HScroll>
                    </View>
                  )}

                  {/* Input de valor */}
                  <View style={styles.paymentInputRow}>
                    <View style={styles.paymentInputContainer}>
                      <Text style={styles.inputPrefix}>R$</Text>
                      <TextInput
                        value={paymentAmount}
                        onChangeText={(text) => setPaymentAmount(formatMoneyInput(text))}
                        keyboardType="numeric"
                        style={styles.paymentInput}
                        placeholder="0,00"
                        placeholderTextColor={Colors.light.textTertiary}
                      />
                    </View>
                    <AppButton
                      variant="outlined"
                      size="md"
                      icon="sparkles-outline"
                      label="Preencher"
                      onPress={handleFillRemaining}
                      style={styles.fillButton}
                    />
                  </View>

                  {/* Botão adicionar pagamento */}
                  <AppButton
                    variant="primary"
                    size="lg"
                    fullWidth
                    onPress={handleAddPayment}
                    icon="add-circle-outline"
                    label="Adicionar Pagamento"
                    style={styles.addPaymentButton}
                  />
                </>
              )}

            {/* Lista de pagamentos adicionados - APENAS para modo misto; a parte do crediário pergunta parcelas e vencimento */}
            {isMixedMode && cart.payments.length > 0 && (
                <View style={styles.paymentsListContainer}>
                  <Text style={styles.paymentsListTitle}>
                    Pagamentos adicionados:
                  </Text>
                  {cart.payments.map((payment, index) => (
                    <View key={index} style={styles.paymentItem}>
                      <View style={styles.paymentItemInfo}>
                        <Text style={styles.paymentItemMethod}>
                          {getPaymentMethodLabel(payment.method)}
                        </Text>
                        <Text style={styles.paymentItemDetail}>
                          {payment.installments > 1
                            ? `${payment.installments}x de ${formatCurrency(payment.amount / payment.installments)}`
                            : formatCurrency(payment.amount)
                          }
                        </Text>
                      </View>
                      <TouchableOpacity
                        onPress={() => handleRemovePayment(index)}
                        style={styles.deletePaymentBtn}
                      >
                        <Ionicons name="trash-outline" size={20} color={Colors.light.error} />
                      </TouchableOpacity>
                    </View>
                  ))}
                  {!!fiadoPart && fiadoPlanBlock(fiadoPart.amount, (n) => cart.setPaymentInstallments(PaymentMethod.ON_ACCOUNT, n), true)}
                </View>
              )}
          </View>


</>);
  const cashBlock = (<>
          {/* Cálculo de Troco (se tiver dinheiro) */}
          {hasCashPayment && (
            <View style={styles.section}>
              <Text style={styles.label}>Quanto a cliente entregou em dinheiro?</Text>

              <View style={styles.cashInputContainer}>
                <Text style={styles.inputPrefix}>R$</Text>
                <TextInput
                  value={cashReceived}
                  onChangeText={(text) => setCashReceived(formatMoneyInput(text))}
                  keyboardType="numeric"
                  accessibilityLabel="Valor entregue pela cliente em dinheiro"
                  style={styles.cashInput}
                  placeholder="0,00"
                  placeholderTextColor={Colors.light.textTertiary}
                />
              </View>

              {!!cashReceived && cash.short <= 0 && (
                <View style={styles.changeContainer}>
                  <Text style={styles.changeLabel}>Troco:</Text>
                  <Money style={styles.changeValue} value={cash.change} />
                </View>
              )}

              {cash.short > 0 && (
                <View style={styles.cashShortBox} accessibilityLiveRegion="polite">
                  <Text style={styles.cashShortText}>
                    Faltam {formatCurrency(cash.short)} em dinheiro
                  </Text>
                  <Text style={styles.cashShortHint}>
                    {isMixedMode
                      ? `A parte em dinheiro desta venda é ${formatCurrency(cashPart)}. Confira o valor entregue ou mude essa parte.`
                      : 'Confira o valor entregue. Se o resto vai de outro jeito, divida o pagamento.'}
                  </Text>
                  {!isMixedMode && !!cashReceivedValue && (
                    <AppButton
                      variant="outlined"
                      size="md"
                      fullWidth
                      icon="swap-horizontal-outline"
                      label="Pagar o resto de outro jeito"
                      onPress={splitCashShort}
                    />
                  )}
                </View>
              )}
            </View>
          )}




</>);
  const discountBlock = (<>
          {/* Desconto Disponivel */}
          {appliedDiscount && cart.payments.length === 0 && (
            <View style={styles.discountBanner}>
              <View style={styles.discountBannerContent}>
                <Ionicons name="pricetag" size={16} color={Colors.light.success} />
                <Text style={styles.discountBannerText}>
                  <Text style={styles.discountBannerHighlight}>{discountPercentText(appliedDiscount.discount_percentage)} de desconto</Text>
                  {' '}pagando com {getPaymentMethodLabel(appliedDiscount.payment_method as PaymentMethod)}
                </Text>
              </View>
              <Text style={styles.discountBannerAmount}>
                -{formatCurrency((cart.total * appliedDiscount.discount_percentage) / 100)}
              </Text>
            </View>
          )}


</>);
  const totalsBlock = (<>
          {/* Totais */}
          <View style={[styles.card, styles.totalsCard]}>
            <View style={styles.cardContent}>
              <View style={styles.totalsStack}>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{cart.itemsDiscount > 0 ? 'Valor das peças' : 'Subtotal'}</Text>
                  <Text style={styles.summaryValue}>{formatCurrency(cart.subtotal + cart.itemsDiscount)}</Text>
                </View>

                {cart.itemsDiscount > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.discountText]}>Descontos nas peças</Text>
                    <Text style={[styles.summaryValue, styles.discountText]}>- {formatCurrency(cart.itemsDiscount)}</Text>
                  </View>
                )}

                {cart.gifts.length > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={styles.summaryLabel}>
                      Brinde ({cart.gifts.reduce((n, g) => n + g.quantity, 0)} {cart.gifts.reduce((n, g) => n + g.quantity, 0) === 1 ? 'peça' : 'peças'})
                    </Text>
                    <Text style={styles.summaryValue}>sem cobrança</Text>
                  </View>
                )}

                {pointsUse > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.discountText]}>Pago com pontos (cashback)</Text>
                    <Text style={[styles.summaryValue, styles.discountText]}>−{formatCurrency(pointsUse)}</Text>
                  </View>
                )}

                {voucherUse > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.discountText]}>Vale-compras (não cobrado)</Text>
                    <Text style={[styles.summaryValue, styles.discountText]}>−{formatCurrency(voucherUse)}</Text>
                  </View>
                )}

                {cart.discount > 0 && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.discountText]}>
                      Desconto geral da venda
                    </Text>
                    <Text style={[styles.summaryValue, styles.discountText]}>
                      - {formatCurrency(cart.discount)}
                    </Text>
                  </View>
                )}

                {appliedDiscount && (
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.discountText]}>
                      Desconto no {getPaymentMethodLabel(appliedDiscount.payment_method as PaymentMethod)} ({discountPercentText(appliedDiscount.discount_percentage)})
                    </Text>
                    <Text style={[styles.summaryValue, styles.discountText]}>
                      - {formatCurrency((cart.total * appliedDiscount.discount_percentage) / 100)}
                    </Text>
                  </View>
                )}
              </View>


              {/* Mostrar Total Pago e Restante APENAS no modo misto */}
              {isMixedMode && cart.payments.length > 0 && (
                <View style={styles.paymentBalanceBox}>
                  <View style={styles.summaryRow}>
                    <Text style={[styles.summaryLabel, styles.paidText]}>Total Pago</Text>
                    <Text style={[styles.summaryValue, styles.paidText]}>
                      {formatCurrency(cart.totalPaid)}
                    </Text>
                  </View>

                  {/* Pago por inteiro (zero): não mostra "Troco R$ 0,00", que sugere troco onde não há */}
                  {remainingToPay !== 0 && (
                    <View style={styles.summaryRow}>
                      <Text style={[styles.summaryLabel, remainingToPay > 0 ? styles.remainingText : styles.changeText]}>
                        {remainingToPay > 0 ? 'Restante' : 'Troco'}
                      </Text>
                      <Text style={[styles.summaryValue, remainingToPay > 0 ? styles.remainingText : styles.changeText]}>
                        {formatCurrency(Math.abs(remainingToPay))}
                      </Text>
                    </View>
                  )}
                </View>
              )}
            </View>
          </View>


</>);
  const saving = loading || processReturnMutation.isPending;
  // dinheiro entregue menor que a parte em dinheiro não confirma (gravaria dinheiro que não entrou no caixa)
  const canConfirm = cart.items.length > 0 && remainingToPay <= 0 && cash.short <= 0 && !saving;
  // 2. Total junto do botão: barra fixa no celular, fim da coluna da direita no notebook
  const confirmBlock = (
    <View style={[styles.footer, isDesktop && styles.footerDesk]}>
      <View style={styles.footerTotal}>
        <Text style={styles.footerTotalLabel}>Total</Text>
        <Money style={styles.footerTotalValue} value={Number(finalTotal)} />
      </View>
      <AppButton
        variant="primary"
        size="lg"
        onPress={handleFinalizeSale}
        disabled={!canConfirm}
        loading={saving}
        icon="checkmark-circle-outline"
        label={saving ? 'Processando...' : isConditional ? 'Concluir e vender' : 'Confirmar Venda'}
        style={styles.finalizeButton}
      />
    </View>
  );

  return (
    <View style={styles.container}>
      <PageHeader
        title={isConditional ? 'Vender o condicional' : 'Finalizar Venda'}
        subtitle={`${cart.itemCount} ${cart.itemCount === 1 ? 'peça' : 'peças'}`}
        showBackButton
        onBack={handleGoBack}
      />

      <View style={styles.content}>
        <KeyboardAwareScreen
          style={styles.scrollView}
          contentContainerStyle={[styles.scrollContent, desktopContent]}
          bottomPadding={16}
        >
          {isDesktop ? (
            <View style={styles.deskRow}>
              <View style={styles.deskLeft}>
                {conditionalBlock}
                {summaryBlock}
                {customerBlock}
              </View>
              <View style={styles.deskRight}>
                {loyaltyBlock}
                {paymentBlock}
                {cashBlock}
                {discountBlock}
                {totalsBlock}
                {confirmBlock}
              </View>
            </View>
          ) : (
            <>
              {conditionalBlock}
              {summaryBlock}
              {customerBlock}
              {loyaltyBlock}
              {paymentBlock}
              {cashBlock}
              {discountBlock}
              {totalsBlock}
            </>
          )}
        </KeyboardAwareScreen>

        {!isDesktop && confirmBlock}
      </View>

      {/* Confirm Dialog */}
      <ConfirmDialog
        visible={dialog.visible}
        type={dialog.type}
        title={dialog.title}
        message={dialog.message}
        confirmText={dialog.confirmText}
        cancelText={dialog.cancelText}
        onConfirm={dialog.onConfirm}
        onCancel={() => setDialog((d) => ({ ...d, visible: false }))}
      />

      <CustomerSelectionModal
        visible={customerModalVisible}
        onDismiss={() => setCustomerModalVisible(false)}
        onSelectCustomer={(c: Customer) => {
          // trocou a cliente: pontos e crediário eram da anterior
          setPointsUse(0);
          if (cart.payments.some((pm) => pm.method === PaymentMethod.ON_ACCOUNT)) { cart.clearPayments(); setPendingFiado(false); setSelectedMethod(null); }
          cart.setCustomer(c.id);
          setCustomerModalVisible(false);
          haptics.light();
        }}
      />
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  conditionalNote: {
    flexDirection: 'row', alignItems: 'flex-start', gap: theme.spacing.sm + 4,
    backgroundColor: brand + '12', borderRadius: 14, borderWidth: 1, borderColor: brand + '33',
    padding: theme.spacing.md, marginBottom: theme.spacing.sm,
  },
  conditionalNoteTitle: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  conditionalNoteText: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  summaryToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, minHeight: 24 },
  summaryToggleText: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, color: brand },
  customerPick: {
    flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14,
    borderRadius: theme.borderRadius.lg, borderWidth: 1, borderStyle: 'dashed', borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
  },
  customerPickText: { flex: 1, fontSize: theme.fontSize.base, color: Colors.light.text },
  installmentGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  deskRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 20 },
  deskLeft: { flex: 1, minWidth: 0 },
  deskRight: { width: 440, flexShrink: 0 },
  footerDesk: { marginTop: 4, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border },
  footerTotal: { flexShrink: 1, minWidth: 0 },
  footerTotalLabel: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  footerTotalValue: { fontSize: theme.fontSize.xl, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  content: {
    flex: 1,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
  },
  card: {
    marginBottom: 16,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: theme.borderRadius.xl,
    ...theme.shadows.sm,
  },
  cardContent: {
    padding: theme.spacing.md,
  },
  cartItemName: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
    fontWeight: '500',
  },
  cartItemVariant: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  section: {
    marginBottom: 16,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.light.text,
    marginBottom: 8,
  },
  sectionTitle: {
    fontWeight: '600',
    marginBottom: 12,
  },
  editCartButton: {
    minWidth: 104,
  },
  cartItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingVertical: 8,
  },
  cartItemInfo: {
    flex: 1,
    marginRight: 16,
  },
  cartItemQty: {
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  cartItemTotal: {
    fontWeight: '600',
  },
  itemDivider: {
    height: 1,
    backgroundColor: Colors.light.border,
    marginVertical: 8,
  },
  loader: {
    marginVertical: 16,
  },
  customerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    backgroundColor: Colors.light.card,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  customerInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  customerDetails: {
    flex: 1,
  },
  customerName: {
    fontSize: 15,
    fontWeight: '600',
    color: Colors.light.text,
  },
  customerPhone: {
    fontSize: 13,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  loyaltyBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: Colors.light.warningLight,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
  },
  loyaltyPoints: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.warning,
  },
  customerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customerDetail: {
    color: Colors.light.textSecondary,
  },
  paymentMethodsContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  paymentMethodChip: {
    width: '31.5%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  paymentMethodChipActive: {
    backgroundColor: brand + '15',
    borderColor: brand,
  },
  paymentMethodChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  paymentMethodChipTextActive: {
    color: brand,
  },
  mixedModeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderStyle: 'dashed',
  },
  mixedModeButtonText: {
    fontSize: 12,
    fontWeight: '600',
    color: brand,
  },
  mixedModeHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 8,
    gap: 12,
  },
  methodsScroll: {
    marginBottom: 16,
  },
  methodChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginRight: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
  },
  methodChipText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  mixedModeHelp: {
    color: Colors.light.textSecondary,
    fontStyle: 'italic',
    flex: 1,
  },
  cancelMixedButton: {
    minWidth: 116,
  },
  paymentInputRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
    alignItems: 'stretch',
  },
  paymentInputContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: Colors.light.background,
    overflow: 'hidden',
  },
  paymentInput: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
  },
  inputPrefix: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.textSecondary,
    borderRightWidth: 1,
    borderRightColor: Colors.light.border,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  fillButton: {
    minWidth: 132,
  },
  installmentsContainer: {
    marginBottom: 16,
  },
  installmentsLabel: {
    marginBottom: 8,
    color: Colors.light.textSecondary,
  },
  installmentChipLegacy: {
    marginRight: 8,
  },
  addPaymentButton: {
    marginTop: 8,
  },
  paymentsListContainer: {
    marginTop: 16,
  },
  paymentsListTitle: {
    color: Colors.light.textSecondary,
    marginBottom: 8,
  },
  paymentItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
  },
  paymentItemInfo: {
    flex: 1,
  },
  paymentItemMethod: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.text,
  },
  paymentItemDetail: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  deletePaymentBtn: {
    padding: 8,
  },
  cashInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: Colors.light.background,
    marginBottom: 16,
    overflow: 'hidden',
  },
  cashInput: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
  },
  changeContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: Colors.light.successLight,
    borderRadius: 8,
    padding: 16,
  },
  changeLabel: {
    fontSize: theme.fontSize.base,
    color: Colors.light.text,
  },
  changeValue: {
    fontSize: theme.fontSize.xl,
    fontWeight: '700',
    color: Colors.light.success,
  },
  cashShortBox: {
    backgroundColor: Colors.light.errorLight,
    borderRadius: 8,
    padding: 16,
    gap: 8,
  },
  cashShortText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.bold,
    color: Colors.light.errorDark,
  },
  cashShortHint: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
  },
  totalsCard: {
    backgroundColor: Colors.light.background,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  totalsStack: {
    gap: 6,
    marginBottom: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  summaryLabel: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },
  summaryValue: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
    fontWeight: '700',
  },
  totalHighlightBox: {
    backgroundColor: `${brand}10`,
    borderWidth: 1,
    borderColor: `${brand}28`,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm + 2,
    marginBottom: 10,
  },
  totalCaption: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 2,
  },
  totalMainValue: {
    fontSize: theme.fontSize.xxl,
    color: VALUE_COLORS.neutral,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  paymentBalanceBox: {
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
    paddingTop: 10,
    gap: 6,
  },
  discountText: {
    color: Colors.light.error,
  },
  paidText: {
    color: Colors.light.success,
    fontWeight: '600',
  },
  remainingText: {
    color: Colors.light.warning,
    fontWeight: '600',
  },
  changeText: {
    color: Colors.light.success,
    fontWeight: '600',
  },
  // ── Parcelamento ──────────────────────────────────────────
  installmentPicker: {
    marginTop: 12,
    padding: 12,
    backgroundColor: Colors.light.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.light.border,
    ...theme.shadows.sm,
  },
  installmentPickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  installmentPickerIconWrap: {
    width: 26,
    height: 26,
    borderRadius: theme.borderRadius.full,
    backgroundColor: `${brand}12`,
    alignItems: 'center',
    justifyContent: 'center',
  },
  installmentPickerHeaderText: {
    flex: 1,
  },
  installmentPickerMixed: {
    marginBottom: 12,
  },
  installmentPickerLabel: {
    fontSize: theme.fontSize.xs,
    fontWeight: '800',
    color: Colors.light.text,
  },
  installmentPickerHint: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    marginTop: 1,
  },
  installmentScroll: {
    marginBottom: 12,
  },
  installmentChipsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  installmentChip: {
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.backgroundSecondary,
    minWidth: 72,
    minHeight: 48,
    justifyContent: 'center',
  },
  installmentChipActive: {
    borderColor: brand,
    backgroundColor: `${brand}14`,
  },
  installmentChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  installmentChipTextActive: {
    color: brand,
  },
  installmentChipSub: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  installmentChipSubActive: {
    color: brand,
  },

  creditSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    paddingHorizontal: 4,
  },
  creditSummaryText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: Colors.light.success,
  },
  creditSummaryChange: {
    fontSize: 13,
    fontWeight: '600',
    color: brand,
    textDecorationLine: 'underline',
  },

  bottomSpacer: {
    height: 80,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    backgroundColor: Colors.light.background,
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },
  finalizeButton: {
    flex: 1,
  },
  discountBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.light.successLight,
    borderWidth: 1,
    borderColor: Colors.light.success,
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  discountBannerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  discountBannerText: {
    fontSize: 14,
    color: Colors.light.text,
    flex: 1,
  },
  discountBannerHighlight: {
    fontWeight: '700',
    color: Colors.light.success,
    fontSize: 15,
  },
  discountBannerAmount: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.light.success,
  },
});




