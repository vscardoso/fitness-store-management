import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
  Switch,
  Image,
  Modal,
  StatusBar,
  Pressable,
} from 'react-native';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import AppButton from '@/components/ui/AppButton';
import InfoRow from '@/components/ui/InfoRow';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { getProductById, deleteProduct, updateProduct, getFIFOCosts } from '@/services/productService';
import { getProductStock } from '@/services/inventoryService';
import { getProductVariants, getVariantGrid, formatVariantLabel, deleteVariant } from '@/services/productVariantService';
import { parseApiError } from '@/utils/apiError';
import AddProductToEntryModal from '@/components/entries/AddProductToEntryModal';
import { FEATURES } from '@/constants/features';
import { variantCodeText } from '@/utils/shortCode';
import { useAuth } from '@/hooks/useAuth';
import { canOpen } from '@/utils/routeAccess';
import { isAdminRole, isManagerRole } from '@/utils/roles';
import VariantKeepModal from '@/components/products/VariantKeepModal';
import { VariantStockMatrix } from '@/components/products/VariantStockMatrix';
import { formatCurrency, formatDate, formatPercent } from '@/utils/format';
import { getImageUrl } from '@/constants/Config';
import { Colors, theme } from '@/constants/Colors';
import { documentLabel } from '@/utils/masks';
import { getEntryTypeLabel, getEntryTypeColor, getEntryTypeIcon } from '@/constants/entryTypes';
import { useBrandingColors } from '@/store/brandingStore';
import { useProductSuppliers } from '@/hooks/useSuppliers';
import EntryPieces, { pieceLabel, type EntryPiece } from '@/components/products/EntryPieces';
import SupplierPickerSheet from '@/components/suppliers/SupplierPickerSheet';
import { updateEntryItem } from '@/services/stockEntryService';
import { VALUE_COLORS } from '@/constants/Colors';
import { PriceRange } from '@/components/ui/PriceDisplay';
import VariantPricesSheet, { distinctPrices } from '@/components/products/VariantPricesSheet';
import { useIsDesktop, DESKTOP_CONTENT_MAX } from '@/hooks/useLayout';
import LoadedImage from '@/components/ui/LoadedImage';
import EmptyState from '@/components/ui/EmptyState';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { goBackOr } from '@/utils/navBack';
import { encodeLaunched } from '@/utils/labelFocus';
import { plural } from '@/utils/plural';

