/**
 * Tela de Gerenciamento de Fotos de Variações
 *
 * Permite ao usuário adicionar/trocar a foto de cada variação
 * de um produto (cor × tamanho). Fotos podem ser adicionadas
 * agora ou mais tarde.
 */
import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Image,
  StatusBar,
  Text,
  useWindowDimensions,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { colorNameToHex } from '@/utils/colorHex';
import PageHeader from '@/components/layout/PageHeader';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import useBackToList from '@/hooks/useBackToList';
import { getProductById } from '@/services/productService';
import { getProductVariants } from '@/services/productVariantService';
import { getImageUrl } from '@/constants/Config';
import {
  getProductMedia,
  uploadProductMediaWithFallback,
  setProductMediaAsCover,
  deleteProductMedia,
  setProductCoverVariant,
  assignMainPhotoToVariant,
} from '@/services/productMediaService';
import type { ProductVariant } from '@/types/productVariant';
import type { ProductMedia } from '@/types/productMedia';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { DESKTOP_CONTENT_MAX } from '@/hooks/useLayout';
import LoadedImage from '@/components/ui/LoadedImage';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { parseApiError } from '@/utils/apiError';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function colorHex(name?: string | null): string {
  return colorNameToHex(name) ?? Colors.light.textTertiary;
}

function groupByColor(variants: ProductVariant[]): Map<string, ProductVariant[]> {
  const map = new Map<string, ProductVariant[]>();
  for (const v of variants) {
    const key = v.color ?? 'Sem cor';
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(v);
  }
  return map;
}

// Retorna o representante canônico da cor (menor tamanho, usado para upload/cover)
function representativeOf(colorVariants: ProductVariant[]): ProductVariant {
  return [...colorVariants].sort(compareVariants)[0];
}

const SIZE_ORDER = ['PP', 'P', 'M', 'G', 'GG', 'XG', 'XGG', 'U'];

function normalizeSize(size?: string | null): string {
  return (size ?? '').toUpperCase().trim().replace(/\s+/g, '');
}

function sizeRank(size?: string | null): number {
  const normalized = normalizeSize(size);
  if (!normalized) return 999;

  const byPreset = SIZE_ORDER.indexOf(normalized);
  if (byPreset >= 0) return byPreset;

  const numeric = Number(normalized.replace(',', '.'));
  if (!Number.isNaN(numeric)) return 100 + numeric;

  return 500;
}

function compareVariants(a: ProductVariant, b: ProductVariant): number {
  const rankDiff = sizeRank(a.size) - sizeRank(b.size);
  if (rankDiff !== 0) return rankDiff;

  const sizeDiff = normalizeSize(a.size).localeCompare(normalizeSize(b.size), 'pt-BR');
  if (sizeDiff !== 0) return sizeDiff;

  const skuA = (a.sku ?? '').toUpperCase();
  const skuB = (b.sku ?? '').toUpperCase();
  return skuA.localeCompare(skuB, 'pt-BR');
}

function compareColors(a: string, b: string): number {
  const aNoColor = a.toLowerCase() === 'sem cor';
  const bNoColor = b.toLowerCase() === 'sem cor';

  if (aNoColor && !bNoColor) return 1;
  if (!aNoColor && bNoColor) return -1;

  return a.localeCompare(b, 'pt-BR');
}

// ─── Componente ───────────────────────────────────────────────────────────────


