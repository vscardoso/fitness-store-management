import { useState, useMemo, useCallback, useRef } from 'react';
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  FlatList,
  RefreshControl,
  TouchableOpacity,
  TextInput,
  Animated,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { matchesProduct } from '@/utils/productSearch';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import { useAuth } from '@/hooks/useAuth';
import EmptyState from '@/components/ui/EmptyState';
import ProductGroupCard from '@/components/products/ProductGroupCard';
import FAB from '@/components/FAB';
import { getAllGroupedProducts, getGroupedProducts } from '@/services/productService';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import AppButton from '@/components/ui/AppButton';
import type { ProductGrouped } from '@/types';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { useIsDesktop } from '@/hooks/useLayout';
import DesktopProductsTable from '@/components/products/DesktopProductsTable';
import ScreenLoader from '@/components/ui/ScreenLoader';
import CameraScanSheet from '@/components/scan/CameraScanSheet';
import { normalizeScan } from '@/utils/scanLogic';
import { sortZeroStockLast, stockKind, type StockKind } from '@/utils/stockOrder';
import { useAuthStore } from '@/store/authStore';
import { canOpen } from '@/utils/routeAccess';

const PAGE_SIZE = 40;

/** Os cinco filtros da lista. "Estoque baixo" vem do endereço (?filter=low_stock) para o alerta da Início abrir já filtrado. */
type StockView = 'all' | StockKind;
const STOCK_CHIPS: { id: StockView | 'low'; label: string }[] = [
  { id: 'all', label: 'Todos' },
  { id: 'in_stock', label: 'Em estoque' },
  { id: 'low', label: 'Estoque baixo' },
  { id: 'sold_out', label: 'Esgotados' },
  { id: 'catalog', label: 'Só catálogo' },
];

/** Notebook (app web com 1024 px ou mais): tabela. Celular: a lista de cartões de sempre. */
export default function ProductsScreen() {
  const isDesktop = useIsDesktop();
  return isDesktop ? <DesktopProductsTable /> : <MobileProductsScreen />;
}

