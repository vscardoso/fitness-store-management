/**
 * VariantBuilderInline
 *
 * Componente visual para criar a grade de variantes (cor × tamanho) dentro do wizard.
 *
 * Features:
 *  - Toggle animado para habilitar/desabilitar variantes
 *  - Swatches de cor (círculos coloridos) com checkmark
 *  - Chips de tamanho em scroll horizontal
 *  - Grade interativa (cor × tamanho) com preço por célula
 *  - Tap numa célula → modal para editar preço individual
 *  - Botão "Igualar todos" para propagar o preço base
 */

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Modal,
  Animated,
  LayoutAnimation,
  UIManager,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  TextInput as RNTextInput,
} from 'react-native';

// Habilita LayoutAnimation no Android
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}
import { Text, TextInput, Switch } from 'react-native-paper';
import AppButton from '@/components/ui/AppButton';
import { colorNameToHex } from '@/utils/colorHex';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { Colors, theme, VALUE_COLORS } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { maskCurrencyBR, unmaskCurrency } from '@/utils/priceFormatter';
import {
  DEFAULT_SIZES,
  GRID_SIZE_VALUES,
  DEFAULT_COLORS,
  COLOR_GROUPS,
  type SizeOption,
  type ColorOption,
  type ColorGroup,
} from '@/types/productVariant';
import HScroll from '@/components/ui/HScroll';
import { gradePresets, sortSizes } from '@/utils/receivePurchase';
import { chipsSelectedFirst, showSameQtyRow } from '@/utils/sizeChips';
import { formatPercent } from '@/utils/format';
import { useDesktopSheet } from '@/hooks/useLayout';

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

interface VariantBuilderInlineProps {
  hasVariants: boolean;
  onToggle: (value: boolean) => void;
  selectedSizes: string[];
  onSizesChange: (sizes: string[]) => void;
  selectedColors: string[];
  onColorsChange: (colors: string[]) => void;
  /** Tamanhos específicos por cor — { 'preto': ['M','G'], 'branco': ['PP','P'] } */
  colorSizes: Record<string, string[]>;
  onColorSizesChange: (colorSizes: Record<string, string[]>) => void;
  /** Preço base propagado dos campos de preço do formulário */
  basePrice: number;
  costPrice: number;
  /** Overrides de preço por variante — key: `"${color}-${size}"` */
  variantPrices: Record<string, number>;
  onVariantPriceChange: (key: string, price: number) => void;
  /** Quantidade a lançar por variação: key cor-tamanho (sem cor ou tamanho = vazio) */
  variantQuantities: Record<string, number>;
  onVariantQuantitiesChange: (patch: Record<string, number>) => void;
  /** Erro de validação (ex: "Selecione pelo menos um tamanho ou cor") */
  validationError?: string;
  /**
   * 'cadastro' (padrão): cadastro de produto, com preço por variação.
   * 'receber': tela Receber compra: a MESMA grade (tamanhos, paleta de cores, uma cor por bloco, quantidade por tamanho),
   * sem nenhum preço (o custo e o preço são do produto, não de cada variação) e com "grade fechada" por cor.
   */
  mode?: 'cadastro' | 'receber';
  /** Tamanhos oferecidos nos chips (padrão: DEFAULT_SIZES). No Receber compra entram os do próprio produto (ex.: 38, 40). */
  sizeOptions?: SizeOption[];
  /** Mostra o campo "Outro tamanho" e avisa a tela do tamanho digitado (ex.: XG, 44). */
  onCustomSize?: (size: string) => void;
  /** Esconde o interruptor "Grade de Variações" (produto já cadastrado: a grade fica sempre aberta). */
  hideToggle?: boolean;
}

/** Estado local para o modal de edição em lote */
interface BatchEditState {
  color: string;
  /** Mapa size → string do input durante edição */
  prices: Record<string, string>;
}

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────

const variantKey = (color: string, size: string) => `${color}-${size}`;

/**
 * Normaliza o placeholder de exibição '—' para '' (string vazia) antes de
 * usar como componente de chave em `variantPrices`.
 * '—' é apenas visual; internamente "sem cor" é sempre ''.
 */
const normalizeColorKey = (color: string): string => color === '—' ? '' : color;

/** Retorna true se o fundo é claro e deve usar ícone escuro (calc. via lumância) */
const needsDarkCheck = (hex?: string): boolean => {
  if (!hex) return false;
  const h = hex.replace('#', '');
  if (h.length < 6) return false;
  const r = parseInt(h.substring(0, 2), 16) / 255;
  const g = parseInt(h.substring(2, 4), 16) / 255;
  const b = parseInt(h.substring(4, 6), 16) / 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 0.5;
};

// ─────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────

