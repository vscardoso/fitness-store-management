/**
 * Registrar prejuízo. Dois caminhos na mesma tela, cada um com o mínimo de campos:
 *  - Avulso (sem envio): 1. Qual peça? (busca, cor e tamanho)  2. O que se perdeu (peças, custo de cada uma, dia)  3. Observação (recolhida).
 *    O gasto e a saída do estoque são gravados juntos no servidor; a chave "Tirar do estoque" só se desliga se a peça já tinha saído.
 *  - Dentro de um envio condicional: resumo do item (enviadas, compradas, devolvidas) e as quantidades danificadas e perdidas.
 * O rodapé fixo mostra o valor da perda enquanto se digita, o que ainda falta para confirmar e o botão principal.
 */
import { useMemo, useState } from 'react';
import { Switch } from 'react-native-paper';
import { View, StyleSheet, ScrollView, Text, TextInput, TouchableOpacity, KeyboardAvoidingView, Platform } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DateTimeInput from '@/components/ui/DateTimeInput';
import { ChoiceChip, FormFooter, FormSection, MoreOptions } from '@/components/expenses/FormParts';
import { Colors, theme } from '@/constants/Colors';
import { formatCurrency } from '@/utils/format';
import { plural } from '@/utils/plural';
import { registerStockLoss } from '@/services/expenseService';
import { formatVariantLabel, getProductVariants } from '@/services/productVariantService';
import { searchProducts } from '@/services/productService';
import { useConditionalProcessingStore } from '@/store/conditionalProcessingStore';
import { useBrandingColors } from '@/store/brandingStore';
import type { Product } from '@/types';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import { moneyInput, parseMoneyBr } from '@/utils/cashMoney';
import { dateToIso, isoToDate } from '@/utils/dateBr';
import { toBRNumber } from '@/utils/priceFormatter';
import { lossEffect, lossMissing, lossReady, overStockText, type LossForm } from '@/utils/stockLossForm';