function MobileProductsScreen() {
  const router = useRouter();
  const canAdd = canOpen(useAuthStore((s) => s.user?.role), '/products/wizard');
  const { user } = useAuth();
  const brandingColors = useBrandingColors();
  const { filter } = useLocalSearchParams<{ filter?: string }>();
  const [searchQuery, setSearchQuery] = useState('');
  const [scanOpen, setScanOpen] = useState(false);   // leitor de QR dentro da busca
  // um filtro só (chips): Todos, Em estoque, Estoque baixo, Esgotados, Só catálogo. Estoque baixo vem do endereço (?filter=low_stock)
  const [view, setView] = useState<StockView>('all');
  const headerScale = useRef(new Animated.Value(0.94)).current;
  const headerOpacity = useRef(new Animated.Value(0)).current;
  const contentTranslateY = useRef(new Animated.Value(24)).current;
  const contentOpacity = useRef(new Animated.Value(0)).current;

  // showLowStock é derivado diretamente do param de URL (fonte única de verdade)
  // Isso garante que qualquer navegação com ?filter=low_stock sempre ativa o filtro
  const showLowStock = filter === 'low_stock';
  const activeChip: StockView | 'low' = showLowStock ? 'low' : view;

  /**
   * Infinite Query para buscar produtos AGRUPADOS com paginação
   * NOTA: searchQuery NÃO está no queryKey - a busca é feita localmente para ser instantânea
   */
  const {
    data,
    isLoading,
    isError,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    refetch,
    isRefetching,
  } = useInfiniteQuery({
    queryKey: ['grouped-products'], // Removido searchQuery - busca agora é local
    queryFn: async ({ pageParam = 0 }) => {
      // Sempre paginar normalmente - a busca é feita localmente
      const products = await getGroupedProducts({
        limit: PAGE_SIZE,
        skip: pageParam * PAGE_SIZE,
        sort: 'stock',     // zerados no fim da lista inteira, não só de cada página
      });
      return products;
    },
    getNextPageParam: (lastPage, allPages) => {
      // Se a última página tem menos produtos que PAGE_SIZE, não há mais páginas
      if (!lastPage || lastPage.length < PAGE_SIZE) {
        return undefined;
      }
      return allPages.length;
    },
    initialPageParam: 0,
  });

  // Filtro "Estoque Baixo" precisa ver TODOS os produtos, não só a página já
  // carregada pela infinite query — senão itens com estoque baixo que estão
  // em páginas ainda não buscadas somem da lista (bug real: dashboard contava
  // 13 produtos com estoque baixo, a tela só mostrava 1 por causa disso).
  const {
    data: allProductsData,
    isLoading: isLoadingAllProducts,
    refetch: refetchAllProducts,
  } = useQuery({
    queryKey: ['grouped-products', 'all'],
    queryFn: getAllGroupedProducts,
    // Busca também: o produto procurado pode estar numa página que ainda não carregou
    enabled: showLowStock || view !== 'all' || !!searchQuery.trim(),
  });

  // Auto-refresh quando a tela recebe foco;
  // Se vier com filtro de estoque baixo, garante que o toggle de estoque fica desativado
  useFocusEffect(
    useCallback(() => {
      headerScale.setValue(0.94);
      headerOpacity.setValue(0);
      contentTranslateY.setValue(24);
      contentOpacity.setValue(0);

      refetch();
      if (filter === 'low_stock') {
        refetchAllProducts();
      }

      Animated.parallel([
        Animated.spring(headerScale, {
          toValue: 1,
          useNativeDriver: true,
          friction: 8,
          tension: 70,
        }),
        Animated.timing(headerOpacity, {
          toValue: 1,
          duration: 220,
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.delay(140),
          Animated.parallel([
            Animated.spring(contentTranslateY, {
              toValue: 0,
              useNativeDriver: true,
              friction: 9,
              tension: 72,
            }),
            Animated.timing(contentOpacity, {
              toValue: 1,
              duration: 240,
              useNativeDriver: true,
            }),
          ]),
        ]),
      ]).start();

      // A entrada é só enfeite: se a animação travar (aba em segundo plano, janela
      // pequena, driver nativo ausente no web), a tela NÃO pode ficar invisível.
      const showNow = () => {
        headerScale.setValue(1);
        headerOpacity.setValue(1);
        contentTranslateY.setValue(0);
        contentOpacity.setValue(1);
      };
      const safety = setTimeout(showNow, 900);

      return () => {
        clearTimeout(safety);
        headerScale.stopAnimation();
        headerOpacity.stopAnimation();
        contentTranslateY.stopAnimation();
        contentOpacity.stopAnimation();
        showNow();
      };
    }, [refetch, refetchAllProducts, filter, headerScale, headerOpacity, contentTranslateY, contentOpacity])
  );

  /**
   * Flatten all pages into a single array and filter based on:
   * 1. Busca em tempo real (searchQuery) - FILTRO LOCAL INSTANTÂNEO
   * 2. Toggle de estoque (showOnlyWithStock)
   * PADRÃO: Mostra TODOS os produtos (com e sem estoque)
   */
  const products = useMemo(() => {
    // Com filtro de estoque baixo ativo, usa a lista COMPLETA (não paginada)
    // para não perder produtos que estão em páginas ainda não carregadas.
    const needAll = showLowStock || view !== 'all' || !!searchQuery.trim();
    const allProducts = needAll && allProductsData ? allProductsData : (data?.pages?.flat() ?? []);

    // busca: nome, marca, SKU, cor, tamanho e código da etiqueta (#054, 054, #054-1); mesma regra do computador
    let filtered = searchQuery.trim() ? allProducts.filter((product) => matchesProduct(product, searchQuery)) : allProducts;

    if (showLowStock) {
      filtered = filtered.filter((product) => {
        const threshold = product.min_stock_threshold ?? 3;
        return product.total_stock > 0 && product.total_stock <= threshold;
      });
    } else if (view !== 'all') {
      filtered = filtered.filter((product: any) => stockKind(product) === view);
    }

    // Todos: nada fica escondido, mas o que está zerado vai para o fim: com estoque, depois esgotado, depois só catálogo.
    // O servidor já entrega a lista paginada nessa ordem (sort=stock); aqui vale também quando a lista vem inteira (busca).
    if (!showLowStock && view === 'all') {
      filtered = sortZeroStockLast(filtered);
    }

    return filtered;
  }, [data, allProductsData, searchQuery, view, showLowStock]);

  const handleProductPress = useCallback((product: ProductGrouped) => {
    router.push(`/products/${product.id}`);
  }, [router]);

  const renderProduct = useCallback(({ item }: { item: ProductGrouped }) => {
    // Se item for null ou undefined, renderizar espaço vazio
    if (!item || !item.id) {
      return <View style={styles.emptyCard} />;
    }
    return <ProductGroupCard product={item} onPress={handleProductPress} />;
  }, [handleProductPress]);

  const emptyState = useMemo(() => {
    if (searchQuery.trim()) {
      return {
        icon: 'search-outline' as const,
        title: 'Nenhum resultado para sua busca',
        description: 'Tente outro nome, marca ou ajuste os filtros ativos.',
      };
    }

    const byView: Record<string, { icon: any; title: string; description: string }> = {
      low: { icon: 'warning-outline', title: 'Nenhum produto com estoque baixo', description: 'Quando algum item ficar abaixo do limite, ele aparece aqui automaticamente.' },
      in_stock: { icon: 'cube-outline', title: 'Nenhum produto em estoque', description: 'Quando uma compra for recebida, as peças aparecem aqui.' },
      sold_out: { icon: 'checkmark-circle-outline', title: 'Nenhum produto esgotado', description: 'Aqui entram as peças que você vendeu até acabar.' },
      catalog: { icon: 'albums-outline', title: 'Nenhum cadastro só de catálogo', description: 'Aqui ficam os produtos cadastrados que nunca tiveram venda e estão sem estoque.' },
    };
    if (activeChip !== 'all') return byView[activeChip];

    return null; // primeiro acesso — renderiza onboarding dedicado
  }, [searchQuery, activeChip]);

  if ((isLoading || (showLowStock && isLoadingAllProducts)) && !isRefetching) {
    return (
      <View style={styles.container}>
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more"
          title="Produtos"
          subtitle="0 produtos"
        />

        <ScreenLoader message="Carregando produtos..." />
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.container}>
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more"
          title="Produtos"
          subtitle="0 produtos"
        />

        <EmptyState
          icon="alert-circle-outline"
          title="Erro ao carregar produtos"
          description="Verifique sua conexão e tente novamente"
        />
      </View>
    );
  }

  const productCount = products?.length || 0;
  const loaded = (allProductsData && view !== 'all') || showLowStock ? (allProductsData ?? []) : (data?.pages?.flat() ?? []);
  const kinds = loaded.reduce((acc: Record<string, number>, p: any) => { const k = stockKind(p); acc[k] = (acc[k] ?? 0) + 1; return acc; }, {});
  const subtitle = showLowStock
    ? `${productCount} com estoque baixo`
    : [
        `${kinds.in_stock ?? 0} em estoque`,
        kinds.sold_out ? `${kinds.sold_out} ${kinds.sold_out === 1 ? 'esgotado' : 'esgotados'}` : '',
        kinds.catalog ? `${kinds.catalog} só catálogo` : '',
      ].filter(Boolean).join(' · ');
  const hasActiveFilter = activeChip !== 'all' || !!searchQuery.trim();

  return (
    <View style={styles.container}>
        <Animated.View
          style={[
            styles.headerAnimation,
            {
              opacity: headerOpacity,
              transform: [{ scale: headerScale }],
            },
          ]}
        >
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more"
          title="Produtos"
          subtitle={subtitle}
        />
        </Animated.View>

        <Animated.View
          style={[
            styles.contentAnimation,
            {
              opacity: contentOpacity,
              transform: [{ translateY: contentTranslateY }],
            },
          ]}
        >
        <View style={styles.topSection}>
          <View style={styles.searchRow}>
          <View style={[styles.searchbarWrapper, { flex: 1 }]}>
            <Ionicons name="search-outline" size={18} color={Colors.light.textTertiary} style={styles.searchIcon} />
            <TextInput
              placeholder="Buscar por nome, código ou marca..."
              placeholderTextColor={Colors.light.textTertiary}
              onChangeText={setSearchQuery}
              value={searchQuery}
              style={styles.searchbar}
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityLabel="Limpar a busca">
                <Ionicons name="close-circle" size={18} color={Colors.light.textTertiary} />
              </TouchableOpacity>
            )}
          </View>
          {/* Ler a etiqueta: botão de verdade (48 px, cor da loja), fora do campo de busca; antes era um glifo cinza de 18 px dentro dele */}
          <AppButton
            label="Ler a etiqueta com a câmera"
            icon="scan"
            iconOnly
            variant="primary"
            size="lg"
            onPress={() => setScanOpen(true)}
            style={styles.scanBtn}
          />
          </View>
          <CameraScanSheet
            visible={scanOpen}
            onClose={() => setScanOpen(false)}
            closeOnScan
            hint="Aponte para o QR da etiqueta: a lista mostra a peça."
            onCode={(raw) => {
              // PV#101-1 vira #101-1: a busca da lista já entende o código da etiqueta, o SKU e o nome
              setSearchQuery(normalizeScan(raw).replace(/^pv/i, ''));
              setScanOpen(false);
            }}
          />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow} accessibilityRole="tablist">
            {STOCK_CHIPS.map((chip) => {
              const on = activeChip === chip.id;
              return (
                <TouchableOpacity
                  key={chip.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`Mostrar: ${chip.label}`}
                  activeOpacity={0.72}
                  onPress={() => {
                    if (chip.id === 'low') {
                      setView('all');
                      router.setParams({ filter: 'low_stock' } as any);
                    } else {
                      setView(chip.id);
                      if (showLowStock) router.setParams({ filter: '' } as any);
                    }
                  }}
                  style={[styles.chip, on && { backgroundColor: brandingColors.primary + '14', borderColor: brandingColors.primary }]}
                >
                  <Text style={[styles.chipText, on && { color: brandingColors.primary }]}>{chip.label}</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>

        <FlatList
          data={products}
          renderItem={renderProduct}
          keyExtractor={(item, index) => item?.id?.toString() ?? `item-${index}`}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={isRefetching}
              onRefresh={refetch}
              colors={[brandingColors.primary]}
            />
          }
          onEndReached={() => {
            if (hasNextPage && !isFetchingNextPage) {
              fetchNextPage();
            }
          }}
          onEndReachedThreshold={1.5}
          initialNumToRender={12}
          maxToRenderPerBatch={8}
          windowSize={7}
          removeClippedSubviews
          ListFooterComponent={
            isFetchingNextPage ? (
              <View style={styles.loadingMore}>
                <ActivityIndicator size="small" color={brandingColors.primary} />
                <Text style={styles.loadingMoreText}>Carregando mais...</Text>
              </View>
            ) : null
          }
          ListEmptyComponent={
            hasActiveFilter ? (
              <View style={styles.emptyStateCard}>
                <View style={[styles.emptyStateIconWrap, { backgroundColor: brandingColors.primary + '12' }]}>
                  <Ionicons name={emptyState?.icon ?? 'search-outline'} size={28} color={brandingColors.primary} />
                </View>
                <Text style={styles.emptyStateTitle}>{emptyState?.title ?? 'Nenhum resultado'}</Text>
                <Text style={styles.emptyStateDescription}>{emptyState?.description ?? ''}</Text>
              </View>
            ) : (
              <View style={styles.onboardingCard}>
                <LinearGradient
                  colors={[brandingColors.gradient[0] + '18', brandingColors.gradient[1] + '08']}
                  style={StyleSheet.absoluteFillObject}
                />
                <View style={[styles.onboardingIconWrap, { backgroundColor: brandingColors.primary + '18' }]}>
                  <Ionicons name="storefront-outline" size={36} color={brandingColors.primary} />
                </View>
                <Text style={styles.onboardingTitle}>Bem-vindo à sua loja!</Text>
                <Text style={styles.onboardingSubtitle}>
                  Comece cadastrando seus produtos. Você pode escaneá-los ou inserir manualmente.
                </Text>

                {canAdd && <View style={styles.onboardingActions}>
                  <TouchableOpacity
                    activeOpacity={0.82}
                    style={[styles.onboardingBtn, { backgroundColor: brandingColors.primary }]}
                    onPress={() => router.push('/products/wizard?method=scanner')}
                  >
                    <Ionicons name="scan-outline" size={18} color={Colors.light.white} />
                    <Text style={styles.onboardingBtnLabel}>Escanear código de barras</Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.82}
                    style={[styles.onboardingBtnSecondary, { borderColor: brandingColors.primary + '40' }]}
                    onPress={() => router.push('/products/wizard')}
                  >
                    <Ionicons name="create-outline" size={18} color={brandingColors.primary} />
                    <Text style={[styles.onboardingBtnSecondaryLabel, { color: brandingColors.primary }]}>
                      Cadastrar manualmente
                    </Text>
                  </TouchableOpacity>
                </View>}

                {canAdd && <View style={styles.onboardingTips}>
                  {[
                    { icon: 'flash-outline', text: 'Escaneie para preencher nome e código automaticamente' },
                    { icon: 'pricetag-outline', text: 'Defina preço de custo e venda logo no cadastro' },
                    { icon: 'cube-outline', text: 'Informe o estoque inicial para o sistema rastreá-lo' },
                  ].map((tip, i) => (
                    <View key={i} style={styles.onboardingTipRow}>
                      <Ionicons name={tip.icon as any} size={14} color={brandingColors.primary} />
                      <Text style={styles.onboardingTipText}>{tip.text}</Text>
                    </View>
                  ))}
                </View>}
              </View>
            )
          }
        />
        </Animated.View>

        {/* Botão flutuante para adicionar produto - Wizard unificado */}
        <FAB directRoute="/products/wizard" />
      </View>
    );
  }

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  headerAnimation: {
    zIndex: 2,
  },
  contentAnimation: {
    flex: 1,
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  topSection: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  searchbarWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.md - 2,
    minHeight: 48,
    gap: theme.spacing.xs + 2,
    ...theme.shadows.sm,
  },
  searchIcon: {
    flexShrink: 0,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  scanBtn: {
    flexShrink: 0,
    ...theme.shadows.sm,
  },
  searchbar: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
    alignSelf: 'stretch', // com minHeight no pai, height: '100%' encolhia o campo para 16 px
  },
  emptyCard: {
    height: 0, // altura-fixa-ok: espacador de altura zero
  },
  listContent: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.xs,
    paddingBottom: theme.spacing.xxl + 40,
  },
  loadingText: {
    marginTop: theme.spacing.md,
    color: Colors.light.textSecondary,
    fontSize: theme.fontSize.sm,
  },
  chipsRow: {
    gap: theme.spacing.sm,
    paddingRight: theme.spacing.md,
  },
  chip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.borderRadius.full,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  chipText: {
    fontSize: theme.fontSize.xs,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  actionsContainer: {
    gap: theme.spacing.sm,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
    alignItems: 'center',
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.xs,
    minHeight: 44,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingVertical: theme.spacing.sm + 2,
    paddingHorizontal: theme.spacing.sm,
    ...theme.shadows.sm,
  },
  actionIconWrap: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.full,
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  buttonText: {
    fontSize: theme.fontSize.xs,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    flexShrink: 1,
    letterSpacing: -0.1,
  },
  filterSummaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.xs,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: theme.borderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
  },
  filterPillText: {
    fontSize: theme.fontSize.xxs + 1,
    fontWeight: '700',
    color: Colors.light.textSecondary,
  },
  emptyActions: {
    width: '100%',
    marginTop: theme.spacing.sm,
  },
  emptyStateCard: {
    marginTop: theme.spacing.xl,
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xxl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.xl,
    alignItems: 'center',
    ...theme.shadows.sm,
  },
  emptyStateIconWrap: {
    width: 64,
    height: 64,
    borderRadius: theme.borderRadius.full,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  emptyStateTitle: {
    fontSize: theme.fontSize.lg,
    fontWeight: '800',
    color: Colors.light.text,
    textAlign: 'center',
    marginBottom: theme.spacing.xs,
    letterSpacing: -0.3,
  },
  emptyStateDescription: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 300,
  },
  emptyFilterSummary: {
    marginTop: theme.spacing.md,
    width: '100%',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  emptyFilterSummaryLabel: {
    fontSize: theme.fontSize.xxs + 1,
    fontWeight: '700',
    color: Colors.light.textTertiary,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  emptyFilterSummaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: theme.spacing.xs,
  },
  onboardingCard: {
    marginTop: theme.spacing.lg,
    marginHorizontal: theme.spacing.sm,
    borderRadius: theme.borderRadius.xxl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    overflow: 'hidden',
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.xl,
    alignItems: 'center',
    backgroundColor: Colors.light.card,
    ...theme.shadows.sm,
  },
  onboardingIconWrap: {
    width: 72,
    height: 72,
    borderRadius: theme.borderRadius.full,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  onboardingTitle: {
    fontSize: theme.fontSize.xl,
    fontWeight: '800',
    color: Colors.light.text,
    textAlign: 'center',
    letterSpacing: -0.4,
    marginBottom: theme.spacing.xs,
  },
  onboardingSubtitle: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
    maxWidth: 280,
    marginBottom: theme.spacing.lg,
  },
  onboardingActions: {
    width: '100%',
    gap: theme.spacing.sm,
    marginBottom: theme.spacing.lg,
  },
  onboardingBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    borderRadius: theme.borderRadius.xl,
    gap: theme.spacing.sm,
  },
  onboardingBtnLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: '700',
    color: Colors.light.white,
  },
  onboardingBtnSecondary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1.5,
    gap: theme.spacing.sm,
  },
  onboardingBtnSecondaryLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: '700',
  },
  onboardingTips: {
    width: '100%',
    gap: theme.spacing.xs,
    paddingTop: theme.spacing.md,
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },
  onboardingTipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  onboardingTipText: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    flex: 1,
    lineHeight: 18,
  },
  loadingMore: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 20,
    gap: 10,
  },
  loadingMoreText: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
  },
  incompleteBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.sm,
    marginBottom: theme.spacing.xs,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: 10,
    backgroundColor: Colors.light.warningLight,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: '#FCD34D',
  },
  incompleteBannerIcon: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    backgroundColor: '#FDE68A',
    justifyContent: 'center',
    alignItems: 'center',
    flexShrink: 0,
  },
  incompleteBannerText: {
    flex: 1,
    fontSize: theme.fontSize.xs,
    fontWeight: '700',
    color: Colors.light.warningDarker,
  },
});