export default function ProductDetailsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const goBack = () => goBackOr(router, '/(tabs)/products');
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const queryClient = useQueryClient();

  // Validar ID do produto
  const productId = id ? parseInt(id as string) : NaN;
  // notebook: a tela se esticava na largura toda (cartões vazios e foto cortada numa faixa)
  const isDesktop = useIsDesktop();
  const isValidId = !isNaN(productId) && productId > 0;

  // Se ID inválido, redirecionar imediatamente
  useEffect(() => {
    if (id && !isValidId) {
      router.replace('/(tabs)/products');
    }
  }, [id, isValidId]);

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
    type: 'info',
    title: '',
    message: '',
    onConfirm: () => {},
  });

  /**
   * Query: Buscar produto por ID (funciona para produtos ativos e do catálogo)
   */
  const { data: product, isLoading, isError, refetch: refetchProduct } = useQuery({
    queryKey: ['product', productId],
    queryFn: () => getProductById(productId),
    enabled: isValidId,
    retry: false,
  });

  /**
   * Query: Buscar estoque
   */
  const { user } = useAuth();
  const canSeeInventory = canOpen(user?.role, '/products/label');   // vendedor para cima, como no servidor; o caixa usa o estoque que vem no produto
  const { data: inventory, refetch: refetchInventory } = useQuery({
    queryKey: ['inventory', productId],
    queryFn: () => getProductStock(productId),
    enabled: isValidId && canSeeInventory,
  });

  /**
   * Query: Buscar variantes do produto
   */
  const { data: variants, isLoading: isLoadingVariants, refetch: refetchVariants } = useQuery({
    queryKey: ['product-variants', productId],
    queryFn: () => getProductVariants(productId),
    enabled: isValidId,
  });

  /**
   * Query: Grade tamanho x cor (matriz de estoque)
   */
  const { data: variantGrid, refetch: refetchVariantGrid } = useQuery({
    queryKey: ['product-variant-grid', productId],
    queryFn: () => getVariantGrid(productId),
    enabled: isValidId,
  });

  /**
   * Query: Mídia do produto (galeria)
   */
  const { data: productMedia = [], refetch: refetchMedia } = useQuery({
    queryKey: ['product-media', productId],
    queryFn: () => import('@/services/productMediaService').then(m => m.getProductMedia(productId)),
    enabled: isValidId,
  });

  // Foto a exibir: product.image_url é a fonte de verdade (igual à lista de produtos)
  const displayImageUrl =
    product?.image_url
    ?? productMedia.find(m => m.is_cover)?.url
    ?? productMedia[0]?.url
    ?? null;

  // proporção real da foto: a moldura fica do tamanho dela (sem faixas vazias dos lados nem foto cortada)
  const [photoRatio, setPhotoRatio] = useState<number | null>(null);
  useEffect(() => {
    const uri = getImageUrl(displayImageUrl ?? undefined);
    if (!uri) return;
    let vivo = true;
    Image.getSize(uri, (w, h) => { if (vivo && w > 0 && h > 0) setPhotoRatio(w / h); }, () => {});
    return () => { vivo = false; };
  }, [displayImageUrl]);

  /**
   * Query: Fornecedores do produto
   */
  // fornecedor e custo: só gerente para cima (o servidor recusa os outros)
  const { data: productSuppliers = [] } = useProductSuppliers(productId, isManagerRole(user?.role));

  /**
   * Estado de refresh
   */
  const [refreshing, setRefreshing] = useState(false);
  const [showPhotoModal, setShowPhotoModal] = useState(false);

  useFocusEffect(
    useCallback(() => {
      refetchProduct();
      if (canSeeInventory) refetchInventory();
      refetchVariants();
      refetchVariantGrid();
      refetchMedia();
    }, [canSeeInventory, refetchInventory, refetchProduct, refetchVariants, refetchVariantGrid, refetchMedia])
  );

  /**
   * Função de refresh
   */
  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refetchProduct(), refetchInventory(), refetchVariants(), refetchVariantGrid(), refetchMedia()]);
    setRefreshing(false);
  };

  const deleteMutation = useMutation({
    mutationFn: () => deleteProduct(productId),
    onSuccess: () => {
      // Navegar de volta IMEDIATAMENTE
      goBack();

      // Invalidar queries DEPOIS da navegação (com delay para garantir que a tela carregou)
      setTimeout(async () => {
        await Promise.all([
          queryClient.removeQueries({ queryKey: ['product', productId] }),
          queryClient.invalidateQueries({ queryKey: ['products'] }),
          queryClient.invalidateQueries({ queryKey: ['grouped-products'] }),
          queryClient.invalidateQueries({ queryKey: ['grouped-products-modal'] }),
          queryClient.invalidateQueries({ queryKey: ['active-products'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] }),
          queryClient.invalidateQueries({ queryKey: ['low-stock'] }),
        ]);
      }, 100);
    },
    onError: (error: any) => {
      const detail = error.detail;   // o objeto {code, entries...} que o servidor mandou; a frase vem em error.message
      // produto com entrada: a exclusão é feita pela entrada (fica registrada), não pela lixeira
      if (detail && typeof detail === 'object' && detail.code === 'product_has_entries' && Array.isArray(detail.entries) && detail.entries.length) {
        const entries = detail.entries as { id: number; code: string }[];
        setDialog({
          visible: true,
          type: 'warning',
          title: 'Este produto tem entrada de estoque',
          message: `Ele entrou na entrada ${entries.map(e => e.code).join(', ')}. Para tirá-lo, abra a entrada e use "Excluir" no produto (só vale se não vendeu), ou dê baixa na Conferência de Estoque com o motivo. Assim o custo e as peças continuam rastreados.`,
          confirmText: 'Abrir a entrada',
          cancelText: 'Agora não',
          onConfirm: () => {
            setDialog(d => ({ ...d, visible: false }));
            router.push(`/entries/${entries[0].id}` as any);
          },
        });
        return;
      }
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Não foi possível excluir',
        message: (typeof detail === 'string' ? detail : detail?.message) || error.message || 'Erro ao deletar produto',
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog({ ...dialog, visible: false }),
      });
    },
  });

  const toggleCatalogMutation = useMutation({
    mutationFn: (newValue: boolean) =>
      updateProduct(productId, { is_catalog: newValue }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['product', productId] });
      queryClient.invalidateQueries({ queryKey: ['grouped-products'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
    },
  });

  /**
   * Confirmar deleção
   */
  const handleDelete = () => {
    // quem decide é o servidor: produto com entrada é levado para a tela da entrada (ver onError acima)
    setDialog({
      visible: true,
      type: 'danger',
      title: 'Confirmar exclusão',
      message: `Tem certeza que deseja excluir "${product?.name}"?`,
      confirmText: 'Excluir',
      cancelText: 'Cancelar',
      onConfirm: () => {
        setDialog({ ...dialog, visible: false });
        deleteMutation.mutate();
      },
    });
  };

  // Verificar ID inválido
  // Usar só algumas variações: desativa as desmarcadas (só variação sem estoque)
  const [keepModalVisible, setKeepModalVisible] = useState(false);
  const [newVariantOpen, setNewVariantOpen] = useState(false);   // antes do retorno antecipado (regra dos hooks)
  const isAdmin = isAdminRole(user?.role);

  // Custo do produto (só gerente e admin; caixa e vendedor nunca recebem custo do servidor)
  const canSeeCost = isManagerRole(user?.role);
  // Trocar o fornecedor de UMA peça de uma entrada (cada peça pode ser de um fornecedor)
  const [supplierPiece, setSupplierPiece] = useState<EntryPiece | null>(null);
  const [supplierError, setSupplierError] = useState('');
  const changeSupplier = useMutation({
    mutationFn: (v: { itemId: number; supplierId: number }) => updateEntryItem(v.itemId, { supplier_id: v.supplierId }),
    onSuccess: async () => {
      setSupplierPiece(null);
      setSupplierError('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['product', productId] }),
        queryClient.invalidateQueries({ queryKey: ['product-suppliers', productId] }),
        queryClient.invalidateQueries({ queryKey: ['stock-entries'] }),
        queryClient.invalidateQueries({ queryKey: ['suppliers'] }),
      ]);
    },
    onError: (e: any) => { setSupplierPiece(null); setSupplierError(parseApiError(e) || 'Não foi possível trocar o fornecedor.'); },
  });
  const { data: costInfo } = useQuery({
    queryKey: ['product-fifo-cost', productId],
    queryFn: async () => (await getFIFOCosts([productId]))[String(productId)],
    enabled: isValidId && canSeeCost,
  });
  const [pricesSheetOpen, setPricesSheetOpen] = useState(false);
  // Excluir UMA variação pela lixeira do cartão; com peças, o estoque dela é zerado (o servidor só deixa o admin)
  const removeOneVariant = useMutation({
    mutationFn: ({ id, zero }: { id: number; zero: boolean }) => deleteVariant(id, zero),
    onSuccess: async () => {
      await Promise.all([
        refetchVariants(),
        queryClient.invalidateQueries({ queryKey: ['product', productId] }),
        queryClient.invalidateQueries({ queryKey: ['product-variant-grid', productId] }),
        queryClient.invalidateQueries({ queryKey: ['grouped-products'] }),
        queryClient.invalidateQueries({ queryKey: ['products'] }),
      ]);
    },
    onError: (error: any) => {
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Não foi possível excluir a variação',
        message: parseApiError(error),
        confirmText: 'OK',
        cancelText: '',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
    },
  });
  const askRemoveVariant = (variantId: number, label: string, stock: number) => {
    if (stock > 0) {
      // variação com peças não se exclui pela lixeira: a saída tem que ficar registrada (Conferência com motivo ou exclusão pela entrada)
      setDialog({
        visible: true,
        type: 'warning',
        title: 'Esta variação tem peças em estoque',
        message: `${label}: ${stock} peça${stock !== 1 ? 's' : ''} em estoque. Para tirá-la, dê baixa na Conferência de Estoque com o motivo (perda, avaria, furto ou ajuste) ou exclua pela entrada onde ela chegou. Assim as peças e o custo continuam rastreados.`,
        confirmText: 'Abrir a Conferência',
        cancelText: 'Agora não',
        onConfirm: () => {
          setDialog((d) => ({ ...d, visible: false }));
          router.push({ pathname: '/reports/stock-check', params: { q: productCode || product?.name || '' } } as any);
        },
      });
      return;
    }
    setDialog({
      visible: true,
      type: 'danger',
      title: 'Excluir esta variação?',
      message: `${label} sai do produto. As outras variações não mudam.`,
      confirmText: 'Excluir variação',
      cancelText: 'Cancelar',
      onConfirm: () => {
        setDialog((d) => ({ ...d, visible: false }));
        removeOneVariant.mutate({ id: variantId, zero: false });
      },
    });
  };

  const removeVariantsMutation = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const id of ids) await deleteVariant(id);
    },
    onSuccess: async () => {
      setKeepModalVisible(false);
      await Promise.all([
        refetchVariants(),
        queryClient.invalidateQueries({ queryKey: ['product', productId] }),
        queryClient.invalidateQueries({ queryKey: ['product-variant-grid', productId] }),
        queryClient.invalidateQueries({ queryKey: ['grouped-products'] }),
        queryClient.invalidateQueries({ queryKey: ['products'] }),
      ]);
    },
    onError: (error: any) => {
      setKeepModalVisible(false);
      setDialog({
        visible: true,
        type: 'danger',
        title: 'Não foi possível remover',
        message: parseApiError(error),
        confirmText: 'OK',
        onConfirm: () => setDialog((d) => ({ ...d, visible: false })),
      });
    },
  });

  if (!isValidId) {
    return (
      <View style={styles.centerContainer}>
        <Ionicons name="alert-circle" size={64} color={Colors.light.error} />
        <Text style={styles.errorTitle}>ID inválido</Text>
        <Text style={styles.errorMessage}>O ID do produto fornecido não é válido.</Text>
        <Text
          style={styles.errorLink}
          onPress={goBack}
        >
          Voltar para produtos
        </Text>
      </View>
    );
  }

  // produto que não existe (ou de outra loja) e servidor fora: antes ficava "Carregando produto..." para sempre
  if (isError && !product) {
    return (
      <View style={styles.centerContainer}>
        <EmptyState type="error" icon="alert-circle-outline" title="Não consegui abrir este produto"
          description="Ele pode ter sido excluído, ou a conexão falhou."
          actionLabel="Tentar de novo" actionIcon="refresh" onAction={() => { refetchProduct(); }} />
        <Text style={styles.errorLink} onPress={goBack}>Voltar para produtos</Text>
      </View>
    );
  }

  if (isLoading || !product) {
    return (
      <View style={styles.container}>
        <ScreenLoader message="Carregando produto..." />
      </View>
    );
  }

  // Variant-aware derived values
  const hasSales = product.has_sales ?? false;
  const activeVariants = (variants ?? []).filter((v) => v.is_active);
  const displayVariants = activeVariants.length > 0 ? activeVariants : (variants ?? []);
  const totalVariantsCount = (variants ?? []).length;
  const hasVariants = displayVariants.length > 0;
  const hasSingleVariant = totalVariantsCount === 1;
  const hasMultipleVariants = totalVariantsCount > 1;
  const variantStockSum = displayVariants.reduce((sum, v) => sum + (v.current_stock ?? 0), 0);
  // Para produtos com variações ativas, a UI deve refletir o mesmo critério da lista (soma das ativas).
  // Para produto sem variações, mantém inventory.quantity como fonte principal.
  const currentStock = hasVariants ? variantStockSum : (inventory?.quantity ?? product.current_stock ?? 0);
  const variantPrices = hasVariants ? displayVariants.map(v => v.price) : [];
  const minVariantPrice = variantPrices.length > 0 ? Math.min(...variantPrices) : product.price;
  const maxVariantPrice = variantPrices.length > 0 ? Math.max(...variantPrices) : product.price;
  const hasPriceRange = minVariantPrice !== maxVariantPrice;
  const minStock = product.min_stock_threshold || inventory?.min_stock || 5;
  const isLowStock = currentStock > 0 && currentStock <= minStock;
  const isOutOfStock = currentStock === 0;

  // Dar entrada: vai pela rota de catálogo, que cria uma linha por variação (sem escolher uma a uma)
  // Nova cor ou tamanho do MESMO produto, lançada na entrada mais recente dele (com quantidade e custo)
  const lastEntry = (() => {
    const items: any[] = (product as any)?.entry_items ?? [];
    return items.reduce((best: any, e: any) => (!best || (e.entry_id ?? 0) > (best.entry_id ?? 0) ? e : best), null);
  })();
  const openNewVariant = () => (FEATURES.receberCompra || !lastEntry ? goToEntry() : setNewVariantOpen(true));
  // Ajustar quantidade: só o admin, e pela conferência (conta a peça, baixa FIFO com motivo registrado)
  const productCode = (() => {
    const code = (variants ?? []).map((v: any) => variantCodeText(v)).find(Boolean) as string | undefined;
    return code ? code.split('-')[0] : '';
  })();
  const adjustButton = isAdmin ? (
    <TouchableOpacity style={[styles.newVariantBtn, { borderColor: Colors.light.border }]} activeOpacity={0.8}
      onPress={() => router.push({ pathname: '/reports/stock-check', params: { q: productCode || product?.name || '' } } as any)}
      accessibilityRole="button" accessibilityLabel="Ajustar quantidade">
      <Ionicons name="clipboard-outline" size={20} color={Colors.light.text} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.newVariantTitle, { color: Colors.light.text }]}>Ajustar quantidade</Text>
        <Text style={styles.newVariantSub}>Pela conferência: conte as peças e dê baixa com o motivo</Text>
      </View>
    </TouchableOpacity>
  ) : null;

  const newVariantButton = !canSeeCost ? null : (
    <TouchableOpacity style={[styles.newVariantBtn, { borderColor: brandingColors.primary }]} onPress={openNewVariant} activeOpacity={0.8}
      accessibilityRole="button" accessibilityLabel="Nova cor ou tamanho">
      <Ionicons name="add-circle-outline" size={20} color={brandingColors.primary} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.newVariantTitle, { color: brandingColors.primary }]}>Nova cor ou tamanho</Text>
        <Text style={styles.newVariantSub}>
          {FEATURES.receberCompra ? 'Mesmo produto: lance a cor ou o tamanho novo na Receber compra, com quantidade e custo' : lastEntry ? `Mesmo produto, entra na entrada ${lastEntry.entry_code ?? ''} com quantidade e custo` : 'Mesmo produto: abre uma entrada nova com quantidade e custo'}
        </Text>
      </View>
    </TouchableOpacity>
  );

  const goToEntry = () =>
    FEATURES.receberCompra ? router.push({ pathname: '/receber', params: { product: String(productId) } } as any) : router.push({
      pathname: '/entries/add',
      params: {
        fromCatalog: 'true',
        preselectedProductData: JSON.stringify({
          id: productId,
          name: product.name,
          sku: product.sku,
          price: product.price,
          cost_price: product.cost_price,
          image_url: product.image_url,
        }),
      },
    } as any);

  const stockColor = isOutOfStock
    ? Colors.light.error
    : isLowStock
    ? Colors.light.warning
    : Colors.light.success;

  return (
    <View style={styles.container}>
      <PageHeader
        title={product.name}
        subtitle={
          (() => {
            const varCount = displayVariants.length;
            if (varCount > 1) {
              return [product.brand, `${varCount} variações`].filter(Boolean).join(' • ') || undefined;
            }
            const parts = [product.brand, product.color, product.size].filter(Boolean);
            return parts.length > 0 ? parts.join(' • ') : undefined;
          })()
        }
        showBackButton
        onBack={goBack}
        rightActions={[
        ]}
      />

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, isDesktop && styles.scrollContentDesktop]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[brandingColors.primary]}
          />
        }
      >
        {/* ── ESTOQUE + PREÇO (quick cards) ── */}
        <View style={styles.quickGrid}>
          <View style={styles.quickCard}>
            <View style={[styles.quickIconWrap, { backgroundColor: stockColor + '20' }]}>
              <Ionicons
                name={isOutOfStock ? 'alert-circle-outline' : 'cube-outline'}
                size={22}
                color={stockColor}
              />
            </View>
            <View style={styles.quickInfo}>
              <Text style={styles.quickLabel}>
                {isOutOfStock ? 'Sem Estoque' : isLowStock ? 'Estoque Baixo' : 'Em Estoque'}
              </Text>
              <Text style={[styles.quickValue, { color: stockColor }]}>
                {currentStock} un
              </Text>
              {hasMultipleVariants && (
                <Text style={styles.quickSub}>soma de {totalVariantsCount} variações</Text>
              )}
              {minStock > 0 && (
                <Text style={styles.quickSub}>mín: {minStock}</Text>
              )}
            </View>
          </View>

          <View style={styles.quickCard}>
            <View style={[styles.quickIconWrap, { backgroundColor: brandingColors.primary + '20' }]}>
              <Ionicons name="pricetag-outline" size={22} color={brandingColors.primary} />
            </View>
            <View style={styles.quickInfo}>
              <Text style={styles.quickLabel}>Preço</Text>
              <PriceRange
                min={hasVariants ? minVariantPrice : product.price}
                max={hasVariants ? maxVariantPrice : product.price}
                size={15}
                minSize={11}
                color={VALUE_COLORS.neutral}
                pricesCount={distinctPrices(displayVariants).length}
                linkColor={brandingColors.primary}
                onShowPrices={hasPriceRange ? () => setPricesSheetOpen(true) : undefined}
                testID="product-price"
              />
            </View>
          </View>
        </View>

        {/* ── Custo e lucro por peça (só gerente e admin) ── */}
        {canSeeCost && (() => {
          const stockCost = Number(costInfo?.average_unit_cost) || 0;
          const lastCost = Number(costInfo?.last_unit_cost) || 0;
          const cost = stockCost > 0 ? stockCost : lastCost;
          if (cost <= 0) return null;
          const refPrice = hasVariants ? minVariantPrice : product.price;
          const profit = refPrice > 0 ? refPrice - cost : null;
          return (
            <View style={[styles.quickCard, { marginBottom: 16 }]}>
              <View style={[styles.quickIconWrap, { backgroundColor: Colors.light.success + '20' }]}>
                <Ionicons name="wallet-outline" size={22} color={Colors.light.success} />
              </View>
              <View style={styles.quickInfo}>
                <Text style={styles.quickLabel}>Custo por peça</Text>
                <Text style={styles.quickValue}>{formatCurrency(cost)}</Text>
                <Text style={styles.quickSub}>
                  {stockCost > 0
                    ? `Média das ${plural(costInfo?.total_quantity ?? 0, 'peça', 'peças')} em estoque (mercadoria + despesas)`
                    : 'Da compra mais recente (não há peça em estoque)'}
                </Text>
                {profit !== null && (
                  <Text style={[styles.quickSub, { color: profit >= 0 ? Colors.light.success : Colors.light.error, fontWeight: '700' }]}>
                    Lucro por peça: {formatCurrency(profit)} · margem de {formatPercent((profit / refPrice) * 100)} sobre o preço{hasPriceRange ? ' mais baixo' : ''}
                  </Text>
                )}
              </View>
            </View>
          );
        })()}

        {/* ── PRODUTO SEM ESTOQUE: como reaproveitar ── */}
        {isOutOfStock && (
          <View style={styles.emptyStockBanner}>
            <Ionicons name="information-circle-outline" size={22} color={Colors.light.info} />
            <View style={{ flex: 1 }}>
              <Text style={styles.emptyStockTitle}>Cadastro pronto, falta dar entrada</Text>
              <Text style={styles.emptyStockText}>
                {hasMultipleVariants
                  ? `As ${totalVariantsCount} variações já estão cadastradas. Dê entrada informando só as quantidades que comprou; as demais ficam zeradas.`
                  : 'O produto já está cadastrado. Dê entrada para ele aparecer com estoque e poder ser vendido.'}
              </Text>
              <TouchableOpacity style={[styles.emptyStockBtn, { backgroundColor: brandingColors.primary }]} onPress={goToEntry} activeOpacity={0.85}>
                <Ionicons name="add-circle-outline" size={18} color={Colors.light.white} />
                <Text style={styles.emptyStockBtnText}>Dar entrada neste produto</Text>
              </TouchableOpacity>
              {hasMultipleVariants && (
                <TouchableOpacity style={styles.emptyStockLink} onPress={() => setKeepModalVisible(true)} activeOpacity={0.7}>
                  <Text style={[styles.emptyStockLinkText, { color: brandingColors.primary }]}>
                    Vou usar só algumas variações
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}

        {/* ── FOTO DO PRODUTO ── */}
        <View style={styles.card}>
          <View style={styles.cardInner}>
            <View style={styles.cardHeader}>
              <View style={styles.cardHeaderIcon}>
                <Ionicons name="image-outline" size={20} color={brandingColors.primary} />
              </View>
              <Text style={styles.cardTitle}>Foto</Text>
            </View>

            {displayImageUrl ? (
              <TouchableOpacity onPress={() => setShowPhotoModal(true)} activeOpacity={0.85}>
                <LoadedImage
                  source={{ uri: getImageUrl(displayImageUrl) }}
                  style={[
                    styles.productPhotoPreview,
                    photoRatio
                      ? isDesktop
                        ? { height: 420, width: 420 * photoRatio, maxWidth: '100%', alignSelf: 'center' }
                        : { width: '100%', aspectRatio: photoRatio }
                      : { height: isDesktop ? 420 : 280 },
                  ]}
                  resizeMode="contain"
                />
              </TouchableOpacity>
            ) : (
              <View style={styles.productPhotoPlaceholder}>
                <Ionicons name="image-outline" size={24} color={Colors.light.textTertiary} />
                <Text style={styles.productPhotoPlaceholderText}>Sem foto</Text>
              </View>
            )}

            {canSeeCost && <TouchableOpacity
              style={[styles.actionCard, { marginTop: theme.spacing.sm }]}
              onPress={() => router.push(`/products/photos/${productId}` as any)}
              activeOpacity={0.75}
            >
              <View style={[styles.actionCardIcon, { backgroundColor: brandingColors.primary + '16' }]}>
                <Ionicons name="images-outline" size={18} color={brandingColors.primary} />
              </View>
              <View style={styles.actionCardContent}>
                <Text style={styles.actionCardTitle}>Gerenciar fotos</Text>
                <Text style={styles.actionCardSub}>
                  {hasVariants ? 'Uma foto por cor de variação' : 'Adicionar ou trocar a foto'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />
            </TouchableOpacity>}
          </View>
        </View>

        {/* ── GRADE TAMANHO x COR — matriz de estoque ── */}
        {hasMultipleVariants && variantGrid && variantGrid.grid.length > 1 && (
          <View style={styles.card}>
            <View style={styles.cardInner}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderIcon}>
                  <Ionicons name="grid-outline" size={20} color={brandingColors.primary} />
                </View>
                <Text style={styles.cardTitle}>Grade de estoque</Text>
              </View>
              <VariantStockMatrix grid={variantGrid} />
            </View>
          </View>
        )}

        {/* ── VARIAÇÕES — grid 2 colunas ── */}
        {hasVariants && (
          <View style={styles.card}>
            <View style={styles.cardInner}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderIcon}>
                  <Ionicons name="layers-outline" size={20} color={Colors.light.warning} />
                </View>
                <Text style={styles.cardTitle}>Variações</Text>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{displayVariants.length}</Text>
                </View>
              </View>

              <View style={styles.variantGrid}>
                {[...displayVariants].sort((a, b) => a.id - b.id).map((variant) => {
                  const vStock = variant.current_stock ?? 0;
                  // Se nenhuma variante tem estoque próprio mas o produto tem estoque,
                  // o estoque foi registrado no nível do produto (entry_items sem variant_id).
                  // Nesse caso: 1 variante → mostra o total; N variantes → mostra '—'.
                  const variantCount = displayVariants.length;
                  const effectiveStock = variantStockSum > 0
                    ? vStock
                    : variantCount === 1
                      ? currentStock
                      : null; // múltiplas variantes sem rastreamento por variante
                  const displayStock = effectiveStock ?? 0;
                  const isEmpty = effectiveStock === null ? currentStock === 0 : displayStock === 0;
                  const isLowV = !isEmpty && displayStock > 0 && displayStock <= 3;
                  const vPrice = Number(variant.price) || 0;
                  const vCost = Number((variant as any).cost_price) || 0;
                  const margin = vCost > 0 && vPrice > 0 ? Math.round(((vPrice - vCost) / vPrice) * 100) : null;
                  const stockColor = isEmpty
                    ? Colors.light.error
                    : isLowV
                    ? Colors.light.warning
                    : Colors.light.success;

                  return (
                    <View
                      key={variant.id}
                      style={[
                        styles.variantCard,
                        !variant.is_active && styles.variantCardInactive,
                      ]}
                    >
                      {/* Topo: indicador de status + label */}
                      <View style={styles.variantCardTop}>
                        <View style={[styles.variantStatusDot, { backgroundColor: stockColor }]} />
                        <Text style={styles.variantCardLabel} numberOfLines={2}>
                          {formatVariantLabel(variant)}
                        </Text>
                        {variant.is_active && canSeeCost && (
                          <TouchableOpacity
                            onPress={() => askRemoveVariant(variant.id, formatVariantLabel(variant), displayStock)}
                            hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }}
                            accessibilityRole="button"
                            accessibilityLabel={`Excluir variação ${formatVariantLabel(variant)}`}
                            disabled={removeOneVariant.isPending}
                          >
                            <Ionicons name="trash-outline" size={16} color={Colors.light.textTertiary} />
                          </TouchableOpacity>
                        )}
                      </View>

                      {/* SKU */}
                      <Text style={styles.variantCardSku} numberOfLines={1}>
                        {variantCodeText(variant) ? `${variantCodeText(variant)} · ` : ''}{variant.sku}
                      </Text>

                      {/* Preço */}
                      <Text style={styles.variantCardPrice}>{formatCurrency(vPrice)}</Text>

                      {/* Rodapé: margem + estoque */}
                      <View style={styles.variantCardFooter}>
                        {margin !== null && (
                          <View style={styles.variantMarginPill}>
                            <Ionicons name="trending-up" size={9} color={Colors.light.success} />
                            <Text style={styles.variantMarginText}>{margin}%</Text>
                          </View>
                        )}
                        <View style={[styles.variantStockPill, { backgroundColor: stockColor + '20', borderColor: stockColor + '50' }]}>
                          <Text style={[styles.variantStockText, { color: effectiveStock === null ? Colors.light.textSecondary : stockColor }]}>
                            {effectiveStock === null ? '—' : `${displayStock} un`}
                          </Text>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
              {newVariantButton}
              {adjustButton}
            </View>
          </View>
        )}
        {!hasVariants && !!newVariantButton && (
          <View style={styles.card}>
            <View style={styles.cardInner}>{newVariantButton}{adjustButton}</View>
          </View>
        )}

        {/* ── INFORMAÇÕES DO PRODUTO ── */}
        <View style={styles.card}>
          <View style={styles.cardInner}>
            <View style={styles.cardHeader}>
              <View style={styles.cardHeaderIcon}>
                <Ionicons name="clipboard-outline" size={20} color={Colors.light.textSecondary} />
              </View>
              <Text style={styles.cardTitle}>Produto</Text>
            </View>
            <View style={styles.infoList}>
              {!hasVariants && product.sku && (
                <InfoRow icon="barcode-outline" label="SKU" value={product.sku} layout="vertical" />
              )}
              {product.barcode && (
                <InfoRow icon="scan-outline" label="Cód. de Barras" value={product.barcode} layout="vertical" />
              )}
              {product.brand && (
                <InfoRow icon="ribbon-outline" label="Marca" value={product.brand} layout="vertical" />
              )}
              {!hasVariants && product.color && (
                <InfoRow icon="color-palette-outline" label="Cor" value={product.color} layout="vertical" />
              )}
              {!hasVariants && product.size && (
                <InfoRow icon="resize-outline" label="Tamanho" value={product.size} layout="vertical" />
              )}
              {(product as any).material && (
                <InfoRow icon="layers-outline" label="Material" value={(product as any).material} layout="vertical" />
              )}
              <InfoRow
                icon="grid-outline"
                label="Categoria"
                value={product.category?.name || 'Sem categoria'}
                layout="vertical"
              />
              <InfoRow
                icon="calendar-outline"
                label="Cadastrado"
                value={formatDate(product.created_at)}
                layout="vertical"
              />
            </View>

            {/* Toggle publicar no catálogo */}
            <TouchableOpacity
              style={styles.catalogToggleRow}
              activeOpacity={0.7}
              disabled={!canSeeCost || toggleCatalogMutation.isPending}
              onPress={() => toggleCatalogMutation.mutate(!product.is_catalog)}
            >
              <View style={styles.catalogToggleInfo}>
                <Ionicons
                  name={product.is_catalog ? 'storefront' : 'storefront-outline'}
                  size={16}
                  color={product.is_catalog ? brandingColors.primary : Colors.light.textTertiary}
                />
                <View>
                  <Text style={styles.catalogToggleLabel}>
                    {product.is_catalog ? 'Publicado no catálogo' : 'Não publicado'}
                  </Text>
                  <Text style={styles.catalogToggleSub}>
                    {product.is_catalog
                      ? 'Quando o site da loja estiver ligado ao app, este produto aparece nele'
                      : 'Interno: não aparece no site da loja'}
                  </Text>
                </View>
              </View>
              {/* publicar é editar o produto: gerente para cima */}
              {canSeeCost && <Switch
                value={!!product.is_catalog}
                onValueChange={(v) => toggleCatalogMutation.mutate(v)}
                trackColor={{ false: Colors.light.border, true: brandingColors.primary + '60' }}
                thumbColor={product.is_catalog ? brandingColors.primary : Colors.light.textTertiary}
                disabled={toggleCatalogMutation.isPending}
              />}
            </TouchableOpacity>

            {!!product.description && (
              <View style={styles.descriptionBox}>
                <Ionicons name="document-text-outline" size={14} color={Colors.light.textSecondary} />
                <Text style={styles.descriptionText}>{product.description}</Text>
              </View>
            )}
          </View>
        </View>

        {/* ── PREÇOS (somente produto simples) ── */}
        {!hasVariants && (
          <View style={styles.card}>
            <View style={styles.cardInner}>
              <View style={styles.cardHeader}>
                <View style={styles.cardHeaderIcon}>
                  <Ionicons name="cash-outline" size={20} color={brandingColors.primary} />
                </View>
                <Text style={styles.cardTitle}>Preços</Text>
              </View>
              <View style={styles.pricingRow}>
                {product.cost_price != null && product.cost_price > 0 && (
                  <View style={styles.pricingTile}>
                    <Ionicons name="trending-down" size={22} color={brandingColors.primary} style={{ marginBottom: 6 }} />
                    <Text style={styles.pricingLabel}>Custo</Text>
                    <Text style={[styles.pricingValue, { color: Colors.light.text }]}>
                      {formatCurrency(product.cost_price)}
                    </Text>
                  </View>
                )}
                <View style={styles.pricingTile}>
                  <Ionicons name="pricetag" size={22} color={brandingColors.primary} style={{ marginBottom: 6 }} />
                  <Text style={styles.pricingLabel}>Venda</Text>
                  <Text style={[styles.pricingValue, { color: Colors.light.text }]}>
                    {formatCurrency(product.price)}
                  </Text>
                </View>
                {product.cost_price != null && product.cost_price > 0 && (
                  <View style={styles.pricingTile}>
                    <Ionicons name="trending-up" size={22} color={brandingColors.primary} style={{ marginBottom: 6 }} />
                    <Text style={styles.pricingLabel}>Margem de lucro</Text>
                    <Text style={[styles.pricingValue, { color: Colors.light.text }]}>
                      {formatPercent(((product.price - product.cost_price) / product.price) * 100)}
                    </Text>
                  </View>
                )}
              </View>
              <Text style={styles.minStockNote}>Estoque mínimo: {minStock} unidades</Text>
            </View>
          </View>
        )}

        {/* ── ENTRADAS DE ESTOQUE ── */}
        {(() => {
          const entryItems: any[] = (product as any).entry_items ?? [];
          // Uma linha por ENTRADA (antes era uma por variação: a mesma entrada se repetia 13 vezes)
          const entryGroups: any[] = Object.values(entryItems.reduce((acc: Record<string, any>, it: any) => {
            const g = acc[it.entry_id] ?? (acc[it.entry_id] = { ...it, quantity_received: 0, quantity_remaining: 0, items: [] as any[] });
            g.quantity_received += it.quantity_received ?? 0;
            g.quantity_remaining += it.quantity_remaining ?? 0;
            g.items.push(it);
            return acc;
          }, {} as Record<string, any>));
          if (entryItems.length === 0) return null;

          const totalReceived = entryItems.reduce((s: number, e: any) => s + e.quantity_received, 0);
          const totalRemaining = entryItems.reduce((s: number, e: any) => s + e.quantity_remaining, 0);
          // Vendido é venda de verdade (o servidor separa): peça que saiu por baixa da conferência, variação excluída ou ajuste não é venda
          const totalSold = entryItems.reduce((s: number, e: any) => s + (e.quantity_sold ?? 0), 0);
          const totalRemoved = entryItems.reduce((s: number, e: any) => s + (e.quantity_removed ?? 0), 0);

          return (
            <View style={styles.card}>
              <View style={styles.cardInner}>
                {/* Header */}
                <View style={styles.cardHeader}>
                  <View style={styles.cardHeaderIcon}>
                    <Ionicons name="archive-outline" size={20} color={Colors.light.textSecondary} />
                  </View>
                  <Text style={styles.cardTitle}>Histórico de Entradas</Text>
                  <View style={styles.countBadge}>
                    <Text style={styles.countBadgeText}>{entryGroups.length}</Text>
                  </View>
                </View>

                {/* Resumo compacto */}
                <View style={styles.entrySummaryRow}>
                  <View style={styles.entrySummaryItem}>
                    <Text style={styles.entrySummaryValue}>{totalReceived}</Text>
                    <Text style={styles.entrySummaryLabel}>recebido</Text>
                  </View>
                  <View style={styles.entrySummaryDivider} />
                  <View style={styles.entrySummaryItem}>
                    <Text style={[styles.entrySummaryValue, { color: Colors.light.error }]}>{totalSold}</Text>
                    <Text style={styles.entrySummaryLabel}>vendido</Text>
                  </View>
                  <View style={styles.entrySummaryDivider} />
                  <View style={styles.entrySummaryItem}>
                    <Text style={[styles.entrySummaryValue, { color: Colors.light.success }]}>{totalRemaining}</Text>
                    <Text style={styles.entrySummaryLabel}>em estoque</Text>
                  </View>
                </View>
                {totalRemoved > 0 && (
                  <Text style={styles.entrySummaryNote}>
                    {totalRemoved === 1 ? '1 peça saiu sem venda' : `${totalRemoved} peças saíram sem venda`} (baixa da conferência, variação excluída ou ajuste).
                  </Text>
                )}

                {/* Cards de entrada */}
                <View style={styles.entryList}>
                  {entryGroups.map((entry: any) => {
                    const typeColor = getEntryTypeColor(entry.entry_type);
                    const typeIcon = getEntryTypeIcon(entry.entry_type);
                    const typeLabel = getEntryTypeLabel(entry.entry_type);
                    const remaining = entry.quantity_remaining as number;
                    const received = entry.quantity_received as number;
                    const consumedPct = received > 0 ? (received - remaining) / received : 0;
                    const isExausted = remaining === 0;
                    const progressColor = isExausted
                      ? Colors.light.textTertiary
                      : consumedPct >= 0.7
                        ? Colors.light.warning
                        : Colors.light.success;
                    const variantLabel = entry.items.length > 1
                      ? `${entry.items.length} variações`
                      : hasVariants && entry.variant_id
                        ? formatVariantLabel((variants ?? []).find((v: any) => v.id === entry.variant_id) ?? {})
                        : null;
                    const costs = [...new Set(entry.items.map((i: any) => Number(i.unit_cost) || 0).filter((c: number) => c > 0))] as number[];

                    return (
                      <View key={entry.entry_id}>
                      <TouchableOpacity
                        style={[styles.entryCard, isExausted && styles.entryCardExausted]}
                        onPress={() => router.push({ pathname: `/entries/${entry.entry_id}` as any, params: { from: `/products/${id}` } })}
                        disabled={!canSeeCost}
                        activeOpacity={0.7}
                      >
                        {/* Ícone do tipo */}
                        <View style={[styles.entryIconWrap, { backgroundColor: typeColor + '18' }]}>
                          <Ionicons name={typeIcon as any} size={18} color={isExausted ? Colors.light.textTertiary : typeColor} />
                        </View>

                        {/* Conteúdo principal */}
                        <View style={styles.entryContent}>
                          {/* Linha 1: badge tipo + data */}
                          <View style={styles.entryTopRow}>
                            <View style={[styles.entryTypeBadge, { backgroundColor: typeColor + '18' }]}>
                              <Text style={[styles.entryTypeBadgeText, { color: isExausted ? Colors.light.textTertiary : typeColor }]}>
                                {typeLabel}
                              </Text>
                            </View>
                            {entry.entry_date && (
                              <Text style={styles.entryDate}>{formatDate(entry.entry_date)}</Text>
                            )}
                          </View>

                          {/* Linha 2: código + fornecedor + variante */}
                          <View style={styles.entryCodeRow}>
                            <Text style={[styles.entryCode, isExausted && { color: Colors.light.textSecondary }]}>
                              {entry.entry_code}
                            </Text>
                            {canSeeCost && entry.supplier_name ? (
                              <Text style={styles.entrySupplier} numberOfLines={1}>· {entry.supplier_name}</Text>
                            ) : null}
                            {variantLabel ? (
                              <Text style={styles.entryVariantTag} numberOfLines={1}>· {variantLabel}</Text>
                            ) : null}
                          </View>

                          {/* Linha 3: barra de consumo */}
                          <View style={styles.entryProgressRow}>
                            <View style={styles.entryProgressTrack}>
                              <View
                                style={[
                                  styles.entryProgressFill,
                                  {
                                    width: `${Math.round((1 - consumedPct) * 100)}%` as any,
                                    backgroundColor: progressColor,
                                  },
                                ]}
                              />
                            </View>
                            <Text style={[styles.entryProgressLabel, { color: isExausted ? Colors.light.textTertiary : Colors.light.text }]}>
                              {isExausted ? `Esgotado · ${received} recebidas` : `${remaining} de ${received} restantes`}
                            </Text>
                          </View>

                          {/* Linha 4: custo unitário (se houver) */}
                          {costs.length > 0 && (
                            <Text style={styles.entryCostLabel}>
                              Custo unit.: {costs.length === 1
                                ? formatCurrency(costs[0])
                                : `${formatCurrency(Math.min(...costs))} a ${formatCurrency(Math.max(...costs))}`}
                            </Text>
                          )}
                        </View>

                        {canSeeCost && <Ionicons name="chevron-forward" size={16} color={Colors.light.textTertiary} />}
                      </TouchableOpacity>
                      <EntryPieces
                        pieces={entry.items as EntryPiece[]}
                        canEdit={canSeeCost}
                        showCost={canSeeCost}
                        onChangeSupplier={(piece) => { setSupplierError(''); setSupplierPiece(piece); }}
                      />
                      </View>
                    );
                  })}
                </View>
              </View>
            </View>
          );
        })()}

        {!!supplierError && (
          <Text style={[styles.minStockNote, { color: Colors.light.errorDark, marginHorizontal: theme.spacing.md }]}>{supplierError}</Text>
        )}
        <SupplierPickerSheet
          visible={!!supplierPiece}
          onClose={() => setSupplierPiece(null)}
          onSelect={(sup) => {
            if (supplierPiece && sup) changeSupplier.mutate({ itemId: supplierPiece.entry_item_id, supplierId: sup.id });
            else setSupplierPiece(null);
          }}
          productId={productId}
          productName={supplierPiece ? `${(product as any)?.name ?? ''} ${pieceLabel(supplierPiece)}`.trim() : undefined}
          selectedSupplierId={supplierPiece?.item_supplier_id ?? null}
          allowNone={false}
        />

        {/* ── FORNECEDORES ── */}
        {canSeeCost && (() => {
          const minCost = productSuppliers.length > 0
            ? Math.min(...productSuppliers.map((ps) => ps.last_unit_cost))
            : null;
          const maxCount = productSuppliers.length > 0
            ? Math.max(...productSuppliers.map((ps) => ps.purchase_count))
            : null;

          return (
            <View style={[styles.card, { padding: theme.spacing.md, marginBottom: theme.spacing.sm }]}>
              {/* Header da seção */}
              <View style={[styles.cardHeader, { marginBottom: theme.spacing.sm }]}>
                <View style={[styles.cardHeaderIcon, { backgroundColor: brandingColors.primary + '15' }]}>
                  <Ionicons name="business-outline" size={20} color={brandingColors.primary} />
                </View>
                <Text style={styles.cardTitle}>Fornecedores</Text>
                {productSuppliers.length > 0 && (
                  <TouchableOpacity
                    onPress={() => router.push(`/suppliers?productId=${productId}` as any)}
                    activeOpacity={0.75}
                    style={{ marginLeft: 'auto' }}
                  >
                    <Text style={[styles.seeAllLink, { color: brandingColors.primary }]}>ver todos →</Text>
                  </TouchableOpacity>
                )}
              </View>

              {productSuppliers.length === 0 ? (
                <View style={styles.supplierEmptyState}>
                  <Ionicons name="business-outline" size={32} color={Colors.light.textTertiary} />
                  <Text style={styles.supplierEmptyTitle}>Nenhum fornecedor registrado</Text>
                  <Text style={styles.supplierEmptySubtitle}>
                    Informe o fornecedor ao registrar novas entradas
                  </Text>
                </View>
              ) : (
                productSuppliers.map((ps) => {
                  const isCheapest = minCost !== null && ps.last_unit_cost === minCost;
                  const isMostFrequent = maxCount !== null && ps.purchase_count === maxCount;
                  return (
                    <TouchableOpacity
                      key={ps.supplier_id}
                      style={styles.supplierCard}
                      onPress={() => router.push(`/suppliers/${ps.supplier_id}` as any)}
                      activeOpacity={0.75}
                    >
                      <View style={styles.supplierCardTop}>
                        <View style={styles.supplierCardIcon}>
                          <Ionicons name="business" size={20} color={brandingColors.primary} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={styles.supplierCardName} numberOfLines={1}>
                            {ps.supplier_name}
                          </Text>
                          {ps.supplier_cnpj ? (
                            <Text style={styles.supplierCardCnpj}>{documentLabel(ps.supplier_cnpj)}: {ps.supplier_cnpj}</Text>
                          ) : null}
                        </View>
                        <View style={{ flexDirection: 'row', gap: 4 }}>
                          {isCheapest && (
                            <View style={styles.badgeCheapest}>
                              <Ionicons name="trending-down-outline" size={10} color={Colors.light.success} />
                              <Text style={styles.badgeCheapestText}>Mais barato</Text>
                            </View>
                          )}
                          {isMostFrequent && (
                            <View style={[styles.badgeFrequent, { backgroundColor: brandingColors.primary + '20' }]}>
                              <Ionicons name="star-outline" size={10} color={brandingColors.primary} />
                              <Text style={[styles.badgeFrequentText, { color: brandingColors.primary }]}>
                                Mais frequente
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>

                      {/* Métricas */}
                      <View style={styles.supplierMetricsRow}>
                        <View style={styles.supplierMetricCol}>
                          <Text style={styles.supplierMetricLabel}>Último preço</Text>
                          <Text style={[
                            styles.supplierMetricValue,
                            { color: isCheapest ? VALUE_COLORS.positive : VALUE_COLORS.neutral },
                          ]}>
                            {formatCurrency(ps.last_unit_cost)}
                          </Text>
                        </View>
                        <View style={styles.supplierMetricCol}>
                          <Text style={styles.supplierMetricLabel}>Compras</Text>
                          <Text style={styles.supplierMetricValue}>{ps.purchase_count}x</Text>
                        </View>
                        <View style={styles.supplierMetricCol}>
                          <Text style={styles.supplierMetricLabel}>Última compra</Text>
                          <Text style={styles.supplierMetricValue}>
                            {formatDate(ps.last_purchase_date)}
                          </Text>
                        </View>
                      </View>
                    </TouchableOpacity>
                  );
                })
              )}
            </View>
          );
        })()}

        {/* ── ETIQUETAS & QR CODE: vendedor para cima ── */}
        {canOpen(user?.role, '/products/label') && <View style={styles.card}>
          <View style={styles.cardInner}>
            <View style={styles.cardHeader}>
              <View style={[styles.cardHeaderIcon, { backgroundColor: brandingColors.primary + '15' }]}>
                <Ionicons name="print-outline" size={20} color={brandingColors.primary} />
              </View>
              <Text style={styles.cardTitle}>Impressão e Código</Text>
            </View>

            <View style={styles.actionList}>
              <TouchableOpacity
                style={styles.actionCard}
                onPress={() => router.push(`/products/label/${productId}` as any)}
                activeOpacity={0.75}
              >
                <View style={[styles.actionCardIcon, { backgroundColor: brandingColors.primary + '16' }]}>
                  <Ionicons name="print-outline" size={18} color={brandingColors.primary} />
                </View>
                <View style={styles.actionCardContent}>
                  <Text style={styles.actionCardTitle}>Etiquetas do verso da tag</Text>
                  <Text style={styles.actionCardSub}>Adesivo 6×5 com preço e QR, em PDF para a gráfica</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.actionCard}
                onPress={() => router.push('/products/label' as any)}
                activeOpacity={0.75}
              >
                <View style={[styles.actionCardIcon, { backgroundColor: brandingColors.primary + '16' }]}>
                  <Ionicons name="albums-outline" size={18} color={brandingColors.primary} />
                </View>
                <View style={styles.actionCardContent}>
                  <Text style={styles.actionCardTitle}>Etiquetas de vários produtos</Text>
                  <Text style={styles.actionCardSub}>Escolha as peças de qualquer produto</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />
              </TouchableOpacity>
            </View>
          </View>
        </View>}

        {/* Botões de ação: entrada e edição são de gerente para cima; excluir, só do administrador */}
        {canSeeCost && <View style={styles.actions}>
          {/* Linha 1: ações secundárias */}
          <View style={styles.actionsRow}>
            <AppButton
              variant="secondary"
              size="md"
              icon="add-circle-outline"
              label="Entrada"
              onPress={goToEntry}
              style={{ flex: 1 }}
            />
            {!hasSales && isAdmin && (
              <AppButton
                variant="danger-outline"
                size="md"
                icon="trash-outline"
                label="Excluir"
                onPress={handleDelete}
                loading={deleteMutation.isPending}
                style={{ flex: 1 }}
              />
            )}
          </View>

          {/* Linha 2: CTA principal */}
          <AppButton
            variant="primary"
            size="lg"
            icon="pencil-outline"
            label="Editar Produto"
            onPress={() =>
              router.push({
                pathname: '/products/edit/[id]',
                params: { id: String(productId), from: `/products/${productId}` },
              } as any)
            }
            fullWidth
          />
        </View>}

        <View style={{ height: theme.spacing.md }} />
      </ScrollView>

      <VariantKeepModal
        visible={keepModalVisible}
        variants={activeVariants}
        busy={removeVariantsMutation.isPending}
        onClose={() => setKeepModalVisible(false)}
        onConfirm={(ids) => removeVariantsMutation.mutate(ids)}
      />

      {!FEATURES.receberCompra && !!lastEntry && (
        <AddProductToEntryModal
          visible={newVariantOpen}
          entryId={lastEntry.entry_id}
          entryCode={lastEntry.entry_code}
          newVariantOf={{
            id: productId,
            name: product?.name,
            variants: (variants ?? []).map((v: any) => ({ id: v.id, color: v.color, size: v.size, price: v.price, cost_price: v.cost_price })),
          } as any}
          onLaunched={(lines) => router.push({ pathname: '/entries/labels/[id]', params: { id: String(lastEntry.entry_id), only: encodeLaunched(lines) } } as any)}
          onClose={() => {
            setNewVariantOpen(false);
            refetchVariants();
            refetchProduct();
            queryClient.invalidateQueries({ queryKey: ['product-variant-grid', productId] });
            queryClient.invalidateQueries({ queryKey: ['grouped-products'] });
          }}
        />
      )}

      {/* Confirm Dialog */}
      <ConfirmDialog
        visible={dialog.visible}
        type={dialog.type}
        title={dialog.title}
        message={dialog.message}
        confirmText={dialog.confirmText}
        cancelText={dialog.cancelText}
        onConfirm={dialog.onConfirm}
        onCancel={() => setDialog({ ...dialog, visible: false })}
      />

      {/* ── Modal de foto em tela cheia ── */}
      <Modal
        visible={showPhotoModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowPhotoModal(false)}
        statusBarTranslucent
      >
        <StatusBar barStyle="light-content" backgroundColor="rgba(0,0,0,0.95)" />
        <Pressable
          style={styles.photoModalBg}
          onPress={() => setShowPhotoModal(false)}
        >
          <LoadedImage
            source={{ uri: getImageUrl(displayImageUrl ?? undefined) }}
            style={styles.photoModalImage}
            resizeMode="contain"
          />
          <Pressable
            style={styles.photoModalClose}
            onPress={() => setShowPhotoModal(false)}
          >
            <Ionicons name="close" size={24} color={Colors.light.white} />
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  emptyStockBanner: {
    flexDirection: 'row',
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 14,
    borderRadius: 16,
    backgroundColor: Colors.light.info + '14',
    borderWidth: 1,
    borderColor: Colors.light.info + '40',
  },
  emptyStockTitle: { fontSize: 14, fontWeight: '700', color: Colors.light.text },
  emptyStockText: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 4, lineHeight: 17 },
  emptyStockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 10,
    minHeight: 40,
    borderRadius: 12,
  },
  emptyStockLink: { alignItems: 'center', paddingVertical: 10 },
  emptyStockLinkText: { fontSize: 13, fontWeight: '700' },
  emptyStockBtnText: { color: Colors.light.white, fontSize: 13, fontWeight: '700' },
  // ── Layout ──
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  loadingText: { marginTop: 12, color: Colors.light.textSecondary, fontSize: 14 },
  scrollView: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 32 },
  scrollContentDesktop: { width: '100%', maxWidth: DESKTOP_CONTENT_MAX, alignSelf: 'center', paddingHorizontal: 24 },

  // ── Quick Stats Grid ──
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 16,
  },
  quickCard: {
    flex: 1,
    minWidth: 150, // tela estreita: os dois cartões vão um embaixo do outro em vez de espremer o preço
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: Colors.light.card,
    borderRadius: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: Colors.light.border,
    elevation: 2,
  },
  quickIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  quickInfo: { flex: 1 },
  quickLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 3,
  },
  // foto inteira (contain): a peça não pode aparecer cortada
  productPhotoPreview: {
    width: '100%',
    borderRadius: theme.borderRadius.lg,
    backgroundColor: Colors.light.backgroundSecondary,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  productPhotoPreviewDesktop: { height: 420 },
  productPhotoPlaceholder: {
    width: '100%',
    minHeight: 120,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: Colors.light.backgroundSecondary,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: theme.spacing.lg,
  },
  productPhotoPlaceholderText: {
    color: Colors.light.textSecondary,
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
  },
  photoModalBg: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.95)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  photoModalImage: {
    width: '100%',
    height: '100%',
  },
  photoModalClose: {
    position: 'absolute',
    top: 52,
    right: 20,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  quickValue: { fontSize: 18, fontWeight: '800', color: Colors.light.text },
  quickSub: { fontSize: 12, color: Colors.light.textTertiary, marginTop: 2 },

  // ── Cards ──
  card: {
    marginBottom: 16,
    borderRadius: 12,
    elevation: 2,
    backgroundColor: Colors.light.card,
  },
  cardInner: {
    padding: theme.spacing.md,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  cardHeaderIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: brand + '15',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  cardTitle: { fontSize: 16, fontWeight: '700', color: Colors.light.text, flex: 1 },
  seeAllLink: { fontSize: theme.fontSize.xs, fontWeight: '600' },

  // ── Supplier section ──
  supplierEmptyState: {
    alignItems: 'center',
    paddingVertical: theme.spacing.md,
    gap: theme.spacing.xs,
  },
  supplierEmptyTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  supplierEmptySubtitle: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textTertiary,
    textAlign: 'center',
  },
  supplierCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    ...theme.shadows.sm,
  },
  supplierCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  supplierCardIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: brand + '20',
    alignItems: 'center',
    justifyContent: 'center',
  },
  supplierCardName: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.text,
  },
  supplierCardCnpj: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  badgeCheapest: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: Colors.light.successLight,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeCheapestText: {
    fontSize: theme.fontSize.xxs,
    fontWeight: '600',
    color: Colors.light.success,
  },
  badgeFrequent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: theme.borderRadius.full,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeFrequentText: {
    fontSize: theme.fontSize.xxs,
    fontWeight: '600',
  },
  supplierMetricsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
    paddingTop: theme.spacing.sm,
    marginTop: theme.spacing.xs,
  },
  supplierMetricCol: {
    alignItems: 'center',
  },
  supplierMetricLabel: {
    fontSize: theme.fontSize.xxs,
    color: Colors.light.textSecondary,
    marginBottom: 2,
  },
  supplierMetricValue: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.light.text,
  },
  countBadge: {
    backgroundColor: brand + '18',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
  },
  countBadgeText: { fontSize: 12, fontWeight: '700', color: brand },

  // ── Variants grid ──
  variantGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 4,
  },
  variantCard: {
    width: '48%',
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: Colors.light.border,
    gap: 6,
  },
  variantCardInactive: { opacity: 0.45 },
  newVariantBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, padding: 12,
    borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 12,
  },
  newVariantTitle: { fontSize: 15, fontWeight: '800' },
  newVariantSub: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 2 },
  variantCardTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
  },
  variantStatusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 4,
    flexShrink: 0,
  },
  variantCardLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.light.text,
    lineHeight: 19,
  },
  variantCardSku: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    fontFamily: 'monospace',
    letterSpacing: 0.3,
    marginLeft: 15,
  },
  variantCardPrice: {
    fontSize: 15,
    fontWeight: '800',
    color: VALUE_COLORS.neutral,
    marginLeft: 15,
  },
  variantCardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginLeft: 15,
    marginTop: 2,
  },
  variantMarginPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: Colors.light.success + '18',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: Colors.light.success + '35',
  },
  variantMarginText: { fontSize: 12, fontWeight: '700', color: Colors.light.success },
  variantStockPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  variantStockText: { fontSize: 12, fontWeight: '700' },

  // ── Info List ──
  infoList: { gap: 16 },
  descriptionBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 16,
    padding: 12,
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
  },
  descriptionText: {
    flex: 1,
    fontSize: 14,
    color: Colors.light.textSecondary,
    lineHeight: 20,
  },

  // ── Pricing ──
  pricingRow: { flexDirection: 'row', gap: 10 },
  pricingTile: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 18,
    paddingHorizontal: 10,
    alignItems: 'center',
    borderWidth: 1,
    backgroundColor: Colors.light.card,
    borderColor: Colors.light.border,
  },
  pricingLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  pricingValue: { fontSize: 15, fontWeight: '800' },
  minStockNote: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    marginTop: 12,
    textAlign: 'center',
  },

  // ── Ações (Etiqueta, QR, Estúdio) ──
  actionList: {
    gap: 10,
  },
  actionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: Colors.light.background,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  actionCardIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionCardContent: {
    flex: 1,
    minWidth: 0,
  },
  actionCardTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.light.text,
  },
  actionCardSub: {
    marginTop: 1,
    fontSize: 12,
    color: Colors.light.textSecondary,
  },

  // ── Botões de Ação (final da página) ──
  actions: {
    gap: theme.spacing.sm,
    marginTop: theme.spacing.lg,
    paddingBottom: theme.spacing.md,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
  },

  // ── Entradas de Estoque ──
  entrySummaryNote: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 8 },
  entrySummaryRow: {
    flexDirection: 'row',
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
    paddingVertical: 12,
    marginBottom: 16,
  },
  entrySummaryItem: { flex: 1, alignItems: 'center' },
  entrySummaryValue: { fontSize: 18, fontWeight: '700', color: Colors.light.text },
  entrySummaryLabel: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 2 },
  entrySummaryDivider: { width: 1, backgroundColor: Colors.light.border, marginVertical: 4 },
  entryList: { gap: 10 },
  entryCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: Colors.light.background,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  entryCardExausted: { opacity: 0.55 },
  entryIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  entryContent: { flex: 1, gap: 4 },
  entryTopRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  entryTypeBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  entryTypeBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  entryDate: { fontSize: 12, color: Colors.light.textSecondary, marginLeft: 'auto' as any },
  entryCodeRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 4 },
  entryCode: { fontSize: 13, fontWeight: '700', color: Colors.light.text },
  entrySupplier: { fontSize: 12, color: Colors.light.textSecondary },
  entryVariantTag: { fontSize: 12, color: brand, fontWeight: '500' },
  entryProgressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  entryProgressTrack: {
    flex: 1,
    height: 4,
    backgroundColor: Colors.light.border,
    borderRadius: 2,
    overflow: 'hidden',
  },
  entryProgressFill: { height: '100%' as any, borderRadius: 2 },
  entryProgressLabel: { fontSize: 12, fontWeight: '600', flexShrink: 0 },
  entryCostLabel: { fontSize: 12, color: Colors.light.textSecondary },

  // ── Error States ──
  errorTitle: { fontSize: 18, fontWeight: 'bold', color: Colors.light.error, marginTop: 16 },
  errorMessage: {
    fontSize: 14,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    marginTop: 8,
    marginHorizontal: 32,
  },
  errorLink: {
    fontSize: 14,
    color: brand,
    marginTop: 16,
    textDecorationLine: 'underline',
  },
  inactiveBadge: {
    backgroundColor: Colors.light.textSecondary + '20',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
  },
  inactiveBadgeText: { fontSize: 12, fontWeight: '600', color: Colors.light.textSecondary },

  // ── Catalog toggle ──
  catalogToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: theme.spacing.md,
    marginTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },
  catalogToggleInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    flex: 1,
  },
  catalogToggleLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    color: Colors.light.text,
  },
  catalogToggleSub: {
    fontSize: theme.fontSize.xxs,
    color: Colors.light.textTertiary,
    marginTop: 1,
  },
});