export default function VariantBuilderInline({
  hasVariants,
  onToggle,
  selectedSizes,
  onSizesChange,
  selectedColors,
  onColorsChange,
  colorSizes,
  onColorSizesChange,
  basePrice,
  costPrice,
  variantPrices,
  onVariantPriceChange,
  variantQuantities,
  onVariantQuantitiesChange,
  validationError,
  mode = 'cadastro',
  sizeOptions,
  onCustomSize,
  hideToggle,
}: VariantBuilderInlineProps) {
  const receive = mode === 'receber';
  const sizeList: SizeOption[] = sizeOptions ?? DEFAULT_SIZES;
  /**
   * Receber compra: na fila de tamanhos o que foi escolhido vem primeiro (na ordem dos cartões de quantidade), depois um risco
   * e os que faltam. `cut` é a posição do risco (-1 = sem risco). Só muda a exibição; no cadastro a ordem continua a original.
   */
  const orderedChips = (selected: string[]): { items: SizeOption[]; cut: number } => {
    if (!receive) return { items: sizeList, cut: -1 };
    const { chosen, rest } = chipsSelectedFirst(sizeList.map((s) => s.value), selected, sortSizes);
    const byValue = new Map(sizeList.map((s) => [s.value, s] as const));
    const items = [...chosen, ...rest].map((v) => byValue.get(v)).filter((s): s is SizeOption => !!s);
    return { items, cut: chosen.length > 0 && rest.length > 0 ? chosen.length : -1 };
  };
  // Receber compra: a fila completa de tamanhos de cada cor só abre em "Mudar tamanhos" (o normal é igual ao de todas as cores)
  const [openColorSizes, setOpenColorSizes] = useState<Record<string, boolean>>({});
  const desktopSheet = useDesktopSheet();
  // Modal de edição em lote (por cor)
  const [batchEdit, setBatchEdit] = useState<BatchEditState | null>(null);

  // Animação expand/collapse
  const expandAnim = useRef(new Animated.Value(hasVariants ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(expandAnim, {
      toValue: hasVariants ? 1 : 0,
      duration: 220,
      useNativeDriver: false,
    }).start();
  }, [hasVariants]);

  // ── Tamanhos ──────────────────────────────────────────────

  const toggleSize = useCallback((size: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    // Toggle global template
    const newSizes = selectedSizes.includes(size)
      ? selectedSizes.filter(s => s !== size)
      : [...selectedSizes, size];
    onSizesChange(newSizes);
    // Sync todos os colorSizes existentes
    if (Object.keys(colorSizes).length > 0) {
      const updated: Record<string, string[]> = {};
      for (const [color, sizes] of Object.entries(colorSizes)) {
        if (selectedSizes.includes(size)) {
          updated[color] = sizes.filter(s => s !== size);
        } else {
          updated[color] = sizes.includes(size) ? sizes : [...sizes, size];
        }
      }
      onColorSizesChange(updated);
    }
  }, [selectedSizes, onSizesChange, colorSizes, onColorSizesChange]);

  const selectAllSizes = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    const all = [...GRID_SIZE_VALUES];
    onSizesChange(all);
    if (Object.keys(colorSizes).length > 0) {
      const updated: Record<string, string[]> = {};
      for (const color of Object.keys(colorSizes)) updated[color] = all;
      onColorSizesChange(updated);
    }
  };

  const clearSizes = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    onSizesChange([]);
    if (Object.keys(colorSizes).length > 0) {
      const updated: Record<string, string[]> = {};
      for (const color of Object.keys(colorSizes)) updated[color] = [];
      onColorSizesChange(updated);
    }
  };

  // ── Cores ────────────────────────────────────────────────

  const toggleColor = useCallback((color: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    if (selectedColors.includes(color)) {
      onColorsChange(selectedColors.filter(c => c !== color));
      // Remove o colorSizes desse cor
      const updated = { ...colorSizes };
      delete updated[color];
      onColorSizesChange(updated);
    } else {
      onColorsChange([...selectedColors, color]);
      // Inicializa com o template global se ainda não existir
      if (!colorSizes[color]) {
        onColorSizesChange({ ...colorSizes, [color]: [...selectedSizes] });
      }
    }
  }, [selectedColors, onColorsChange, colorSizes, onColorSizesChange, selectedSizes]);

  const [customColor, setCustomColor] = useState('');
  const addCustomColor = useCallback(() => {
    const name = customColor.trim().replace(/\s+/g, ' ').split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    if (!name) return;
    const known = DEFAULT_COLORS.find((x) => x.value.toLowerCase() === name.toLowerCase() || x.label.toLowerCase() === name.toLowerCase());
    const value = known ? known.value : name;
    if (!selectedColors.some((x) => x.toLowerCase() === value.toLowerCase())) toggleColor(value);
    setCustomColor('');
  }, [customColor, selectedColors, toggleColor]);


  // ── Outro tamanho (Receber compra) ───────────────────────
  const [customSize, setCustomSize] = useState('');
  const addCustomSize = useCallback(() => {
    const v = customSize.trim().replace(/\s+/g, ' ').toUpperCase();
    if (!v || !onCustomSize) return;
    onCustomSize(v);
    setCustomSize('');
  }, [customSize, onCustomSize]);

  // ── Tamanhos por cor ─────────────────────────────────────

  const toggleColorSize = useCallback((color: string, size: string) => {
    const current = colorSizes[color] ?? selectedSizes;
    const updated = current.includes(size)
      ? current.filter(s => s !== size)
      : [...current, size];
    onColorSizesChange({ ...colorSizes, [color]: updated });
  }, [colorSizes, selectedSizes, onColorSizesChange]);

  // ── Preços ────────────────────────────────────────────────

  const getPriceForVariant = useCallback((color: string, size: string): number => {
    return variantPrices[variantKey(normalizeColorKey(color), size)] ?? basePrice;
  }, [variantPrices, basePrice]);

  const hasCustomPrice = useCallback((color: string, size: string): boolean => {
    return variantKey(normalizeColorKey(color), size) in variantPrices;
  }, [variantPrices]);

  // ── Quantidades ───────────────────────────────────────────
  const qtyKey = (color: string, size: string) => `${normalizeColorKey(color)}-${size === '—' ? '' : size}`;
  const qtyOf = (color: string, size: string): number => variantQuantities[qtyKey(color, size)] ?? 0;
  const parseQty = (text: string): number => {
    const n = parseInt(text.replace(/[^0-9]/g, ''), 10);
    return Number.isFinite(n) ? Math.min(n, 9999) : 0;
  };
  const setQty = (color: string, size: string, text: string) => {
    onVariantQuantitiesChange({ [qtyKey(color, size)]: parseQty(text) });
  };
  const stepQty = (color: string, size: string, delta: number) => {
    onVariantQuantitiesChange({ [qtyKey(color, size)]: Math.max(0, Math.min(9999, qtyOf(color, size) + delta)) });
  };
  const stepQtyAll = (color: string, sizes: string[], delta: number) => {
    const patch: Record<string, number> = {};
    sizes.forEach((sz) => { patch[qtyKey(color, sz)] = Math.max(0, Math.min(9999, qtyOf(color, sz) + delta)); });
    onVariantQuantitiesChange(patch);
  };
  /** Valor comum da cor: só aparece se todos os tamanhos têm a mesma quantidade */
  const commonQty = (color: string, sizes: string[]): number => {
    const vals = sizes.map((sz) => qtyOf(color, sz));
    return vals.length > 0 && vals.every((v) => v === vals[0]) ? vals[0] : 0;
  };
  const setQtyAll = (color: string, sizes: string[], text: string) => {
    const v = parseQty(text);
    const patch: Record<string, number> = {};
    sizes.forEach((sz) => { patch[qtyKey(color, sz)] = v; });
    onVariantQuantitiesChange(patch);
  };

  /** Grade fechada (caixa do fornecedor): soma uma quantidade por tamanho, na ordem dos tamanhos desta cor. */
  const addGradeToColor = (color: string, sizes: string[], per: number[]) => {
    const patch: Record<string, number> = {};
    sizes.forEach((sz, i) => { patch[qtyKey(color, sz)] = Math.min(9999, qtyOf(color, sz) + (per[i] ?? 0)); });
    onVariantQuantitiesChange(patch);
  };
  const clearColorQty = (color: string, sizes: string[]) => {
    const patch: Record<string, number> = {};
    sizes.forEach((sz) => { patch[qtyKey(color, sz)] = 0; });
    onVariantQuantitiesChange(patch);
  };

  /** Abre o modal de edição em lote para uma cor específica */
  const openBatchEdit = useCallback((color: string) => {
    const sizesForColor = color === '—'
      ? (selectedSizes.length > 0 ? selectedSizes : ['—'])
      : (colorSizes[color] ?? selectedSizes);
    const sizes = sizesForColor.length > 0 ? sizesForColor : ['—'];

    const ck = normalizeColorKey(color);
    const prices: Record<string, string> = {};
    for (const size of sizes) {
      const price = variantPrices[variantKey(ck, size)] ?? basePrice;
      // toFixed(2) garante que "89.9" vira "89.90" → maskCurrencyBR produz "89,90"
      prices[size] = price > 0 ? maskCurrencyBR(price.toFixed(2)) : '';
    }
    setBatchEdit({ color, prices });
  }, [colorSizes, selectedSizes, variantPrices, basePrice]);

  /** Atualiza o campo de preço no estado local do modal com máscara de moeda BRL */
  const updateBatchPrice = useCallback((size: string, value: string) => {
    if (!batchEdit) return;
    // Máscara progressiva: cada dígito digitado representa centavos → "150" = R$ 1,50
    const maskedValue = maskCurrencyBR(value);
    setBatchEdit(prev => prev ? {
      ...prev,
      prices: { ...prev.prices, [size]: maskedValue },
    } : null);
  }, [batchEdit]);

  /** Aplica um valor (já formatado BRL ou número) a todos os tamanhos no modal */
  const applyToAllSizes = useCallback((valueStr: string) => {
    if (!batchEdit) return;
    const masked = maskCurrencyBR(valueStr);
    const newPrices: Record<string, string> = {};
    for (const size of Object.keys(batchEdit.prices)) {
      newPrices[size] = masked;
    }
    setBatchEdit(prev => prev ? { ...prev, prices: newPrices } : null);
  }, [batchEdit]);

  /** Salva todos os preços editados no modal - converte moeda BRL para número */
  const saveBatchEdit = useCallback(() => {
    if (!batchEdit) return;
    const ck = normalizeColorKey(batchEdit.color);
    for (const [size, valueStr] of Object.entries(batchEdit.prices)) {
      // unmaskCurrency converte "1.234,56" → 1234.56; campo vazio usa basePrice
      const price = unmaskCurrency(valueStr) || basePrice;
      onVariantPriceChange(variantKey(ck, size), price);
    }
    Keyboard.dismiss();
    setBatchEdit(null);
  }, [batchEdit, basePrice, onVariantPriceChange]);

  const applyBasePriceToAll = () => {
    const colors = selectedColors.length > 0 ? selectedColors : [''];
    for (const color of colors) {
      const sizesForColor = color === '' ? selectedSizes : (colorSizes[color] ?? selectedSizes);
      const sizesToUse = sizesForColor.length > 0 ? sizesForColor : [''];
      for (const size of sizesToUse) {
        onVariantPriceChange(variantKey(color, size), basePrice);
      }
    }
  };

  // ── Contagens ─────────────────────────────────────────────

  const variantCount = selectedColors.length > 0
    ? selectedColors.reduce((sum, color) => {
        const cs = colorSizes[color] ?? selectedSizes;
        return sum + Math.max(cs.length, 1);
      }, 0)
    : Math.max(selectedSizes.length, 1);

  const displayableVariants = selectedSizes.length > 0 || selectedColors.length > 0;
  const topChips = orderedChips(selectedSizes);

  /** Cor selecionada no modal de edição em lote */
  const batchEditColorDef = batchEdit
    ? DEFAULT_COLORS.find(c => c.value === batchEdit.color)
    : null;

  // ─────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────

  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);

  return (
    <View style={styles.root}>

      {/* ── Toggle Header ──────────────────────────────── */}
      {!hideToggle && <Pressable
        style={({ pressed }) => [styles.toggleRow, pressed && { opacity: 0.85 }]}
        onPress={() => onToggle(!hasVariants)}
      >
        <LinearGradient
          colors={hasVariants
            ? [brandingColors.primary + '20', brandingColors.secondary + '10']
            : [Colors.light.backgroundSecondary, Colors.light.backgroundSecondary]}
          style={styles.toggleGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
        >
          <View style={styles.toggleLeft}>
            <View style={[styles.toggleIconBox, hasVariants && { backgroundColor: brandingColors.primary }]}>
              <Ionicons
                name="layers"
                size={18}
                color={hasVariants ? Colors.light.white : Colors.light.textSecondary}
              />
            </View>
            <View style={styles.toggleTextBlock}>
              <Text style={[styles.toggleTitle, hasVariants && { color: brandingColors.primary }]}>
                Grade de Variações
              </Text>
              <Text style={styles.toggleSubtitle}>
                {hasVariants
                  ? `${variantCount} ${variantCount !== 1 ? 'variações' : 'variação'} configurada${variantCount !== 1 ? 's' : ''}`
                  : receive ? 'Peça única, sem cor e sem tamanho' : 'Tamanhos, cores e preços individuais'}
              </Text>
            </View>
          </View>
          <Switch
            value={hasVariants}
            onValueChange={onToggle}
            color={brandingColors.primary}
          />
        </LinearGradient>
      </Pressable>}

      {/* ── Expanded Content ───────────────────────────── */}
      {hasVariants && (
        <View style={styles.expandedContent}>

          {/* ══ TAMANHOS ══════════════════════════════ */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View style={styles.sectionLabelRow}>
                <View style={[styles.sectionAccent, { backgroundColor: brandingColors.primary }]} />
                <Text style={styles.sectionLabel}>TAMANHOS</Text>
                {selectedSizes.length > 0 && (
                  <View style={[styles.countBadge, { backgroundColor: brandingColors.primary }]}>
                    <Text style={styles.countBadgeText}>{selectedSizes.length}</Text>
                  </View>
                )}
              </View>
              <View style={styles.sectionActions}>
                <AppButton variant="text" size="sm" label="Todos" onPress={selectAllSizes} />
                {selectedSizes.length > 0 && (
                  <AppButton variant="text" size="sm" label="Limpar" textColor={Colors.light.error} onPress={clearSizes} />
                )}
              </View>
            </View>

            {receive && selectedColors.length > 0 && (
              <Text style={styles.chipsHint}>Valem para todas as cores. Para mudar uma só, toque em “Mudar tamanhos”.</Text>
            )}
            <HScroll

              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsRow}
              resetKey={receive ? selectedSizes.join('|') : undefined}
            >
              {topChips.items.map((s: SizeOption, i: number) => {
                const isSelected = selectedSizes.includes(s.value);
                return (
                  <React.Fragment key={s.value}>
                  {i === topChips.cut && <View style={styles.chipsDivider} accessible={false} importantForAccessibility="no-hide-descendants" />}
                  <TouchableOpacity
                    onPress={() => toggleSize(s.value)}
                    activeOpacity={0.7}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={`Tamanho ${s.label}`}
                    style={[styles.sizeChip, isSelected && styles.sizeChipSelected, isSelected && { borderColor: brandingColors.primary, shadowColor: brandingColors.primary }]}
                  >
                    {isSelected && (
                      <LinearGradient
                        colors={[brandingColors.primary, brandingColors.secondary ?? brandingColors.primary]}
                        style={StyleSheet.absoluteFill}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                      />
                    )}
                    <Text style={[styles.sizeChipText, isSelected && styles.sizeChipTextSelected]}>
                      {s.label}
                    </Text>
                    {isSelected && (
                      <View style={styles.sizeChipCheck}>
                        <Ionicons name="checkmark" size={9} color={Colors.light.white} />
                      </View>
                    )}
                  </TouchableOpacity>
                  </React.Fragment>
                );
              })}
            </HScroll>
            {!!onCustomSize && (
              <View style={styles.customColorRow}>
                <TextInput
                  value={customSize}
                  onChangeText={setCustomSize}
                  label="Outro tamanho"
                  placeholder="Ex.: XG, 44"
                  mode="outlined"
                  dense
                  autoCapitalize="characters"
                  maxLength={12}
                  style={{ flex: 1 }}
                  returnKeyType="done"
                  onSubmitEditing={addCustomSize}
                  accessibilityLabel="Outro tamanho"
                />
                <AppButton variant="primary" size="md" label="Adicionar" disabled={!customSize.trim()} onPress={addCustomSize} />
              </View>
            )}
          </View>

          {/* ══ CORES ════════════════════════════════ */}
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <View style={styles.sectionLabelRow}>
                <View style={[styles.sectionAccent, { backgroundColor: Colors.light.warning }]} />
                <Text style={styles.sectionLabel}>CORES</Text>
                {selectedColors.length > 0 && (
                  <View style={[styles.countBadge, { backgroundColor: brandingColors.primary }]}>
                    <Text style={styles.countBadgeText}>{selectedColors.length}</Text>
                  </View>
                )}
              </View>
              {selectedColors.length > 0 && (
                <AppButton
                  variant="text"
                  size="sm"
                  label="Limpar"
                  textColor={Colors.light.error}
                  onPress={() => { onColorsChange([]); onColorSizesChange({}); }}
                />
              )}
            </View>

            {/* Pills das cores selecionadas */}
            {selectedColors.length > 0 && (
              <HScroll
                
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.selectedColorPills}
              >
                {selectedColors.map(colorValue => {
                  const colorDef = DEFAULT_COLORS.find(c => c.value === colorValue);
                  return (
                    <TouchableOpacity
                      key={colorValue}
                      onPress={() => toggleColor(colorValue)}
                      style={styles.selectedColorPill}
                      activeOpacity={0.7}
                    >
                      <View style={[
                        styles.selectedColorPillDot,
                        { backgroundColor: colorDef?.hex || colorNameToHex(colorValue) || Colors.light.textTertiary },
                      ]} />
                      <Text style={styles.selectedColorPillText}>{colorValue}</Text>
                      <Ionicons name="close-circle" size={13} color={Colors.light.textTertiary} />
                    </TouchableOpacity>
                  );
                })}
              </HScroll>
            )}

            {/* Grade agrupada por categoria */}
            <View style={styles.colorPickerGroups}>
              {COLOR_GROUPS.map((group: ColorGroup) => (
                <View key={group.label} style={styles.colorGroupSection}>
                  <View style={styles.colorGroupSectionLabelRow}>
                    <Text style={styles.colorGroupSectionLabel}>{group.label}</Text>
                    <View style={styles.colorGroupSectionLine} />
                  </View>
                  {/* cada grupo de cor numa fileira só, que rola para o lado com setas (padrão HScroll), em vez de quebrar em várias linhas */}
                  <HScroll horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.colorGridRow} testID={`color-row-${group.label}`}>
                    {group.colors.map((c: ColorOption) => {
                      const isSelected = selectedColors.includes(c.value);
                      const useDarkIcon = needsDarkCheck(c.hex);
                      return (
                        <TouchableOpacity
                          key={c.value}
                          onPress={() => toggleColor(c.value)}
                          style={styles.colorSwatchWrapper}
                          activeOpacity={0.75}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked: isSelected }}
                          accessibilityLabel={`Cor ${c.label}`}
                        >
                          <View style={[
                            styles.colorSwatchRing,
                            isSelected && { borderColor: c.hex || brandingColors.primary },
                          ]}>
                            <View style={[
                              styles.colorSwatch,
                              { backgroundColor: c.hex || Colors.light.border },
                              !c.hex && styles.colorSwatchFallback,
                              useDarkIcon && styles.colorSwatchLight,
                            ]}>
                              {isSelected && (
                                <Ionicons
                                  name="checkmark"
                                  size={14}
                                  color={useDarkIcon ? '#111' : Colors.light.white}
                                />
                              )}
                            </View>
                          </View>
                          <Text style={styles.colorSwatchName} numberOfLines={2}>{c.label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </HScroll>
                </View>
              ))}
            </View>

            {/* Outra cor: qualquer nome que não esteja na paleta */}
            <View style={styles.customColorRow}>
              <TextInput
                value={customColor}
                onChangeText={setCustomColor}
                label="Outra cor"
                placeholder="Ex.: Verde Cítrico"
                mode="outlined"
                dense
                autoCapitalize="words"
                maxLength={50}
                style={{ flex: 1 }}
                returnKeyType="done"
                onSubmitEditing={addCustomColor}
              />
              <TouchableOpacity
                onPress={addCustomColor}
                disabled={!customColor.trim()}
                activeOpacity={0.8}
                style={[styles.customColorButton, { backgroundColor: brandingColors.primary }, !customColor.trim() && { opacity: 0.4 }]}
              >
                <Text style={styles.customColorButtonText}>Adicionar</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* ══ GRADE DE VARIANTES ═══════════════════ */}
          {displayableVariants ? (
            <View style={styles.variantSection}>
              {/* Header da grade */}
              <View style={styles.variantSectionHeader}>
                <View style={[styles.variantCountPill, { backgroundColor: brandingColors.primary + '15' }]}>
                  <Ionicons name="grid-outline" size={13} color={brandingColors.primary} />
                  <Text style={[styles.variantCountText, { color: brandingColors.primary }]}>
                    {variantCount} {variantCount !== 1 ? 'variações' : 'variação'}
                  </Text>
                </View>
                {!receive && basePrice > 0 && (
                  <AppButton
                    variant="ghost"
                    size="sm"
                    icon="sync-outline"
                    label="Redefinir preços"
                    onPress={applyBasePriceToAll}
                    style={{ borderWidth: 1, borderColor: Colors.light.border }}
                  />
                )}
              </View>

              {/* Cards agrupados por cor */}
              {(selectedColors.length > 0 ? selectedColors : ['—']).map((color, colorIdx) => {
                const colorDef = DEFAULT_COLORS.find(c => c.value === color);
                // Tamanhos específicos desta cor (ou global se não houver override)
                const sizesForColor = color === '—' ? selectedSizes : (colorSizes[color] ?? selectedSizes);
                const sizesBase = sizesForColor.length > 0 ? sizesForColor : ['—'];
                // Receber compra: tamanhos sempre na ordem natural (a grade fechada depende dela); '—' (sem tamanho) primeiro
                const sizes = receive
                  ? [...sizesBase.filter((x) => x === '—'), ...sortSizes(sizesBase.filter((x) => x !== '—'))]
                  : sizesBase;
                const presets = receive ? gradePresets(sizes.filter((x) => x !== '—')) : [];

                // Verifica se alguma variante desta cor tem preço customizado
                const hasAnyCustom = !receive && sizes.some(s => hasCustomPrice(color, s));

                // Receber compra: a fila completa de tamanhos desta cor só abre em "Mudar tamanhos" (o normal é igual ao de todas as
                // cores, e os cartões abaixo já mostram o que foi escolhido). Cor sem tamanho nenhum mostra a fila direto, para escolher.
                const canEditSizes = receive && color !== '—' && sizesForColor.length > 0;
                const sizesRowOpen = !canEditSizes || !!openColorSizes[color];
                const colorChips = orderedChips(sizesForColor);

                return (
                  <View key={color} style={[styles.colorGroup, colorIdx > 0 && { marginTop: 10 }]}>
                    {/* Cabeçalho do grupo */}
                    <View style={styles.colorGroupHeader}>
                      <View style={[
                        styles.colorGroupDot,
                        colorDef?.hex
                          ? { backgroundColor: colorDef.hex }
                          : { backgroundColor: Colors.light.textTertiary },
                      ]} />
                      <Text style={styles.colorGroupName}>
                        {color === '—' ? 'Sem cor' : color}
                      </Text>
                      {hasAnyCustom && (
                        <View style={styles.colorGroupCustomBadge}>
                          <Text style={styles.colorGroupCustomBadgeText}>preços customizados</Text>
                        </View>
                      )}
                      <View style={styles.colorGroupLine} />
                      {canEditSizes && (
                        <AppButton
                          variant="text"
                          size="sm"
                          label={sizesRowOpen ? 'Pronto' : 'Mudar tamanhos'}
                          onPress={() => {
                            LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                            setOpenColorSizes((prev) => ({ ...prev, [color]: !prev[color] }));
                          }}
                        />
                      )}
                      {/* Botão de edição em lote */}
                      {!receive && (
                        <AppButton
                          variant="secondary"
                          size="sm"
                          icon="create-outline"
                          label="Editar preços"
                          onPress={() => openBatchEdit(color)}
                        />
                      )}
                    </View>

                    {/* Seleção de tamanhos desta cor */}
                    {color !== '—' && sizesRowOpen && (
                      <HScroll

                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.colorGroupSizesRow}
                        resetKey={receive ? sizesForColor.join('|') : undefined}
                      >
                        {colorChips.items.map((s: SizeOption, i: number) => {
                          const isSel = sizesForColor.includes(s.value);
                          return (
                            <React.Fragment key={s.value}>
                            {i === colorChips.cut && <View style={styles.chipsDivider} accessible={false} importantForAccessibility="no-hide-descendants" />}
                            <TouchableOpacity
                              onPress={() => toggleColorSize(color, s.value)}
                              activeOpacity={0.7}
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: isSel }}
                              accessibilityLabel={`Tamanho ${s.label} de ${color}`}
                              style={[styles.colorGroupSizeChip, isSel && { borderColor: brandingColors.primary }]}
                            >
                              {isSel && (
                                <LinearGradient
                                  colors={[brandingColors.primary, brandingColors.secondary ?? brandingColors.primary]}
                                  style={StyleSheet.absoluteFill}
                                  start={{ x: 0, y: 0 }}
                                  end={{ x: 1, y: 1 }}
                                />
                              )}
                              <Text style={[styles.colorGroupSizeText, isSel && styles.colorGroupSizeTextSelected]}>
                                {s.label}
                              </Text>
                            </TouchableOpacity>
                            </React.Fragment>
                          );
                        })}
                      </HScroll>
                    )}

                    {/* Quantidade de todos os tamanhos desta cor de uma vez (cada tamanho ainda pode ser ajustado).
                        Com um tamanho só não aparece: o cartão dele já é o contador. */}
                    {showSameQtyRow(sizes) && (
                    <View style={styles.qtyAllRow}>
                      <Text style={styles.qtyAllLabel}>Mesma quantidade em todos os tamanhos</Text>
                      <View style={styles.qtyStepper}>
                        <TouchableOpacity style={styles.qtyStepBtn} onPress={() => stepQtyAll(color, sizes, -1)} accessibilityLabel={`Diminuir um em todos os tamanhos de ${color}`}>
                          <Ionicons name="remove" size={18} color={brandingColors.primary} />
                        </TouchableOpacity>
                        <RNTextInput
                          style={styles.qtyAllInput}
                          keyboardType="number-pad"
                          placeholder=""
                          placeholderTextColor={Colors.light.textTertiary}
                          maxLength={4}
                          returnKeyType="done"
                          selectTextOnFocus
                          value={commonQty(color, sizes) > 0 ? String(commonQty(color, sizes)) : ''}
                          onChangeText={(t) => setQtyAll(color, sizes, t)}
                          accessibilityLabel={`Mesma quantidade em todos os tamanhos de ${color}`}
                        />
                        <TouchableOpacity style={styles.qtyStepBtn} onPress={() => stepQtyAll(color, sizes, 1)} accessibilityLabel={`Aumentar um em todos os tamanhos de ${color}`}>
                          <Ionicons name="add" size={18} color={brandingColors.primary} />
                        </TouchableOpacity>
                      </View>
                    </View>
                    )}

                    {/* Grade fechada (caixa do fornecedor): soma uma quantidade por tamanho de uma vez */}
                    {presets.length > 0 && (
                      <View style={styles.qtyAllRow}>
                        <Text style={styles.qtyAllLabel}>Grade fechada</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flexShrink: 1, justifyContent: 'flex-end' }}>
                          {presets.map((g) => (
                            <AppButton key={g.label} variant="outlined" size="sm" label={`+ ${g.label}`}
                              onPress={() => addGradeToColor(color, sizes.filter((x) => x !== '—'), g.per)} />
                          ))}
                          <AppButton variant="text" size="sm" label="Zerar" textColor={Colors.light.error}
                            onPress={() => clearColorQty(color, sizes)} />
                        </View>
                      </View>
                    )}

                    {/* Chips de tamanho com preço */}
                    <View style={styles.variantChipsGrid}>
                      {sizes.map(size => {
                        const isCustom = hasCustomPrice(color, size);
                        const price = getPriceForVariant(color, size);
                        return (
                          <TouchableOpacity
                            key={size}
                            style={[styles.variantCard, isCustom && styles.variantCardCustom, isCustom && { borderColor: brandingColors.primary, backgroundColor: brandingColors.primary + '08', shadowColor: brandingColors.primary }]}
                            onPress={receive ? undefined : () => openBatchEdit(color)}
                            activeOpacity={receive ? 1 : 0.7}
                          >
                            {/* Tamanho */}
                            <View style={[styles.variantCardSizeBadge, isCustom && styles.variantCardSizeBadgeCustom, isCustom && { backgroundColor: brandingColors.primary + '20' }]}>
                              <Text style={[styles.variantCardSizeText, isCustom && styles.variantCardSizeTextCustom, isCustom && { color: brandingColors.primary }]}>
                                {size === '—' ? '—' : size}
                              </Text>
                            </View>
                            {/* Preço */}
                            {!receive && (
                              <Text style={[styles.variantCardPrice, isCustom && styles.variantCardPriceCustom, isCustom && { color: brandingColors.primary }]}>
                                {price > 0 ? `R$\u00a0${price.toFixed(2).replace('.', ',')}` : '—'}
                              </Text>
                            )}
                            {/* Quantidade a lançar: - campo + (cada variação tem a sua) */}
                            <View style={styles.qtyStepper}>
                              <TouchableOpacity style={styles.qtyStepBtn} onPress={() => stepQty(color, size, -1)} accessibilityLabel={`Diminuir quantidade ${color} ${size}`}>
                                <Ionicons name="remove" size={18} color={brandingColors.primary} />
                              </TouchableOpacity>
                              <RNTextInput
                                style={[styles.variantCardQty, qtyOf(color, size) > 0 && { borderColor: brandingColors.primary, color: brandingColors.primary }]}
                                value={qtyOf(color, size) > 0 ? String(qtyOf(color, size)) : ''}
                                onChangeText={(t) => setQty(color, size, t)}
                                keyboardType="number-pad"
                                placeholder="0"
                                placeholderTextColor={Colors.light.textTertiary}
                                maxLength={4}
                                returnKeyType="done"
                                selectTextOnFocus
                                accessibilityLabel={`Quantidade ${color} ${size}`}
                              />
                              <TouchableOpacity style={styles.qtyStepBtn} onPress={() => stepQty(color, size, 1)} accessibilityLabel={`Aumentar quantidade ${color} ${size}`}>
                                <Ionicons name="add" size={18} color={brandingColors.primary} />
                              </TouchableOpacity>
                            </View>
                            {/* Indicador de preço personalizado */}
                            {isCustom && (
                              <View style={styles.variantCardCustomBadge}>
                                <Ionicons name="star" size={8} color={Colors.light.warning} />
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                );
              })}

              {(() => {
                let pieces = 0;
                let withQty = 0;
                let total = 0;
                (selectedColors.length > 0 ? selectedColors : ['—']).forEach((c) => {
                  const base = c === '—' ? selectedSizes : (colorSizes[c] ?? selectedSizes);
                  const szs = base.length > 0 ? base : ['—'];
                  szs.forEach((sz) => {
                    total += 1;
                    const q = qtyOf(c, sz);
                    if (q > 0) { withQty += 1; pieces += q; }
                  });
                });
                if (pieces === 0) return null;
                return (
                  <Text style={styles.qtyTotal}>
                    {pieces} {pieces === 1 ? 'peça' : 'peças'} · {withQty} de {total} variações com quantidade
                  </Text>
                );
              })()}

              <View style={styles.tapHintRow}>
                <Ionicons name="hand-left-outline" size={11} color={Colors.light.textTertiary} />
                {receive ? (
                  <Text style={styles.tapHintText}>Use − e + (ou digite) em cada tamanho. Tamanho com 0 peça não entra na compra.</Text>
                ) : (
                  <Text style={styles.tapHintText}>
                    Toque em um card ou em "Editar preços" para ajustar valores · <Ionicons name="star" size={10} color={Colors.light.warning} /> preço customizado
                  </Text>
                )}
              </View>
            </View>
          ) : (
            <View style={styles.emptyState}>
              <View style={[styles.emptyIconBubble, { backgroundColor: brandingColors.primary + '12' }]}>
                <Ionicons name="add-circle-outline" size={32} color={brandingColors.primary} />
              </View>
              <Text style={styles.emptyTitle}>Selecione tamanhos e/ou cores</Text>
              <Text style={styles.emptySubtitle}>
                A grade de variações aparecerá aqui
              </Text>
            </View>
          )}

          {/* Erro de validação */}
          {validationError && (
            <View style={styles.errorRow}>
              <Ionicons name="alert-circle-outline" size={14} color={Colors.light.error} />
              <Text style={styles.errorText}>{validationError}</Text>
            </View>
          )}
        </View>
      )}

      {/* ── Modal de edição de preços em lote (por cor) ────── */}
      <Modal
        visible={!!batchEdit}
        transparent
        animationType="slide"
        onRequestClose={() => setBatchEdit(null)}
      >
        <TouchableOpacity
          style={[styles.modalOverlay, desktopSheet.overlay]}
          onPress={() => setBatchEdit(null)}
          activeOpacity={1}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={[{ width: '100%' }, desktopSheet.sheet && { maxWidth: desktopSheet.sheet.maxWidth }]}
          >
            <TouchableOpacity
              style={[styles.modalSheet, desktopSheet.sheet]}
              activeOpacity={1}
              onPress={() => {}}
            >
            <View style={styles.modalHandle} />

            {/* Título */}
            <View style={styles.modalTitleRow}>
              {batchEditColorDef?.hex ? (
                <View style={[styles.modalColorDot, { backgroundColor: batchEditColorDef.hex }]} />
              ) : (
                <View style={[styles.modalColorDot, { backgroundColor: Colors.light.textTertiary }]} />
              )}
              <View style={styles.modalTitleBlock}>
                <Text style={styles.modalTitle}>
                  {batchEdit?.color === '—' ? 'Sem cor' : batchEdit?.color ?? ''}
                </Text>
                <Text style={styles.modalSubtitle}>
                  Defina o preço de cada tamanho
                </Text>
              </View>
            </View>

            {/* Atalhos globais */}
            {basePrice > 0 && (
              <View style={styles.modalQuickActionsRow}>
                <Text style={styles.modalQuickActionsLabel}>Aplicar a todos:</Text>
                <HScroll showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                  {[
                    { label: 'Preço base', value: basePrice },
                    { label: '+5%', value: basePrice * 1.05 },
                    { label: '+10%', value: basePrice * 1.1 },
                    { label: '+20%', value: basePrice * 1.2 },
                    { label: '-5%', value: basePrice * 0.95 },
                    { label: '-10%', value: basePrice * 0.9 },
                  ].map((item) => (
                    <TouchableOpacity
                      key={item.label}
                      style={styles.globalQuickBtn}
                      onPress={() => applyToAllSizes(item.value.toFixed(2))}
                    >
                      <Text style={styles.globalQuickBtnLabel}>{item.label}</Text>
                      <Text style={styles.globalQuickBtnValue}>
                        R$ {item.value.toFixed(2).replace('.', ',')}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </HScroll>
              </View>
            )}

            {/* Lista de tamanhos com campos de preço */}
            <ScrollView
              style={styles.batchSizeList}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {batchEdit && Object.entries(batchEdit.prices).map(([size, priceStr], idx) => {
                // unmaskCurrency lida corretamente com "1.234,56" → 1234.56
                const currentNum = unmaskCurrency(priceStr);
                const margin = costPrice > 0 && currentNum > costPrice
                  ? ((currentNum - costPrice) / costPrice * 100)
                  : null;

                return (
                  <View key={size} style={[styles.batchRow, idx > 0 && styles.batchRowBorder]}>
                    {/* Badge do tamanho */}
                    <View style={styles.batchSizeBadge}>
                      <Text style={styles.batchSizeLabel}>{size === '—' ? '—' : size}</Text>
                    </View>

                    {/* Campo de preço */}
                    <View style={styles.batchInputWrapper}>
                      <Text style={styles.batchInputPrefix}>R$</Text>
                      <TextInput
                        value={priceStr}
                        onChangeText={(v) => updateBatchPrice(size, v)}
                        mode="flat"
                        keyboardType="decimal-pad"
                        style={styles.batchInput}
                        underlineColor="transparent"
                        activeUnderlineColor={brandingColors.primary}
                        dense
                        returnKeyType="next"
                        blurOnSubmit={false}
                      />
                    </View>

                    {/* Margem de lucro */}
                    <View style={styles.batchMarginWrapper}>
                      {margin !== null ? (
                        <View style={[
                          styles.batchMarginBadge,
                          margin >= 30
                            ? styles.batchMarginGood
                            : margin >= 10
                            ? styles.batchMarginOk
                            : styles.batchMarginLow,
                        ]}>
                          <Text style={[
                            styles.batchMarginText,
                            margin >= 30
                              ? styles.batchMarginTextGood
                              : margin >= 10
                              ? styles.batchMarginTextOk
                              : styles.batchMarginTextLow,
                          ]}>
                            {formatPercent(margin, 0)}
                          </Text>
                        </View>
                      ) : (
                        <View style={styles.batchMarginBadge}>
                          <Text style={styles.batchMarginText}>—</Text>
                        </View>
                      )}
                    </View>

                    {/* Atalhos rápidos por linha */}
                    {basePrice > 0 && (
                      <TouchableOpacity
                        style={styles.batchResetBtn}
                        onPress={() => updateBatchPrice(size, basePrice.toFixed(2))}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Ionicons name="refresh" size={14} color={Colors.light.textTertiary} />
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })}

              {/* Legenda de margem */}
              {costPrice > 0 && (
                <View style={styles.marginLegend}>
                  <View style={styles.marginLegendItem}>
                    <View style={[styles.marginLegendDot, { backgroundColor: Colors.light.success }]} />
                    <Text style={styles.marginLegendText}>≥30% bom</Text>
                  </View>
                  <View style={styles.marginLegendItem}>
                    <View style={[styles.marginLegendDot, { backgroundColor: Colors.light.warning }]} />
                    <Text style={styles.marginLegendText}>10–29% ok</Text>
                  </View>
                  <View style={styles.marginLegendItem}>
                    <View style={[styles.marginLegendDot, { backgroundColor: Colors.light.error }]} />
                    <Text style={styles.marginLegendText}>&lt;10% baixo</Text>
                  </View>
                </View>
              )}
            </ScrollView>

            {/* Ações do modal */}
            <View style={styles.modalActions}>
              <AppButton variant="outlined" size="md" label="Cancelar" onPress={() => setBatchEdit(null)} style={styles.modalBtn} />
              <AppButton variant="primary" size="md" icon="checkmark" label="Salvar preços" onPress={saveBatchEdit} style={styles.modalBtn} />
            </View>
            </TouchableOpacity>
          </KeyboardAvoidingView>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────────

const createStyles = (brand: string) => StyleSheet.create({
  root: {},

  // ── Toggle ──────────────────────────────────────────────
  toggleRow: {
    borderRadius: 14,
    overflow: 'hidden',
  },
  toggleGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
  },
  toggleLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  toggleTextBlock: {
    flex: 1,
  },
  toggleIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: Colors.light.backgroundSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleIconBoxActive: {
    backgroundColor: brand,
  },
  toggleTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.light.text,
  },
  toggleTitleActive: {
    color: brand,
  },
  toggleSubtitle: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },

  // ── Expanded body ────────────────────────────────────────
  expandedContent: {
    marginTop: 16,
    gap: 20,
  },

  // ── Section ──────────────────────────────────────────────
  section: {
    gap: 10,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionAccent: {
    width: 3,
    height: 14, // altura-fixa-ok: barrinha de destaque do título
    borderRadius: 2,
    backgroundColor: brand,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.light.textSecondary,
    letterSpacing: 1,
  },
  countBadge: {
    backgroundColor: brand,
    borderRadius: 10,
    minWidth: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  countBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.light.white,
  },
  sectionActions: {
    flexDirection: 'row',
    gap: 12,
  },

  // ── Size chips ─────────────────────────────────────────
  chipsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  chipsHint: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    marginBottom: 6,
  },
  // risco entre os tamanhos escolhidos (começo da fila) e os que faltam; estica até a altura dos chips, sem altura fixa
  chipsDivider: {
    width: 1.5,
    alignSelf: 'stretch',
    marginHorizontal: 2,
    borderRadius: 1,
    backgroundColor: Colors.light.border,
  },
  sizeChip: {
    minHeight: 44,
    minWidth: 52,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    overflow: 'hidden',
    backgroundColor: Colors.light.card,
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 2,
    elevation: 1,
  },
  sizeChipSelected: {
    borderColor: brand,
    shadowColor: brand,
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 3,
  },
  sizeChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  sizeChipTextSelected: {
    color: Colors.light.white,
  },
  sizeChipCheck: {
    position: 'absolute',
    top: 3,
    right: 4,
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ── Color swatches ─────────────────────────────────────
  colorSwatchesRow: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  colorSwatchWrapper: {
    alignItems: 'center',
    width: 68,
    marginBottom: 4,
  },
  colorSwatchName: {
    fontSize: 12,
    lineHeight: 15,
    textAlign: 'center',
    color: Colors.light.textSecondary,
    marginTop: 1,
  },
  customColorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  customColorButton: {
    paddingHorizontal: 16,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  customColorButtonText: { color: Colors.light.white, fontWeight: '700' },
  colorSwatchRing: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 2.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 2,
  },
  colorSwatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // cor clara (branco, off-white, zebra...): contorno para não sumir no fundo branco
  colorSwatchLight: { borderWidth: 1, borderColor: Colors.light.textTertiary },
  colorSwatchFallback: {
    backgroundColor: Colors.light.backgroundSecondary,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  colorLabel: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    textAlign: 'center',
    fontWeight: '500',
  },

  // ── Color grid picker ─────────────────────────────────
  colorPickerGroups: {
    gap: 12,
  },
  colorGroupSection: {
    gap: 8,
  },
  colorGroupSectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  colorGroupSectionLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.light.textTertiary,
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  colorGroupSectionLine: {
    flex: 1,
    height: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  colorGridRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    gap: 4,
    paddingRight: 8,
  },
  selectedColorPills: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 2,
    paddingHorizontal: 1,
  },
  selectedColorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  selectedColorPillDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.10)',
  },
  selectedColorPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.text,
  },

  // ── Variant section (cards agrupados por cor) ───────────
  variantSection: {
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 16,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: Colors.light.backgroundSecondary,
  },
  variantSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  variantCountPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: brand + '15',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  variantCountText: {
    fontSize: 12,
    fontWeight: '700',
    color: brand,
  },
  equalizeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: Colors.light.card,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  equalizeBtnText: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    fontWeight: '600',
  },

  // ── Per-color group ──────────────────────────────────────
  colorGroup: {},
  colorGroupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  colorGroupDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: 'rgba(0,0,0,0.08)',
  },
  colorGroupName: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.text,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  colorGroupLine: {
    flex: 1,
    height: 1,
    backgroundColor: Colors.light.border,
  },

  // ── Per-color size chips (menores) ────────────────────────
  colorGroupSizesRow: {
    flexDirection: 'row',
    gap: 6,
    paddingBottom: 10,
    paddingHorizontal: 1,
  },
  colorGroupSizeChip: {
    height: 30,
    minWidth: 38,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    overflow: 'hidden',
    backgroundColor: Colors.light.card,
  },
  colorGroupSizeChipSelected: {
    borderColor: brand,
  },
  colorGroupSizeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  colorGroupSizeTextSelected: {
    color: Colors.light.white,
  },

  // ── Variant cards grid ────────────────────────────────
  variantChipsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  variantCard: {
    backgroundColor: Colors.light.card,
    borderRadius: 12,
    paddingHorizontal: 6,
    paddingVertical: 10,
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    minWidth: 72,
    position: 'relative',
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 3,
    elevation: 1,
  },
  variantCardCustom: {
    borderColor: brand,
    backgroundColor: brand + '08',
    shadowColor: brand,
    shadowOpacity: 0.15,
    shadowRadius: 6,
    elevation: 3,
  },
  variantCardSizeBadge: {
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginBottom: 5,
  },
  variantCardSizeBadgeCustom: {
    backgroundColor: brand + '20',
  },
  variantCardSizeText: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.light.text,
  },
  variantCardSizeTextCustom: {
    color: brand,
  },
  variantCardPrice: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  variantCardPriceCustom: {
    color: VALUE_COLORS.neutral,
    fontWeight: '700',
  },
  variantCardCustomBadge: {
    position: 'absolute',
    top: 3,
    right: 4,
  },
  variantCardCustomBadgeText: {
    fontSize: 12,
    color: Colors.light.warning,
  },

  qtyStepper: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 },
  // 40x44: área de toque mínima (antes 22x32, fácil errar a peça)
  qtyStepBtn: {
    width: 40, height: 44, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.light.background, borderWidth: 1, borderColor: Colors.light.border,
  },
  qtyAllRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 },
  qtyAllLabel: { fontSize: 12, color: Colors.light.textSecondary, flex: 1 },
  qtyAllInput: {
    width: 56, height: 44, borderRadius: 10, borderWidth: 1.5, borderColor: Colors.light.border,
    backgroundColor: Colors.light.card, textAlign: 'center', fontSize: 14, fontWeight: '700', color: Colors.light.text, paddingVertical: 0,
  },
  variantCardQty: {
    width: 44, height: 44, borderRadius: 10, borderWidth: 1.5, borderColor: Colors.light.border,
    backgroundColor: Colors.light.background, textAlign: 'center', fontSize: 14, fontWeight: '700', color: Colors.light.text, paddingVertical: 0,
  },
  qtyTotal: { marginTop: 12, fontSize: 13, fontWeight: '700', color: Colors.light.text },
  tapHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  tapHintText: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    flex: 1,
    lineHeight: 14,
  },

  // ── Color group badge + edit button ────────────────────
  colorGroupCustomBadge: {
    backgroundColor: Colors.light.warningLight,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  colorGroupCustomBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.warning,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  // ── Empty state ───────────────────────────────────────
  emptyState: {
    alignItems: 'center',
    paddingVertical: 24,
    gap: 8,
  },
  emptyIconBubble: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: brand + '12',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  emptySubtitle: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    textAlign: 'center',
    paddingHorizontal: 20,
  },

  // ── Validation error ──────────────────────────────────
  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: Colors.light.error + '12',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    fontSize: 12,
    color: Colors.light.error,
    flex: 1,
  },

  // ── Price edit modal (batch) ──────────────────────────
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: Colors.light.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingBottom: Platform.OS === 'ios' ? 40 : 28,
    paddingTop: 16,
    gap: 14,
    minHeight: '70%',
    maxHeight: '95%',
  },
  modalHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: Colors.light.border,
    alignSelf: 'center',
    marginBottom: 4,
  },
  modalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  modalColorDot: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 2,
    borderColor: 'rgba(0,0,0,0.08)',
  },
  modalTitleBlock: {
    flex: 1,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.light.text,
  },
  modalSubtitle: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    marginTop: 1,
  },

  // Atalhos globais
  modalQuickActionsRow: {
    gap: 8,
  },
  modalQuickActionsLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  globalQuickBtn: {
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    alignItems: 'center',
    gap: 2,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  globalQuickBtnLabel: {
    fontSize: 12,
    color: Colors.light.textSecondary,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  globalQuickBtnValue: {
    fontSize: 12,
    color: Colors.light.text,
    fontWeight: '700',
  },

  // Lista de tamanhos no modal
  batchSizeList: {
    maxHeight: 320,
  },
  batchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 10,
  },
  batchRowBorder: {
    borderTopWidth: 1,
    borderTopColor: Colors.light.backgroundSecondary,
  },
  batchSizeBadge: {
    width: 44,
    height: 38,
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  batchSizeLabel: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.light.text,
  },
  batchInputWrapper: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    paddingLeft: 10,
    overflow: 'hidden',
    minHeight: 46,
  },
  batchInputPrefix: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.light.textTertiary,
    marginRight: 4,
  },
  batchInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '700',
    backgroundColor: 'transparent',
    minHeight: 44,
  },
  batchMarginWrapper: {
    width: 44,
    alignItems: 'center',
  },
  batchMarginBadge: {
    borderRadius: 8,
    paddingHorizontal: 5,
    paddingVertical: 3,
    backgroundColor: Colors.light.backgroundSecondary,
    alignItems: 'center',
  },
  batchMarginGood: {
    backgroundColor: Colors.light.successLight,
  },
  batchMarginOk: {
    backgroundColor: Colors.light.warningLight,
  },
  batchMarginLow: {
    backgroundColor: Colors.light.errorLight,
  },
  batchMarginText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.light.textTertiary,
  },
  batchMarginTextGood: {
    color: '#065F46',
  },
  batchMarginTextOk: {
    color: Colors.light.warningDarker,
  },
  batchMarginTextLow: {
    color: '#991B1B',
  },
  batchResetBtn: {
    width: 30,
    minHeight: 30,
    borderRadius: 8,
    backgroundColor: Colors.light.backgroundSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // Legenda de margem
  marginLegend: {
    flexDirection: 'row',
    gap: 14,
    paddingTop: 10,
    paddingBottom: 4,
    justifyContent: 'center',
  },
  marginLegendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  marginLegendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  marginLegendText: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    fontWeight: '600',
  },

  modalActions: {
    flexDirection: 'row',
    gap: 10,
  },
  modalBtn: {
    flex: 1,
  },
});
