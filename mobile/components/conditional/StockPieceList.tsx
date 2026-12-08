/**
 * Lista de peças com estoque do passo "Peças" do novo envio condicional.
 * Já vem aberta (sem botão e sem janela): busca no topo, um cartão por produto e, ao tocar, as cores e tamanhos com
 * estoque. Tocar numa cor e tamanho soma 1 peça no envio; a lista continua aberta para somar as próximas.
 * Mesma consulta e mesma busca da janela de produtos da venda (`['grouped-products-modal', true]`): variação sem estoque nem aparece.
 * O `header` (título, leitor de etiquetas, peças já escolhidas) rola junto com a lista, para caber em celular pequeno.
 */
import React, { useMemo, useState } from 'react';
import { FlatList, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';

import EmptyState from '@/components/ui/EmptyState';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { getGroupedProducts } from '@/services/productService';
import { formatVariantLabel } from '@/services/productVariantService';
import { filterProductsBySearch, sellableProducts } from '@/utils/searchMatch';
import { formatCurrency } from '@/utils/format';
import { plural } from '@/utils/plural';
import type { ProductGrouped, ProductVariant } from '@/types';

interface Props {
  /** o que vem antes da lista (rola junto) */
  header: React.ReactElement;
  /** peças já no envio: chave `${produto}_${variação}` e a quantidade */
  inShipment: Record<string, number>;
  onAdd: (product: ProductGrouped, variant: ProductVariant) => void;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}

export const pieceKey = (productId: number, variantId?: number) => `${productId}_${variantId ?? ''}`;

export default function StockPieceList({ header, inShipment, onAdd, style, contentContainerStyle }: Props) {
  const brand = useBrandingColors();
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['grouped-products-modal', true],
    queryFn: () => getGroupedProducts({ limit: 500, has_stock: true }),
  });

  const products = useMemo(() => filterProductsBySearch(sellableProducts(data ?? []), search), [data, search]);
  // a busca deixou um produto só: já mostra as cores e tamanhos dele
  const onlyOneId = search.trim() && products.length === 1 ? products[0].id : null;

  const searchBox = (
    <View>
      <Text style={styles.title}>Peças com estoque</Text>
      <View style={styles.searchWrap}>
        <Ionicons name="search-outline" size={16} color={Colors.light.textTertiary} />
        <TextInput
          style={styles.searchInput}
          placeholder="Buscar por nome, cor, tamanho ou código"
          placeholderTextColor={Colors.light.textTertiary}
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel="Buscar peça com estoque"
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => setSearch('')} hitSlop={8} accessibilityLabel="Limpar a busca">
            <Ionicons name="close-circle" size={16} color={Colors.light.textTertiary} />
          </TouchableOpacity>
        )}
      </View>
      {!isLoading && !isError && (
        <Text style={styles.count}>
          {search.trim() ? `${plural(products.length, 'produto encontrado', 'produtos encontrados')}` : plural(products.length, 'produto com estoque', 'produtos com estoque')}
        </Text>
      )}
    </View>
  );

  const renderProduct = ({ item }: { item: ProductGrouped }) => {
    const open = (openId ?? onlyOneId) === item.id;
    const sentOfProduct = item.variants.reduce((sum, v) => sum + (inShipment[pieceKey(item.id, v.id)] ?? 0), 0);
    return (
      <View style={styles.card}>
        <TouchableOpacity
          onPress={() => setOpenId(open ? null : item.id)}
          activeOpacity={0.75}
          style={[styles.productRow, open && { borderColor: brand.primary }]}
          accessibilityRole="button"
          accessibilityLabel={`${item.name}, ${plural(item.total_stock ?? 0, 'peça em estoque', 'peças em estoque')}`}
        >
          <View style={[styles.productIcon, { backgroundColor: brand.primary + '16' }]}>
            <Ionicons name="shirt-outline" size={18} color={brand.primary} />
          </View>
          <View style={styles.productInfo}>
            <Text style={styles.productName} numberOfLines={1}>{item.name}</Text>
            <Text style={styles.productSub} numberOfLines={1}>
              {plural(item.variants.length, 'cor ou tamanho', 'cores e tamanhos')}
              {sentOfProduct > 0 ? ` · ${plural(sentOfProduct, 'peça no envio', 'peças no envio')}` : ''}
            </Text>
          </View>
          <View style={styles.productRight}>
            {item.min_price !== item.max_price && <Text style={styles.priceFrom}>a partir de</Text>}
            <Text style={[styles.price, { color: brand.primary }]} numberOfLines={1}>{formatCurrency(item.min_price)}</Text>
            <Text style={styles.stockText}>{plural(item.total_stock ?? 0, 'em estoque', 'em estoque')}</Text>
          </View>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={open ? brand.primary : Colors.light.textTertiary} />
        </TouchableOpacity>

        {open && (
          <View style={styles.variants}>
            {item.variants.map((v) => {
              const stock = v.current_stock ?? 0;
              const sent = inShipment[pieceKey(item.id, v.id)] ?? 0;
              const full = sent >= stock;
              return (
                <TouchableOpacity
                  key={`${item.id}-${v.id}`}
                  onPress={() => !full && onAdd(item, v)}
                  disabled={full}
                  activeOpacity={0.75}
                  style={[styles.variantRow, sent > 0 && { borderColor: brand.primary }, full && styles.variantFull]}
                  accessibilityRole="button"
                  accessibilityLabel={`${formatVariantLabel(v) || 'Único'}: ${full ? 'todas as peças já estão no envio' : 'adicionar 1 peça ao envio'}`}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.variantLabel} numberOfLines={1}>{formatVariantLabel(v) || 'Único'}</Text>
                    <Text style={styles.variantSub} numberOfLines={1}>
                      {[v.display_code ?? (v.short_code != null ? `#${String(v.short_code).padStart(4, '0')}` : null), formatCurrency(Number(v.price) || 0), plural(stock, 'em estoque', 'em estoque')]
                        .filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  {sent > 0 && (
                    <View style={[styles.sentPill, { backgroundColor: brand.primary + '18' }]}>
                      <Text style={[styles.sentPillText, { color: brand.primary }]}>{full ? `${sent} no envio (todas)` : `${sent} no envio`}</Text>
                    </View>
                  )}
                  {!full && <Ionicons name="add-circle" size={26} color={brand.primary} />}
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </View>
    );
  };

  return (
    <FlatList
      data={isLoading || isError ? [] : products}
      renderItem={renderProduct}
      keyExtractor={(item) => String(item.id)}
      style={[Platform.OS === 'web' ? ({ overscrollBehavior: 'contain' } as any) : null, style]}
      contentContainerStyle={[styles.list, contentContainerStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      ListHeaderComponent={<>{header}{searchBox}</>}
      ListEmptyComponent={
        isLoading ? <ScreenLoader inline message="Carregando as peças..." />
        : isError ? <EmptyState icon="alert-circle-outline" title="Não foi possível carregar" description="Confira a conexão e abra o passo de novo." />
        : <EmptyState
            icon="shirt-outline"
            title={search.trim() ? 'Nenhuma peça encontrada' : 'Nenhuma peça com estoque'}
            description={search.trim() ? 'Tente outro nome, cor, tamanho ou código.' : 'Dê entrada de estoque para poder enviar peças.'}
          />
      }
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: theme.spacing.xl, gap: theme.spacing.sm },
  title: { fontSize: 16, fontWeight: '700', color: Colors.light.text, marginTop: 4, marginBottom: 8 },
  searchWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 8, height: 44,
    backgroundColor: Colors.light.backgroundSecondary, borderRadius: theme.borderRadius.xl,
    paddingHorizontal: theme.spacing.md, borderWidth: 1, borderColor: Colors.light.border,
  },
  searchInput: { flex: 1, fontSize: theme.fontSize.sm, color: Colors.light.text, height: 44 },
  count: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 8, marginBottom: 4 },
  card: { borderRadius: theme.borderRadius.xl, overflow: 'hidden', backgroundColor: Colors.light.card, ...theme.shadows.sm },
  productRow: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, padding: theme.spacing.sm + 2,
    borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.card,
  },
  productIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  productInfo: { flex: 1, minWidth: 0 },
  productName: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  productSub: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 1 },
  productRight: { alignItems: 'flex-end', flexShrink: 0 },
  priceFrom: { fontSize: 12, fontWeight: '600', color: Colors.light.textSecondary },
  price: { fontSize: theme.fontSize.sm, fontWeight: '700' },
  stockText: { fontSize: 12, color: Colors.light.textSecondary },
  variants: {
    borderTopWidth: 1, borderTopColor: Colors.light.border, backgroundColor: Colors.light.backgroundSecondary,
    padding: theme.spacing.sm, gap: theme.spacing.xs,
  },
  variantRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: Colors.light.card, borderRadius: theme.borderRadius.lg,
    paddingVertical: 9, paddingHorizontal: 12, borderWidth: 1, borderColor: Colors.light.border,
  },
  variantFull: { opacity: 0.55 },
  variantLabel: { fontSize: theme.fontSize.sm, fontWeight: '600', color: Colors.light.text },
  variantSub: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 1 },
  sentPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  sentPillText: { fontSize: 12, fontWeight: '700' },
});