export default function StockLossRegisterScreen() {
  const desktopContent = useDesktopContentStyle();
  const router = useRouter();
  const queryClient = useQueryClient();
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const params = useLocalSearchParams<{
    shipmentId: string;
    itemId: string;
    productName?: string;
    variantLabel?: string;
    quantitySent?: string;
    unitCost?: string;
  }>();

  const shipmentId = Number(params.shipmentId);
  const itemId = Number(params.itemId);
  const quantitySent = Number(params.quantitySent || '0');
  const unitCost = Number(params.unitCost || '0');
  const productName = params.productName || `Produto #${itemId}`;
  const variantLabel = params.variantLabel || '';

  const draftItem = useConditionalProcessingStore((state) => state.drafts[shipmentId]?.[itemId]);
  const updateShipmentItem = useConditionalProcessingStore((state) => state.updateShipmentItem);

  const [quantityDamaged, setQuantityDamaged] = useState(String(draftItem?.quantity_damaged || 0));
  const [quantityLost, setQuantityLost] = useState(String(draftItem?.quantity_lost || 0));
  const [notes, setNotes] = useState(draftItem?.notes || '');
  const [notesOpen, setNotesOpen] = useState(!!draftItem?.notes);

  const [productQuery, setProductQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [variantId, setVariantId] = useState<number | null>(null);
  const [takeFromStock, setTakeFromStock] = useState(true);
  const [expenseDate, setExpenseDate] = useState(() => dateToIso(new Date()));
  const [unitCostInput, setUnitCostInput] = useState('');

  const [errorMessage, setErrorMessage] = useState('');
  const [errorDialog, setErrorDialog] = useState(false);
  const [successDialog, setSuccessDialog] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [showConfirmCreate, setShowConfirmCreate] = useState(false);

  const quantityKept = draftItem?.quantity_kept || 0;
  const quantityReturned = draftItem?.quantity_returned || 0;

  const parsedDamaged = Math.max(0, parseInt(quantityDamaged) || 0);
  const parsedLost = Math.max(0, parseInt(quantityLost) || 0);
  const totalAllocated = quantityKept + quantityReturned + parsedDamaged + parsedLost;
  const remainingToAllocate = Math.max(0, quantitySent - quantityKept - quantityReturned);

  const hasDraftContext = shipmentId > 0 && itemId > 0 && !!draftItem;

  // Esta tela fica em outra aba: router.back() saía da aba e caía na Início, longe do envio em processamento
  const leave = () => {
    if (shipmentId > 0) router.replace(`/(tabs)/conditional/${shipmentId}` as any);
    else router.back();
  };
  const isStandaloneMode = !hasDraftContext;
  const isValid = shipmentId > 0 && itemId > 0 && totalAllocated <= quantitySent;
  const isValidExpenseDate = /^\d{4}-\d{2}-\d{2}$/.test(expenseDate);

  const { data: allVariants, isFetching: loadingVariants } = useQuery({
    queryKey: ['stock-loss-variants', selectedProduct?.id],
    queryFn: () => getProductVariants(selectedProduct!.id),
    enabled: isStandaloneMode && !!selectedProduct,
  });
  const variants = useMemo(() => (allVariants ?? []).filter((v) => v.is_active !== false), [allVariants]);
  const chosenVariant = variants.length === 1 ? variants[0] : variants.find((v) => v.id === variantId);

  // no envio condicional a peça danificada também não volta ao estoque: o custo dela vira despesa, como a perdida
  const lostExpenseAmount = (parsedDamaged + parsedLost) * unitCost;
  const standaloneUnitCost = unitCostInput ? parseMoneyBr(unitCostInput) ?? 0 : Number(selectedProduct?.cost_price || 0);
  const standaloneAmount = parsedLost * standaloneUnitCost;
  const loss: LossForm = {
    hasProduct: !!selectedProduct,
    needsVariant: variants.length > 1 && !chosenVariant,
    quantity: parsedLost,
    unitCost: standaloneUnitCost,
    validDate: isValidExpenseDate,
    takeFromStock,
    inStock: chosenVariant ? Number(chosenVariant.current_stock ?? 0) : null,
  };
  const missing = lossMissing(loss);
  const overStockWarning = overStockText(loss);

  const summaryRows = useMemo(
    () => [
      { label: 'Enviadas', value: `${quantitySent} un` },
      { label: 'Compradas', value: `${quantityKept} un` },
      { label: 'Devolvidas', value: `${quantityReturned} un` },
      { label: 'Podem virar prejuízo', value: `${remainingToAllocate} un` },
    ],
    [quantityKept, quantityReturned, quantitySent, remainingToAllocate]
  );

  const { data: searchResults = [], isFetching: isSearchingProducts } = useQuery({
    queryKey: ['stock-losses-product-search', productQuery.trim()],
    queryFn: () => searchProducts(productQuery.trim()),
    enabled: isStandaloneMode && productQuery.trim().length >= 2,
  });

  const filteredProducts = useMemo(
    () => (searchResults ?? []).filter((item) => item.is_active).slice(0, 8),
    [searchResults]
  );

  const createStandaloneLossMutation = useMutation({
    mutationFn: () => registerStockLoss({
      product_id: selectedProduct!.id,
      variant_id: chosenVariant?.id ?? null,
      quantity: parsedLost,
      unit_cost: standaloneUnitCost,
      expense_date: expenseDate,
      notes: notes.trim() || null,
      take_from_stock: takeFromStock,
    }),
    onSuccess: (saved) => {
      queryClient.invalidateQueries();   // tudo: despesas, saldos do Financeiro, lote e estoque
      const out = Number(saved.stock_pieces_out ?? 0);
      setSuccessMessage(out > 0
        ? `${plural(out, 'peça saiu', 'peças saíram')} do estoque e o gasto entrou no mês. Se a peça aparecer, abra este lançamento em Prejuízos para desfazer.`
        : 'O gasto entrou no mês. O estoque não mudou.');
      setSuccessDialog(true);
    },
    onError: (error: unknown) => {
      setErrorMessage(error instanceof Error ? error.message : 'Falha ao cadastrar o prejuízo.');
      setErrorDialog(true);
    },
  });

  const handleSave = () => {
    if (isStandaloneMode) {
      if (lossReady(loss) && !loadingVariants) setShowConfirmCreate(true);   // o que falta já está escrito em cima do botão
      return;
    }

    if (!hasDraftContext) {
      setErrorMessage('Não foi possível carregar o contexto deste item. Volte para o envio e tente novamente.');
      setErrorDialog(true);
      return;
    }

    if (!isValid) {
      setErrorMessage('A soma entre comprado, devolvido, danificado e perdido não pode exceder a quantidade enviada.');
      setErrorDialog(true);
      return;
    }

    updateShipmentItem(shipmentId, itemId, {
      quantity_damaged: parsedDamaged,
      quantity_lost: parsedLost,
      notes,
    });

    setSuccessMessage('As quantidades foram registradas no rascunho do envio. Continue para finalizar o processamento.');
    setSuccessDialog(true);
  };

  const notesField = (
    <TextInput
      value={notes}
      onChangeText={setNotes}
      style={[styles.input, styles.notesInput]}
      placeholder="Detalhe o motivo, o contexto ou quem foi o responsável"
      placeholderTextColor={Colors.light.textTertiary}
      multiline
      textAlignVertical="top"
    />
  );

  const footerSummary = hasDraftContext
    ? `Despesa prevista: ${formatCurrency(lostExpenseAmount)} (danificadas e perdidas). Aparece em Prejuízos quando o envio for finalizado.`
    : lossReady(loss) ? lossEffect(loss, formatCurrency(standaloneAmount)) : `Perda de ${formatCurrency(standaloneAmount)}${selectedProduct ? ` · ${selectedProduct.name}` : ''}`;

  return (
    <View style={styles.container}>
      <PageHeader
        title="Registrar Prejuízo"
        subtitle={hasDraftContext ? productName : 'Peça perdida ou estragada'}
        showBackButton
        onBack={() => leave()}
      />

      <KeyboardAvoidingView style={styles.keyboardView} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[styles.content, desktopContent]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
          {isStandaloneMode ? (
            <>
              <FormSection title="Qual peça?" subtitle="Busque pelo nome ou pelo SKU">
                <TextInput
                  value={productQuery}
                  onChangeText={setProductQuery}
                  style={styles.input}
                  placeholder="Ex: Camiseta preta P"
                  placeholderTextColor={Colors.light.textTertiary}
                />
                {isSearchingProducts ? (
                  <View style={styles.searchLoadingRow}>
                    <ActivityIndicator size="small" color={brandingColors.primary} />
                    <Text style={styles.searchLoadingText}>Buscando produtos...</Text>
                  </View>
                ) : null}

                {filteredProducts.length > 0 && (
                  <View style={styles.productResultsList}>
                    {filteredProducts.map((product) => (
                      <TouchableOpacity
                        key={product.id}
                        style={[styles.productResultItem, selectedProduct?.id === product.id && styles.productResultItemSelected]}
                        onPress={() => {
                          setSelectedProduct(product);
                          setVariantId(null);
                          setProductQuery(product.name);
                          setUnitCostInput(Number(product.cost_price) > 0 ? toBRNumber(Number(product.cost_price)) : '');
                        }}
                        activeOpacity={0.75}
                      >
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={styles.productResultName} numberOfLines={1}>{product.name}</Text>
                          <Text style={styles.productResultMeta} numberOfLines={1}>
                            {product.sku ? `SKU ${product.sku}` : `ID ${product.id}`} • Custo {formatCurrency(Number(product.cost_price ?? 0))}
                          </Text>
                        </View>
                        {selectedProduct?.id === product.id ? (
                          <Ionicons name="checkmark-circle" size={20} color={brandingColors.primary} />
                        ) : (
                          <Ionicons name="chevron-forward" size={16} color={Colors.light.textTertiary} />
                        )}
                      </TouchableOpacity>
                    ))}
                  </View>
                )}

                {selectedProduct && (
                  <View style={styles.selectedProductPill}>
                    <Ionicons name="cube-outline" size={16} color={brandingColors.primary} />
                    <Text style={styles.selectedProductText} numberOfLines={2}>Peça escolhida: {selectedProduct.name}</Text>
                  </View>
                )}
                {!!selectedProduct && variants.length > 1 && (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.fieldLabel}>Cor e tamanho, com as peças que há no estoque</Text>
                    <View style={styles.chips} testID="loss-variants">
                      {variants.map((v) => (
                        <ChoiceChip
                          key={v.id}
                          label={`${v.variant_label || formatVariantLabel(v) || v.sku}: ${plural(Number(v.current_stock ?? 0), 'peça', 'peças')}`}
                          selected={chosenVariant?.id === v.id}
                          onPress={() => {
                            setVariantId(v.id);
                            if (Number(v.cost_price) > 0) setUnitCostInput(toBRNumber(Number(v.cost_price)));
                          }}
                        />
                      ))}
                    </View>
                  </View>
                )}
              </FormSection>

              <FormSection title="O que se perdeu">
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Quantidade perdida</Text>
                  <TextInput
                    value={quantityLost}
                    onChangeText={(text) => setQuantityLost(text.replace(/[^0-9]/g, ''))}
                    keyboardType="numeric"
                    style={styles.input}
                    placeholder="0"
                    placeholderTextColor={Colors.light.textTertiary}
                  />
                  {!!overStockWarning && <Text style={styles.warnText} testID="loss-over-stock">{overStockWarning}</Text>}
                </View>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Custo de cada peça</Text>
                  <View style={styles.moneyField}>
                    <Text style={styles.moneyPrefix}>R$</Text>
                    <TextInput
                      value={unitCostInput}
                      onChangeText={(text) => setUnitCostInput(moneyInput(text))}
                      keyboardType="decimal-pad"
                      style={styles.moneyInput}
                      placeholder="0,00"
                      placeholderTextColor={Colors.light.textTertiary}
                    />
                  </View>
                </View>
                <DateTimeInput
                  label="Dia da perda"
                  value={isValidExpenseDate ? isoToDate(expenseDate) : undefined}
                  onChange={(d) => d && setExpenseDate(dateToIso(d))}
                  mode="date"
                  maximumDate={new Date()}
                />
                <View style={styles.switchRow}>
                  <View style={styles.switchCopy}>
                    <Text style={styles.switchLabel}>Tirar do estoque</Text>
                    <Text style={styles.switchHelp}>
                      {takeFromStock ? 'As peças saem do estoque junto com o gasto.' : 'Só o gasto é lançado: use quando a peça já tinha saído, por exemplo na Conferência.'}
                    </Text>
                  </View>
                  <Switch value={takeFromStock} onValueChange={setTakeFromStock} color={brandingColors.primary} accessibilityLabel="Tirar do estoque" />
                </View>
              </FormSection>

              <MoreOptions
                title="Observação"
                filled={notes.trim() || 'motivo, contexto ou responsável'}
                open={notesOpen}
                onToggle={() => setNotesOpen((v) => !v)}
              >
                {notesField}
              </MoreOptions>
            </>
          ) : (
            <>
              <FormSection title={productName} subtitle={variantLabel || undefined}>
                <View style={styles.summaryGrid}>
                  {summaryRows.map((row) => (
                    <View key={row.label} style={styles.summaryCell}>
                      <Text style={styles.summaryValue}>{row.value}</Text>
                      <Text style={styles.summaryLabel}>{row.label}</Text>
                    </View>
                  ))}
                </View>
              </FormSection>

              <FormSection title="O que se perdeu" subtitle="Peça danificada ou perdida não volta ao estoque: o custo dela vira prejuízo">
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Quantidade danificada</Text>
                  <TextInput
                    value={quantityDamaged}
                    onChangeText={(text) => setQuantityDamaged(text.replace(/[^0-9]/g, ''))}
                    keyboardType="numeric"
                    style={styles.input}
                    placeholder="0"
                    placeholderTextColor={Colors.light.textTertiary}
                  />
                </View>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Quantidade perdida</Text>
                  <TextInput
                    value={quantityLost}
                    onChangeText={(text) => setQuantityLost(text.replace(/[^0-9]/g, ''))}
                    keyboardType="numeric"
                    style={styles.input}
                    placeholder="0"
                    placeholderTextColor={Colors.light.textTertiary}
                  />
                </View>
                {totalAllocated > quantitySent && (
                  <Text style={styles.warnText}>A soma de compradas, devolvidas, danificadas e perdidas passa do que foi enviado ({quantitySent} un).</Text>
                )}
              </FormSection>

              <MoreOptions
                title="Observação"
                filled={notes.trim() || 'motivo, contexto ou responsável'}
                open={notesOpen}
                onToggle={() => setNotesOpen((v) => !v)}
              >
                {notesField}
              </MoreOptions>
            </>
          )}
        </ScrollView>

        <FormFooter
          summary={footerSummary}
          hint={!isStandaloneMode ? undefined : missing.length > 0 ? `Falta informar: ${missing.join(', ')}.` : overStockWarning ? 'A quantidade passa do que há no estoque.' : undefined}
          primaryLabel={isStandaloneMode ? 'Confirmar Prejuízo' : 'Salvar Registro'}
          primaryIcon="save-outline"
          onPrimary={handleSave}
          disabled={isStandaloneMode && (!lossReady(loss) || loadingVariants)}
          loading={createStandaloneLossMutation.isPending}
          onSecondary={() => leave()}
        />
      </KeyboardAvoidingView>

      <ConfirmDialog
        visible={showConfirmCreate}
        type="warning"
        title="Confirmar prejuízo"
        message={`${selectedProduct?.name ?? ''}${variants.length > 1 && chosenVariant ? ` (${chosenVariant.variant_label || formatVariantLabel(chosenVariant)})` : ''}. ${lossEffect(loss, formatCurrency(standaloneAmount))}`}
        confirmText="Confirmar"
        cancelText="Cancelar"
        loading={createStandaloneLossMutation.isPending}
        onConfirm={() => {
          setShowConfirmCreate(false);
          createStandaloneLossMutation.mutate();
        }}
        onCancel={() => setShowConfirmCreate(false)}
      />

      <ConfirmDialog
        visible={errorDialog}
        type="danger"
        title="Atenção"
        message={errorMessage}
        confirmText="OK"
        onConfirm={() => setErrorDialog(false)}
        onCancel={() => setErrorDialog(false)}
      />

      <ConfirmDialog
        visible={successDialog}
        type="success"
        title="Prejuízo salvo"
        message={successMessage}
        confirmText="Continuar"
        cancelText=""
        onConfirm={() => {
          setSuccessDialog(false);
          leave();
        }}
        onCancel={() => {
          setSuccessDialog(false);
          leave();
        }}
      />
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },
  keyboardView: { flex: 1 },
  content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xxl },
  summaryGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  summaryCell: {
    flexGrow: 1, flexBasis: 120, backgroundColor: Colors.light.backgroundSecondary, borderRadius: theme.borderRadius.lg,
    borderWidth: 1, borderColor: Colors.light.border, padding: theme.spacing.sm, gap: 2,
  },
  summaryValue: { fontSize: theme.fontSize.lg, color: Colors.light.text, fontWeight: theme.fontWeight.bold },
  summaryLabel: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  fieldGroup: { gap: 6 },
  fieldLabel: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, color: Colors.light.textSecondary },
  input: {
    backgroundColor: Colors.light.backgroundSecondary, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.md, minHeight: 52, fontSize: theme.fontSize.base, color: Colors.light.text,
  },
  notesInput: { minHeight: 96, paddingTop: theme.spacing.md },
  moneyField: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.light.backgroundSecondary, borderRadius: theme.borderRadius.lg,
    borderWidth: 1, borderColor: Colors.light.border, paddingHorizontal: theme.spacing.md, minHeight: 52, gap: theme.spacing.sm,
  },
  moneyPrefix: { fontSize: theme.fontSize.base, color: Colors.light.textSecondary, fontWeight: theme.fontWeight.semibold },
  moneyInput: { flex: 1, fontSize: theme.fontSize.base, color: Colors.light.text, minHeight: 50 },
  warnText: { fontSize: theme.fontSize.sm, color: Colors.light.error, fontWeight: theme.fontWeight.semibold },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.xs },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  switchCopy: { flex: 1, minWidth: 0, gap: 2 },
  switchLabel: { fontSize: theme.fontSize.base, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  switchHelp: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  searchLoadingRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs },
  searchLoadingText: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary },
  productResultsList: {
    borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.backgroundSecondary,
    overflow: 'hidden',
  },
  productResultItem: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm,
    borderBottomWidth: 1, borderBottomColor: Colors.light.border,
  },
  productResultItemSelected: { backgroundColor: brand + '10' },
  productResultName: { fontSize: theme.fontSize.md, color: Colors.light.text, fontWeight: theme.fontWeight.bold },
  productResultMeta: { marginTop: 2, fontSize: theme.fontSize.xs, color: Colors.light.textSecondary },
  selectedProductPill: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.xs, borderRadius: theme.borderRadius.lg, borderWidth: 1,
    borderColor: Colors.light.border, paddingHorizontal: theme.spacing.sm, paddingVertical: theme.spacing.xs, backgroundColor: Colors.light.card,
  },
  selectedProductText: { flex: 1, fontSize: theme.fontSize.md, color: Colors.light.text, fontWeight: theme.fontWeight.semibold },
});