// conteúdo centralizado e limitado no notebook (no celular não muda nada)
const CONTENT_MAX = DESKTOP_CONTENT_MAX;
export default function VariantPhotosScreen() {
  const router = useRouter();
  const { goBack } = useBackToList('/(tabs)/products');
  const { id } = useLocalSearchParams<{ id: string }>();
  const productId = Number(id);
  const { width } = useWindowDimensions();
  const queryClient = useQueryClient();
  const brandingColors = useBrandingColors();

  const [uploading, setUploading] = useState<Record<number, boolean>>({});
  const [localPhotos, setLocalPhotos] = useState<Record<number, string>>({});
  const [deletedMediaIds, setDeletedMediaIds] = useState<Set<number>>(new Set());
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [settingCover, setSettingCover] = useState<number | null>(null);
  const [deletingMedia, setDeletingMedia] = useState<number | null>(null);
  // 'product' = abrindo galeria para foto principal; number = variant.id
  const [openingPicker, setOpeningPicker] = useState<'product' | number | null>(null);

  // ── Dialogs ──
  const [permissionDialog, setPermissionDialog] = useState(false);
  const [uploadErrorDialog, setUploadErrorDialog] = useState({ visible: false, message: '' });
  const [coverErrorDialog, setCoverErrorDialog] = useState(false);
  const [deleteErrorDialog, setDeleteErrorDialog] = useState(false);
  const [setCoverConfirmDialog, setSetCoverConfirmDialog] = useState<{ visible: boolean; variant: ProductVariant | null }>({ visible: false, variant: null });
  const [deleteProductPhotoDialog, setDeleteProductPhotoDialog] = useState(false);
  const [photoActionMenuDialog, setPhotoActionMenuDialog] = useState<{ visible: boolean; variant: ProductVariant | null; isVariantCover: boolean }>({ visible: false, variant: null, isVariantCover: false });
  const [deletePhotoConfirmDialog, setDeletePhotoConfirmDialog] = useState<{ visible: boolean; variant: ProductVariant | null }>({ visible: false, variant: null });

  // ── Animação de entrada ──
  const headerOpacity = useSharedValue(0);
  const headerScale = useSharedValue(0.94);
  const contentOpacity = useSharedValue(0);
  const contentTransY = useSharedValue(24);

  useFocusEffect(
    useCallback(() => {
      headerOpacity.value = 0;
      headerScale.value = 0.94;
      contentOpacity.value = 0;
      contentTransY.value = 24;

      headerOpacity.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.quad) });
      headerScale.value = withSpring(1, { damping: 18, stiffness: 200 });
      
      contentOpacity.value = withTiming(1, { duration: 480, easing: Easing.out(Easing.quad) });
      contentTransY.value = withSpring(0, { damping: 20, stiffness: 180 });
    }, [])
  );

  const headerAnimStyle = useAnimatedStyle(() => ({
    opacity: headerOpacity.value,
    transform: [{ scale: headerScale.value }],
  }));

  const contentAnimStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: contentTransY.value }],
  }));

  const { data: variants = [], isLoading } = useQuery({
    queryKey: ['product-variants', productId],
    queryFn: () => getProductVariants(productId),
    enabled: !!productId,
  });

  const { data: product, isLoading: isLoadingProduct } = useQuery({
    queryKey: ['product', productId],
    queryFn: () => getProductById(productId),
    enabled: !!productId,
  });

  const { data: allMedia = [] } = useQuery({
    queryKey: ['product-media', productId],
    queryFn: () => getProductMedia(productId),
    enabled: !!productId,
  });

  // Mapa variantId → mídia capa (is_cover=true ou primeira), excluindo itens deletados localmente
  const variantCoverMap = useMemo(() => {
    const map = new Map<number, ProductMedia>();
    for (const m of allMedia) {
      if (m.variant_id == null) continue;
      if (deletedMediaIds.has(m.id)) continue;
      const current = map.get(m.variant_id);
      if (!current || m.is_cover) map.set(m.variant_id, m);
    }
    return map;
  }, [allMedia, deletedMediaIds]);

  // Mídia de nível produto (sem variação)
  const productCoverMedia = useMemo(
    () => allMedia.find((m) => m.variant_id == null && m.is_cover) ?? allMedia.find((m) => m.variant_id == null) ?? null,
    [allMedia],
  );

  const activeVariants = variants.filter((v) => v.is_active);
  const groups = groupByColor(activeVariants);
  const sortedGroups = [...groups.entries()]
    .sort(([colorA], [colorB]) => compareColors(colorA, colorB))
    .map(([color, items]) => [color, [...items].sort(compareVariants)] as const);
  // Produto "com variações" apenas quando há 2+ grupos de cor distintos.
  // 1 grupo (mesmo que tenha 2 variantes do mesmo cor) → exibe foto simples.
  const hasVariants = sortedGroups.length > 1;

  const CARD_GAP = theme.spacing.sm;
  // Largura real da grade (medida no onLayout): a largura da janela incluía a barra lateral do notebook e cada cor
  // virava um quadrado enorme. Colunas pela largura: 2 no celular, 3 ou 4 em telas largas.
  const [gridWidth, setGridWidth] = useState(0);
  const usable = gridWidth || Math.min(width, CONTENT_MAX) - theme.spacing.md * 2;
  const cols = usable >= 720 ? 4 : usable >= 480 ? 3 : 2;
  const colorItemWidth = Math.floor((usable - CARD_GAP * (cols - 1)) / cols);
  // cardSize: usado para o card de produto sem variações (centralizado)
  const cardSize = Math.min(200, colorItemWidth);

  // Foto otimista do produto (declarada antes do uso abaixo)
  const [localProductPhotoOverride, setLocalProductPhotoOverride] = useState<string | null | undefined>(undefined);

  // product.image_url é a fonte de verdade (igual à lista de produtos)
  const productImageUrl =
    localProductPhotoOverride !== undefined
      ? localProductPhotoOverride
      : (getImageUrl(product?.image_url ?? productCoverMedia?.url) ?? null);

  // Uma foto por cor — conta grupos de cor, não variações individuais
  const colorGroupsWithPhoto = sortedGroups.filter(([, colorVariants]) =>
    colorVariants.some((v) => localPhotos[v.id] || variantCoverMap.has(v.id))
  ).length;
  const totalWithPhoto = hasVariants ? colorGroupsWithPhoto : (productImageUrl ? 1 : 0);
  const pendingCount = Math.max(0, sortedGroups.length - totalWithPhoto);

  // Helper para invalidar todas as queries de produto após mutações de mídia
  const invalidateProductQueries = useCallback(async () => {
    await Promise.all([
      queryClient.refetchQueries({ queryKey: ['product-media', productId] }),
      queryClient.refetchQueries({ queryKey: ['product-variants', productId] }),
      queryClient.refetchQueries({ queryKey: ['product', productId] }),
      queryClient.refetchQueries({ queryKey: ['grouped-products'] }),
    ]);
  }, [productId, queryClient]);

  const [uploadingProduct, setUploadingProduct] = useState(false);
  // undefined = usa dado do servidor; string = URI local otimista; null = excluída localmente

  // "Toque para trocar" troca: a foto que estava à vista sai depois que a nova já é a capa. Antes ela ficava escondida e
  // voltava quando a nova era excluída. Se a exclusão falhar, a troca vale do mesmo jeito.
  const removeReplaced = useCallback(async (old: ProductMedia | null | undefined, fresh: ProductMedia) => {
    if (!old || old.id === fresh.id) return;
    try { await deleteProductMedia(productId, old.id); } catch { /* a foto nova já é a capa */ }
  }, [productId]);

  const pickAndUploadProduct = useCallback(async () => {
    setOpeningPicker('product');
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      setOpeningPicker(null);
      setPermissionDialog(true);
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
    });
    setOpeningPicker(null);
    if (result.canceled || !result.assets[0]) return;
    const uri = result.assets[0].uri;
    setLocalProductPhotoOverride(uri);
    setUploadingProduct(true);
    try {
      const old = productCoverMedia;
      const newMedia = await uploadProductMediaWithFallback(productId, uri);
      // Se não é a primeira foto, promover como capa para atualizar product.image_url no servidor
      if (!newMedia.is_cover) {
        await setProductMediaAsCover(productId, newMedia.id);
      }
      await removeReplaced(old, newMedia);
      await invalidateProductQueries();
    } catch (err: any) {
      setLocalProductPhotoOverride(undefined);
      setUploadErrorDialog({ visible: true, message: parseApiError(err) });
    } finally {
      setLocalProductPhotoOverride(undefined);
      setUploadingProduct(false);
    }
  }, [productId, invalidateProductQueries, removeReplaced, productCoverMedia]);

  const deleteProductLevelPhoto = useCallback(async () => {
    if (!productCoverMedia) return;
    const snapshot = localProductPhotoOverride;
    setLocalProductPhotoOverride(null);
    setDeletingMedia(-1);
    try {
      await deleteProductMedia(productId, productCoverMedia.id);
      await invalidateProductQueries();
    } catch {
      setLocalProductPhotoOverride(snapshot);
      setDeleteErrorDialog(true);
    } finally {
      setLocalProductPhotoOverride(undefined);
      setDeletingMedia(null);
    }
  }, [productId, productCoverMedia, localProductPhotoOverride, invalidateProductQueries]);

  const pickAndUpload = useCallback(
    async (variant: ProductVariant) => {
      setOpeningPicker(variant.id);
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        setOpeningPicker(null);
        setPermissionDialog(true);
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.85,
      });
      setOpeningPicker(null);

      if (result.canceled || !result.assets[0]) return;

      const uri = result.assets[0].uri;
      setLocalPhotos((prev) => ({ ...prev, [variant.id]: uri }));
      setUploading((prev) => ({ ...prev, [variant.id]: true }));

      try {
        const old = variantCoverMap.get(variant.id);
        const newMedia = await uploadProductMediaWithFallback(productId, uri, variant.id);
        if (!newMedia.is_cover) {
          await setProductMediaAsCover(productId, newMedia.id);
        }
        await removeReplaced(old, newMedia);
        setLocalPhotos((prev) => { const n = { ...prev }; delete n[variant.id]; return n; });
        await invalidateProductQueries();
      } catch (err: any) {
        setUploadErrorDialog({ visible: true, message: parseApiError(err) });
        setLocalPhotos((prev) => { const n = { ...prev }; delete n[variant.id]; return n; });
      } finally {
        setUploading((prev) => ({ ...prev, [variant.id]: false }));
      }
    },
    [productId, invalidateProductQueries, removeReplaced, variantCoverMap]
  );

  const photoForVariant = (v: ProductVariant): string | null => {
    if (localPhotos[v.id]) return localPhotos[v.id];
    const m = variantCoverMap.get(v.id);
    return m ? (getImageUrl(m.url) ?? null) : null;
  };

  // CAPA = a cor cuja foto é a foto do produto (lista de produtos, catálogo da Meta e vitrine)
  const isCover = (v: ProductVariant) => {
    const m = variantCoverMap.get(v.id);
    return !!m && !!product?.image_url && m.url === product.image_url;
  };
  // foto principal antiga, sem cor (só no produto ou na galeria sem cor): pergunta de qual cor ela é
  const mainIsAColor = !!product?.image_url && [...variantCoverMap.values()].some((m) => m.url === product.image_url);
  const looseUrl = hasVariants && product?.image_url && !mainIsAColor ? product.image_url : null;
  const [assigning, setAssigning] = useState<number | null>(null);
  const assignLoose = useCallback(async (variant: ProductVariant) => {
    if (!looseUrl) return;
    setAssigning(variant.id);
    try {
      await assignMainPhotoToVariant(productId, variant.id);
      await invalidateProductQueries();
    } catch (err: any) {
      setUploadErrorDialog({ visible: true, message: parseApiError(err) });
    } finally {
      setAssigning(null);
    }
  }, [productId, looseUrl, invalidateProductQueries]);

  const handleSetAsCover = useCallback(async (variant: ProductVariant) => {
    const media = variantCoverMap.get(variant.id);
    if (!media) return;
    setSettingCover(variant.id);

    // Atualização otimista: marca a nova capa imediatamente no cache
    const previous = queryClient.getQueryData<ProductMedia[]>(['product-media', productId]);
    queryClient.setQueryData<ProductMedia[]>(['product-media', productId], (old) =>
      (old ?? []).map((m) => ({
        ...m,
        is_cover: m.variant_id === media.variant_id ? m.id === media.id : m.is_cover,
      }))
    );

    try {
      await setProductCoverVariant(productId, variant.id);
      await invalidateProductQueries();
    } catch {
      // Rollback em caso de erro
      queryClient.setQueryData(['product-media', productId], previous);
      setCoverErrorDialog(true);
    } finally {
      setSettingCover(null);
    }
  }, [productId, variantCoverMap, queryClient, invalidateProductQueries]);

  const handleDeletePhoto = useCallback(async (variant: ProductVariant) => {
    const media = variantCoverMap.get(variant.id);
    if (!media) return;

    // Remove imediatamente da UI via estado local (garantido)
    setDeletedMediaIds((prev) => new Set([...prev, media.id]));
    setDeletingMedia(variant.id);

    try {
      await deleteProductMedia(productId, media.id);
      await invalidateProductQueries();
      // Limpa o ID local após o servidor confirmar (allMedia já foi atualizado)
      setDeletedMediaIds((prev) => { const s = new Set(prev); s.delete(media.id); return s; });
    } catch {
      // Rollback: restaura a foto na UI
      setDeletedMediaIds((prev) => { const s = new Set(prev); s.delete(media.id); return s; });
      setDeleteErrorDialog(true);
    } finally {
      setDeletingMedia(null);
    }
  }, [productId, variantCoverMap, invalidateProductQueries]);

  if (isLoading || isLoadingProduct) {
    return (
      <ScreenLoader />
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" />

      {/* ── Header animado ────────────────────────────────────────── */}
      <Animated.View style={headerAnimStyle}>
        <PageHeader
          title={hasVariants ? 'Fotos das Variações' : 'Foto do Produto'}
          subtitle={product?.name || 'Produto'}
          showBackButton
          onBack={goBack}
        />
        {/* Barra de progresso — só com variações */}
        {hasVariants && (
          <View style={styles.progressBarContainer}>
            <View style={styles.progressBarWrap}>
              <View
                style={[
                  styles.progressBar,
                  {
                    width: `${(totalWithPhoto / Math.max(1, sortedGroups.length)) * 100}%`,
                    backgroundColor: brandingColors.primary,
                  } as any,
                ]}
              />
            </View>
          </View>
        )}
      </Animated.View>

      {/* ── Conteúdo animado ──────────────────────────────────────── */}
      <Animated.View style={[{ flex: 1 }, contentAnimStyle]}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.content, { width: '100%', maxWidth: CONTENT_MAX, alignSelf: 'center' }]}
          showsVerticalScrollIndicator={false}
        >
        <View style={styles.productContextCard}>
          <View style={styles.productContextTop}>
            <View style={[styles.productIconWrap, { backgroundColor: brandingColors.primary + '15' }]}>
              <Ionicons name="shirt-outline" size={18} color={brandingColors.primary} />
            </View>
            <View style={styles.productContextTextWrap}>
              <Text style={styles.productContextLabel}>PRODUTO</Text>
              <Text style={styles.productContextName} numberOfLines={2}>
                {product?.name || 'Produto sem nome'}
              </Text>
              <Text style={styles.productContextMeta} numberOfLines={1}>
                {product?.sku ? `SKU: ${product.sku}` : 'SKU não informado'}
                {product?.brand ? ` • ${product.brand}` : ''}
              </Text>
            </View>
          </View>

          {hasVariants ? (
            <View style={styles.productStatsRow}>
              <View style={styles.productStatChip}>
                <Text style={styles.productStatValue}>{sortedGroups.length}</Text>
                <Text style={styles.productStatLabel}>cores</Text>
              </View>
              <View style={styles.productStatChip}>
                <Text style={[styles.productStatValue, { color: brandingColors.primary }]}>{totalWithPhoto}</Text>
                <Text style={styles.productStatLabel}>com foto</Text>
              </View>
              <View style={styles.productStatChip}>
                <Text style={styles.productStatValue}>{sortedGroups.length - totalWithPhoto}</Text>
                <Text style={styles.productStatLabel}>pendentes</Text>
              </View>
            </View>
          ) : (
            <View style={styles.productStatsRow}>
              <View style={styles.productStatChip}>
                <Text style={[styles.productStatValue, { color: productImageUrl ? brandingColors.primary : Colors.light.textSecondary }]}>
                  {productImageUrl ? '1' : '0'}
                </Text>
                <Text style={styles.productStatLabel}>foto</Text>
              </View>
              <View style={styles.productStatChip}>
                <Text style={styles.productStatValue}>{activeVariants.length}</Text>
                <Text style={styles.productStatLabel}>{activeVariants.length === 1 ? 'variação' : 'variações'}</Text>
              </View>
            </View>
          )}
        </View>

        <View style={styles.infoBanner}>
          <Ionicons name="information-circle" size={18} color={Colors.light.info} />
          <Text style={styles.infoText}>
            {hasVariants
              ? 'A cor com a estrela CAPA é a foto do produto na lista, no catálogo e na vitrine. Segure a foto de outra cor para usá-la como capa.'
              : 'Toque para adicionar foto • Segure para excluir.'}
          </Text>
        </View>

        {/* ── Foto principal antiga, sem cor: de qual cor ela é? ─── */}
        {looseUrl && (
          <View style={styles.looseCard}>
            <View style={styles.looseTop}>
              <View style={styles.mainPhotoThumb}>
                <LoadedImage source={{ uri: getImageUrl(looseUrl) }} style={styles.mainPhotoImg} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.mainPhotoLabel}>Esta foto principal é de qual cor?</Text>
                <Text style={styles.mainPhotoSub}>Toque na cor: a foto passa para ela e continua sendo a capa, sem enviar de novo.</Text>
              </View>
            </View>
            <View style={styles.looseChips}>
              {sortedGroups.map(([colorName, colorVariants]) => {
                const rep = representativeOf(colorVariants);
                return (
                  <TouchableOpacity
                    key={colorName}
                    style={styles.looseChip}
                    onPress={() => assignLoose(rep)}
                    disabled={assigning !== null}
                    accessibilityRole="button"
                    accessibilityLabel={`A foto é da cor ${colorName}`}
                  >
                    {assigning === rep.id
                      ? <ActivityIndicator size="small" color={brandingColors.primary} />
                      : colorName !== 'Sem cor' && <View style={[styles.colorDot, { backgroundColor: colorHex(colorName) }]} />}
                    <Text style={styles.looseChipText}>{colorName}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* ── Grid de cores: 2 por linha (só com 2+ variações) ─────── */}
        {hasVariants && <View style={styles.colorGrid} onLayout={(e) => {
          const w = Math.floor(e.nativeEvent.layout.width);
          if (w > 0 && Math.abs(w - gridWidth) > 1) setGridWidth(w);
        }}>
          {sortedGroups.map(([colorName, colorVariants]) => {
            const hex = colorHex(colorName !== 'Sem cor' ? colorName : null);
            const rep = representativeOf(colorVariants);
            const photo = colorVariants.reduce<string | null>(
              (acc, v) => acc !== null ? acc : photoForVariant(v),
              null
            );
            const isOpeningPicker = openingPicker === rep.id;
            const isUploading = colorVariants.some((v) => uploading[v.id]);
            const isVariantCover = isCover(rep);
            const isSettingThisCover = settingCover === rep.id;
            const isDeletingThis = deletingMedia === rep.id;
            const isBusy = isOpeningPicker || isUploading || isSettingThisCover || isDeletingThis;

            return (
              <TouchableOpacity
                key={colorName}
                style={[styles.colorCard, { width: colorItemWidth }]}
                onPress={() => pickAndUpload(rep)}
                onLongPress={() => {
                  if (!photo) return;
                  if (!isVariantCover) {
                    setPhotoActionMenuDialog({ visible: true, variant: rep, isVariantCover });
                  } else {
                    setDeletePhotoConfirmDialog({ visible: true, variant: rep });
                  }
                }}
                activeOpacity={0.75}
                disabled={isBusy}
              >
                {photo ? (
                  <View style={[styles.photoWrap, { width: colorItemWidth, height: colorItemWidth }]}>
                    <LoadedImage source={{ uri: photo }} style={styles.photo} />
                    {isBusy && (
                      <View style={styles.uploadingOverlay}>
                        <ActivityIndicator color={Colors.light.white} size="small" />
                      </View>
                    )}
                    {!isBusy && isVariantCover && (
                      <View style={[styles.coverBadge, { backgroundColor: brandingColors.primary }]}>
                        <Ionicons name="star" size={8} color={Colors.light.white} />
                        <Text style={styles.coverBadgeText}>CAPA</Text>
                      </View>
                    )}
                    {!isBusy && !isVariantCover && (
                      <View style={styles.changeBadge}>
                        <Ionicons name="camera" size={12} color={Colors.light.white} />
                      </View>
                    )}
                  </View>
                ) : (
                  <View style={[styles.photoWrap, styles.photoPlaceholder, { borderColor: Colors.light.border, width: colorItemWidth, height: colorItemWidth }]}>
                    {isOpeningPicker || isUploading ? (
                      <ActivityIndicator color={brandingColors.primary} />
                    ) : (
                      <>
                        <Ionicons name="camera-outline" size={28} color={Colors.light.textTertiary} />
                        <Text style={styles.placeholderText}>Adicionar</Text>
                      </>
                    )}
                  </View>
                )}

                <View style={styles.colorCardInfo}>
                  <View style={styles.colorCardHeader}>
                    {colorName !== 'Sem cor' && (
                      <View style={[styles.colorDot, { backgroundColor: hex }]} />
                    )}
                    <Text style={styles.colorCardName} numberOfLines={1}>
                      {colorName === 'Sem cor' ? 'Sem cor' : colorName}
                    </Text>
                    {photo && !isUploading && (
                      <Ionicons name="checkmark-circle" size={13} color={Colors.light.success} />
                    )}
                  </View>
                  <Text style={styles.colorCardCount}>
                    {colorVariants.length} {colorVariants.length === 1 ? 'variação' : 'variações'}
                  </Text>
                </View>
              </TouchableOpacity>
            );
          })}
        </View>}

        {/* ── Produto sem variações ou 1 variação: foto de produto ── */}
        {!hasVariants && (
          <TouchableOpacity
            style={[styles.colorCard, { width: cardSize, alignSelf: 'center' }]}
            onPress={pickAndUploadProduct}
            onLongPress={() => {
              if (!productImageUrl) return;
              setDeleteProductPhotoDialog(true);
            }}
            disabled={openingPicker === 'product' || uploadingProduct || deletingMedia === -1}
            activeOpacity={0.75}
          >
            {productImageUrl ? (
              <View style={[styles.photoWrap, { width: cardSize, height: cardSize }]}>
                <LoadedImage source={{ uri: productImageUrl }} style={styles.photo} />
                {(openingPicker === 'product' || uploadingProduct || deletingMedia === -1) && (
                  <View style={styles.uploadingOverlay}>
                    <ActivityIndicator color={Colors.light.white} size="small" />
                  </View>
                )}
                {openingPicker !== 'product' && !uploadingProduct && deletingMedia !== -1 && (
                  <View style={styles.changeBadge}>
                    <Ionicons name="camera" size={12} color={Colors.light.white} />
                  </View>
                )}
              </View>
            ) : (
              <View style={[styles.photoWrap, styles.photoPlaceholder, { borderColor: Colors.light.border, width: cardSize, height: cardSize }]}>
                {(openingPicker === 'product' || uploadingProduct) ? (
                  <ActivityIndicator color={brandingColors.primary} />
                ) : (
                  <>
                    <Ionicons name="camera-outline" size={28} color={Colors.light.textTertiary} />
                    <Text style={styles.placeholderText}>Adicionar</Text>
                  </>
                )}
              </View>
            )}
            <View style={styles.colorCardInfo}>
              <View style={styles.colorCardHeader}>
                <Ionicons name="image-outline" size={14} color={brandingColors.primary} />
                <Text style={styles.colorCardName}>Foto do produto</Text>
                {productImageUrl && (
                  <Ionicons name="checkmark-circle" size={13} color={Colors.light.success} />
                )}
              </View>
              <Text style={styles.colorCardCount}>
                {productImageUrl ? 'Toque para trocar • Segure para excluir' : 'Toque para adicionar'}
              </Text>
            </View>
          </TouchableOpacity>
        )}

        {/* Botão de conclusão */}
        <TouchableOpacity
          style={styles.doneBtn}
          onPress={goBack}
          activeOpacity={0.8}
        >
          <LinearGradient
            colors={brandingColors.gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={styles.doneBtnGradient}
          >
            <Ionicons name="checkmark-circle-outline" size={20} color={Colors.light.white} />
            <Text style={styles.doneBtnText}>
              {!hasVariants
                ? (productImageUrl ? 'Concluído' : 'Concluir sem foto')
                : pendingCount === 0
                  ? 'Concluído'
                  : `Concluir (${pendingCount} sem foto)`}
            </Text>
          </LinearGradient>
        </TouchableOpacity>
      </ScrollView>
    </Animated.View>

    {/* Permissão de galeria */}
    <ConfirmDialog
      visible={permissionDialog}
      title="Permissão necessária"
      message="Permita o acesso à galeria para adicionar fotos às variações."
      confirmText="Entendi"
      onConfirm={() => setPermissionDialog(false)}
      onCancel={() => setPermissionDialog(false)}
      type="info"
      icon="images-outline"
    />

    {/* Erro de upload */}
    <ConfirmDialog
      visible={uploadErrorDialog.visible}
      title="Erro no upload"
      message={uploadErrorDialog.message}
      confirmText="OK"
      onConfirm={() => setUploadErrorDialog({ visible: false, message: '' })}
      onCancel={() => setUploadErrorDialog({ visible: false, message: '' })}
      type="danger"
      icon="cloud-upload-outline"
    />

    {/* Erro ao definir capa */}
    <ConfirmDialog
      visible={coverErrorDialog}
      title="Erro"
      message="Não foi possível usar esta cor como capa do produto."
      confirmText="OK"
      onConfirm={() => setCoverErrorDialog(false)}
      onCancel={() => setCoverErrorDialog(false)}
      type="danger"
      icon="star-outline"
    />

    {/* Erro ao excluir foto */}
    <ConfirmDialog
      visible={deleteErrorDialog}
      title="Erro"
      message="Não foi possível excluir a foto desta variação."
      confirmText="OK"
      onConfirm={() => setDeleteErrorDialog(false)}
      onCancel={() => setDeleteErrorDialog(false)}
      type="danger"
      icon="trash-outline"
    />


    {/* Confirmar exclusão de foto de produto (long press) */}
    <ConfirmDialog
      visible={deleteProductPhotoDialog}
      title="Excluir foto?"
      message="A foto principal do produto será removida."
      confirmText="Excluir"
      cancelText="Cancelar"
      onConfirm={() => { setDeleteProductPhotoDialog(false); deleteProductLevelPhoto(); }}
      onCancel={() => setDeleteProductPhotoDialog(false)}
      type="danger"
      icon="trash-outline"
    />

    {/* Menu de ações da foto (long press) */}
    <ConfirmDialog
      visible={photoActionMenuDialog.visible}
      title={product?.name ?? 'Foto da variação'}
      message="Usar esta cor como capa do produto (lista, catálogo e vitrine) ou excluir a foto?"
      confirmText="Usar como capa"
      cancelText="Excluir foto"
      onConfirm={() => {
        const v = photoActionMenuDialog.variant;
        setPhotoActionMenuDialog({ visible: false, variant: null, isVariantCover: false });
        if (v) handleSetAsCover(v);
      }}
      onCancel={() => {
        const v = photoActionMenuDialog.variant;
        setPhotoActionMenuDialog({ visible: false, variant: null, isVariantCover: false });
        if (v) setDeletePhotoConfirmDialog({ visible: true, variant: v });
      }}
      onDismiss={() => setPhotoActionMenuDialog({ visible: false, variant: null, isVariantCover: false })}
      type="info"
      icon="images"
    />

    {/* Confirmação de exclusão de foto */}
    <ConfirmDialog
      visible={deletePhotoConfirmDialog.visible}
      title="Excluir foto?"
      message="A foto desta variação será removida permanentemente."
      confirmText="Excluir"
      cancelText="Cancelar"
      onConfirm={() => {
        const v = deletePhotoConfirmDialog.variant;
        setDeletePhotoConfirmDialog({ visible: false, variant: null });
        if (v) handleDeletePhoto(v);
      }}
      onCancel={() => setDeletePhotoConfirmDialog({ visible: false, variant: null })}
      type="danger"
      icon="trash-outline"
    />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center' },

  // Barra de progresso
  progressBarContainer: {
    paddingHorizontal: theme.spacing.md,
    paddingBottom: theme.spacing.md,
  },
  progressBarWrap: {
    height: 4,
    backgroundColor: Colors.light.border,
    borderRadius: 2,
    overflow: 'hidden',
  },
  progressBar: {
    height: 4,
    borderRadius: 2,
  },

  // Scroll
  scroll: { flex: 1 },
  content: { padding: theme.spacing.md, paddingBottom: theme.spacing.xxl, gap: theme.spacing.md },

  // Contexto do produto
  productContextCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: theme.spacing.md,
    gap: theme.spacing.md,
    ...theme.shadows.sm,
  },
  productContextTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.spacing.sm,
  },
  productIconWrap: {
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  productContextTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  productContextLabel: {
    fontSize: theme.fontSize.xs,
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    color: Colors.light.textTertiary,
    fontWeight: '700',
  },
  productContextName: {
    marginTop: 2,
    fontSize: theme.fontSize.lg,
    color: Colors.light.text,
    fontWeight: '800',
  },
  productContextMeta: {
    marginTop: 2,
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
  },
  productStatsRow: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
  },
  productStatChip: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingVertical: theme.spacing.xs,
    alignItems: 'center',
  },
  productStatValue: {
    fontSize: theme.fontSize.base,
    color: Colors.light.text,
    fontWeight: '800',
  },
  productStatLabel: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
  },

  coverBadge: {
    position: 'absolute',
    bottom: 4,
    left: 4,
    right: 4,
    borderRadius: 4,
    paddingVertical: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  coverBadgeText: {
    color: Colors.light.white,
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  // Info banner
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: Colors.light.info + '15',
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
    borderLeftWidth: 3,
    borderLeftColor: Colors.light.info,
  },
  infoText: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: Colors.light.text,
    lineHeight: 20,
  },

  // Foto principal (nível produto)
  mainPhotoCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.md,
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: theme.spacing.md,
    ...theme.shadows.sm,
  },
  mainPhotoLeft: {
    flexShrink: 0,
  },
  mainPhotoThumb: {
    width: 64,
    height: 64,
    borderRadius: theme.borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: Colors.light.backgroundSecondary,
  },
  mainPhotoPlaceholder: {
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainPhotoImg: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  mainPhotoInfo: {
    flex: 1,
  },
  mainPhotoLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.text,
  },
  mainPhotoSub: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },

  // Grid de cores: 2 por linha
  looseCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.warning + '55',
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  looseTop: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md },
  looseChips: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm },
  looseChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 999, borderWidth: 1.5, borderColor: Colors.light.border, backgroundColor: Colors.light.background,
  },
  looseChipText: { fontSize: theme.fontSize.sm, fontWeight: '700', color: Colors.light.text },
  colorGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
  },
  colorCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    overflow: 'hidden',
    ...theme.shadows.sm,
  },
  colorCardInfo: {
    padding: theme.spacing.sm,
    gap: 3,
  },
  colorCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  colorCardName: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.text,
    textTransform: 'capitalize',
  },
  colorCardCount: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
  },
  colorDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.1)',
    flexShrink: 0,
  },

  // Card de produto sem variações (centralizado)
  variantCard: { gap: theme.spacing.xs },

  // Foto
  photoWrap: {
    borderRadius: theme.borderRadius.lg,
    overflow: 'hidden',
    backgroundColor: Colors.light.backgroundSecondary,
    position: 'relative',
  },
  photo: {
    width: '100%',
    height: '100%',
    resizeMode: 'cover',
  },
  photoPlaceholder: {
    borderWidth: 2,
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  placeholderText: {
    fontSize: theme.fontSize.xs,
    fontWeight: '600',
  },
  uploadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  changeBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
  },

  // Label da variação
  variantLabel: {
    gap: 4,
    paddingHorizontal: 2,
  },
  variantTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 18,
  },
  sizePill: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  sizePillText: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
  },
  variantSku: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
  },
  variantSizeFallback: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textTertiary,
    fontWeight: '600',
  },

  // Empty state
  emptyState: {
    alignItems: 'center',
    paddingVertical: 60,
    gap: theme.spacing.md,
  },
  emptyTitle: {
    fontSize: theme.fontSize.lg,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  emptySubtitle: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textTertiary,
    textAlign: 'center',
  },

  // Done button
  doneBtn: {
    borderRadius: theme.borderRadius.xl,
    overflow: 'hidden',
    marginTop: theme.spacing.sm,
  },
  doneBtnGradient: {
    paddingVertical: theme.spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: theme.spacing.xs,
  },
  doneBtnText: {
    color: Colors.light.white,
    fontWeight: '700',
    fontSize: theme.fontSize.base,
  },

  // Banner "aplicar foto do produto"
  inheritBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.sm,
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    padding: theme.spacing.sm + 2,
    ...theme.shadows.sm,
  },
  inheritBannerThumb: {
    width: 44,
    height: 44,
    borderRadius: theme.borderRadius.md,
    backgroundColor: Colors.light.backgroundSecondary,
    flexShrink: 0,
  },
  inheritBannerText: {
    flex: 1,
    minWidth: 0,
  },
  inheritBannerTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.text,
  },
  inheritBannerSub: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    marginTop: 1,
  },
  inheritBannerBtn: {
    paddingHorizontal: theme.spacing.sm + 2,
    paddingVertical: 8,
    borderRadius: theme.borderRadius.lg,
    flexShrink: 0,
  },
  inheritBannerBtnText: {
    color: Colors.light.white,
    fontSize: theme.fontSize.xs,
    fontWeight: '700',
  },
  inheritedBadge: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    right: 6,
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 6,
    paddingVertical: 2,
    alignItems: 'center',
  },
  inheritedBadgeText: {
    color: Colors.light.white,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  useProductPhotoBtn: {
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  useProductPhotoBtnText: {
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
});
