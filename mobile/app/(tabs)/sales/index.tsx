import { useState, useCallback, useMemo, useEffect } from 'react';
import { View, StyleSheet, FlatList, RefreshControl, TouchableOpacity, Text, TextInput } from 'react-native';
import { useInfiniteQuery, useQuery, keepPreviousData } from '@tanstack/react-query';
import { useRouter, useFocusEffect } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import { getSales, getSalesPeriodSummary } from '@/services/saleService';
import { formatCurrency, formatClock, formatDayMonth } from '@/utils/format';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import EmptyState from '@/components/ui/EmptyState';
import FAB from '@/components/FAB';
import PeriodFilter, { PERIOD_OPTIONS, PeriodFilterValue } from '@/components/PeriodFilter';
import BottomSheet from '@/components/ui/BottomSheet';
import AppButton from '@/components/ui/AppButton';
import type { Sale } from '@/types';
import { useIsDesktop } from '@/hooks/useLayout';
import DesktopSalesTable from '@/components/sale/DesktopSalesTable';
import { saleCodesText } from '@/utils/saleCodes';
import { paymentSummary, fiadoPaymentText } from '@/utils/paymentLabel';
import { FLAG_CHIPS, FLAG_GROUPS, NO_FLAGS, activeChips, flagsToParams, hasFlags, isChipOn, toggleChip } from '@/utils/salesFilters';
import { exchangeOriginText, piecesText, shortSaleNumber, summaryLine } from '@/utils/saleListView';
import { saleRefundView } from '@/utils/saleRefund';
import type { SalesFlags } from '@/utils/salesFilters';

import { Money } from '@/components/ui/PriceDisplay';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
const PAY_ICON: Record<string, string> = {
  card: 'card-outline', cash: 'cash-outline', pix: 'qr-code-outline', fiado: 'time-outline', points: 'gift-outline',
  transfer: 'swap-horizontal-outline', mixed: 'wallet-outline',
};

/** Notebook (app web com 1024 px ou mais): tabela. Celular: a lista de cartões de sempre. */
export default function SalesListScreen() {
  const isDesktop = useIsDesktop();
  return isDesktop ? <DesktopSalesTable /> : <MobileSalesListScreen />;
}

function MobileSalesListScreen() {
  const router = useRouter();
  const brandingColors = useBrandingColors();
  const [flags, setFlags] = useState<SalesFlags>(NO_FLAGS);
  const [search, setSearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedPeriod, setSelectedPeriod] = useState<PeriodFilterValue>('this_month');

  const dateRange = useMemo(() => {
    const now = new Date();
    let start: Date;
    switch (selectedPeriod) {
      case 'this_month':     start = new Date(now.getFullYear(), now.getMonth(), 1); break;
      case 'last_30_days':   start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000); break;
      case 'last_2_months':  start = new Date(now.getFullYear(), now.getMonth() - 2, now.getDate()); break;
      case 'last_3_months':  start = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate()); break;
      case 'last_6_months':  start = new Date(now.getFullYear(), now.getMonth() - 6, now.getDate()); break;
      case 'this_year':      start = new Date(now.getFullYear(), 0, 1); break;
      default:               start = new Date(now.getFullYear(), now.getMonth(), 1);
    }
    const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { start_date: fmt(start), end_date: fmt(now) };
  }, [selectedPeriod]);
  const periodLabel = PERIOD_OPTIONS.find((o) => o.value === selectedPeriod)?.label ?? 'Este Mês';

  // a busca só vai ao servidor 400 ms depois da última letra, e a lista antiga fica na tela até a nova chegar (sem tela de carregando por letra)
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);

  // A lista carrega de 50 em 50 e ACUMULA as páginas (antes a página nova trocava a anterior e o começo da lista sumia)
  const PAGE = 50;
  const { data: pages, isLoading, isError, refetch, isRefetching, isFetching, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['sales', debouncedSearch, dateRange, flags],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const params: any = { skip: pageParam, limit: PAGE, ...dateRange, ...flagsToParams(flags) };
      if (debouncedSearch.length > 0) params.q = debouncedSearch;
      return getSales(params, { skipLoading: debouncedSearch.length > 0 || pageParam > 0 });
    },
    getNextPageParam: (last, all) => (last.length === PAGE ? all.length * PAGE : undefined),
    placeholderData: keepPreviousData,
  });
  const sales = useMemo(() => pages?.pages.flat(), [pages]);

  // total do período vem do servidor (mesma conta do início): antes somava só as 50 vendas carregadas e pulava devolução parcial
  const { data: summary, refetch: refetchSummary } = useQuery({
    queryKey: ['sales', 'period-summary', dateRange],
    queryFn: () => getSalesPeriodSummary(dateRange.start_date, dateRange.end_date),
    placeholderData: keepPreviousData,
  });

  useFocusEffect(
    useCallback(() => {
      refetch();
      refetchSummary();
    }, [refetch, refetchSummary])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refetch(), refetchSummary()]);
    setRefreshing(false);
  };

  const loadMore = () => {
    if (hasNextPage && !isFetchingNextPage) fetchNextPage();
  };

  const filtering = hasFlags(flags) || debouncedSearch.length > 0;
  const shownCount = sales?.length || 0;
  const active = activeChips(flags);

  const renderItem = ({ item }: { item: Sale }) => {
    const view = saleRefundView(item, formatCurrency);
    const pay0 = paymentSummary(item as any);
    // "Concluída" não quer dizer paga: no crediário o cartão diz se já foi pago, quanto falta ou se venceu
    const fiadoTxt = fiadoPaymentText(pay0.text, item.fiado_status, item.fiado_outstanding, formatCurrency);
    const payTone = fiadoTxt.tone === 'overdue' ? TONES.danger : fiadoTxt.tone === 'open' ? TONES.warn : fiadoTxt.tone === 'paid' ? TONES.ok : TONES.neutral;
    const statusTone = view.kind === 'partial' ? TONES.warn : TONES.danger;
    const meta = [`${formatDayMonth(item.created_at)} · ${formatClock(item.created_at)}`, shortSaleNumber(item.sale_number), piecesText(item as any)]
      .filter(Boolean).join(' · ');
    const codes = saleCodesText(item, 3);
    const name = item.customer_name || 'Sem cliente';
    const exchangeTag = exchangeOriginText(item.notes);

    return (
      <TouchableOpacity
        activeOpacity={0.7}
        onPress={() => router.push(`/sales/${item.id}`)}
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${formatCurrency(view.amount)}, ${meta}${fiadoTxt.text ? `, ${fiadoTxt.text}` : ''}${view.tag ? `, ${view.tag}` : ''}${exchangeTag ? `, ${exchangeTag}` : ''}`}
      >
        <View style={styles.saleCard}>
          <View style={styles.cardTop}>
            <Text style={[styles.customer, !item.customer_name && styles.customerNone]} numberOfLines={1}>{name}</Text>
            <Money
              style={[styles.amount, view.negative && styles.amountNegative]}
              value={view.amount}
            />
          </View>
          <Text style={styles.metaText} numberOfLines={1}>{meta}</Text>
          {!!codes && <Text style={styles.codesText} numberOfLines={1}>{codes}</Text>}
          {(!!fiadoTxt.text || !!view.tag || !!exchangeTag) && (
            <View style={styles.tagsRow}>
              {!!exchangeTag && (
                <View style={[styles.tag, { backgroundColor: TONES.neutral.bg }]} testID="selo-troca">
                  <Ionicons name="swap-horizontal-outline" size={12} color={TONES.neutral.fg} />
                  <Text style={[styles.tagText, { color: TONES.neutral.fg }]} numberOfLines={1}>{exchangeTag}</Text>
                </View>
              )}
              {!!view.tag && (
                <View style={[styles.tag, { backgroundColor: statusTone.bg }]}>
                  <Text style={[styles.tagText, { color: statusTone.fg }]} numberOfLines={1}>{view.tag}</Text>
                </View>
              )}
              {!!fiadoTxt.text && (
                <View style={[styles.tag, { backgroundColor: payTone.bg }]}>
                  <Ionicons name={(fiadoTxt.tone === 'paid' ? 'checkmark-circle-outline' : PAY_ICON[pay0.kind ?? 'mixed']) as any} size={12} color={payTone.fg} />
                  <Text style={[styles.tagText, { color: payTone.fg }]} numberOfLines={1}>{fiadoTxt.text}</Text>
                </View>
              )}
            </View>
          )}
          {!!view.sub && <Text style={styles.subText} numberOfLines={1}>{view.sub}</Text>}
        </View>
      </TouchableOpacity>
    );
  };

  if (isLoading && !isRefetching) {
    return (
      <View style={styles.container}>
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more" title="Vendas" subtitle={periodLabel} />
        <ScreenLoader message="Carregando vendas..." />
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.container}>
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more" title="Vendas" subtitle={periodLabel} />
        <EmptyState
          icon="alert-circle-outline"
          title="Não foi possível carregar as vendas"
          description="Confira a internet e tente de novo."
          actionLabel="Tentar de novo"
          onAction={() => { void refetch(); }}
        />
      </View>
    );
  }

  const header = (
    <View>
      {/* Resumo do período: o número é o que a loja vendeu (já sem as devoluções), igual ao início */}
      <View style={styles.summaryCard}>
        <View style={styles.summaryHeader}>
          <Text style={styles.summaryLabel}>Vendido no período</Text>
          <PeriodFilter value={selectedPeriod} onChange={setSelectedPeriod} compact />
        </View>
        {summary ? (
          <>
            <Money style={styles.summaryValue} value={Number(summary.revenue)} />
            <Text style={styles.summaryMeta}>{summaryLine(summary, formatCurrency)}</Text>
          </>
        ) : (
          <View style={styles.summaryPlaceholder} />
        )}
      </View>

      {/* Busca + Filtrar */}
      <View style={styles.searchLine}>
        <View style={styles.searchRow}>
          <Ionicons name="search-outline" size={18} color={Colors.light.textTertiary} style={{ flexShrink: 0 }} />
          <TextInput
            style={styles.searchInput}
            placeholder="Cliente, número ou peça"
            placeholderTextColor={Colors.light.textTertiary}
            value={search}
            onChangeText={setSearch}
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Buscar venda por cliente, número ou peça"
          />
          {isFetching && search.length > 0 && <ActivityIndicator size="small" />}
          {search.length > 0 && (
            <TouchableOpacity onPress={() => { setSearch(''); setDebouncedSearch(''); }}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }} accessibilityRole="button" accessibilityLabel="Limpar busca">
              <Ionicons name="close-circle" size={18} color={Colors.light.textTertiary} />
            </TouchableOpacity>
          )}
        </View>
        <AppButton
          label={active.length ? `Filtrar (${active.length})` : 'Filtrar'}
          icon="options-outline"
          variant={active.length ? 'secondary' : 'outlined'}
          size="md"
          onPress={() => setFiltersOpen(true)}
          oneLine
        />
      </View>

      {/* Só os filtros ligados aparecem, cada um com X */}
      {active.length > 0 && (
        <View style={styles.activeRow}>
          {active.map((c) => (
            <TouchableOpacity key={c.id} onPress={() => setFlags((f) => toggleChip(f, c))} style={styles.activeChip}
              accessibilityRole="button" accessibilityLabel={`Tirar filtro ${c.label}`} testID={`flag-${c.id}`} activeOpacity={0.75}>
              <Text style={styles.activeChipText}>{c.label}</Text>
              <Ionicons name="close" size={14} color={Colors.light.textSecondary} />
            </TouchableOpacity>
          ))}
          <TouchableOpacity onPress={() => setFlags(NO_FLAGS)} hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
            accessibilityRole="button" accessibilityLabel="Limpar filtros" testID="flag-clear">
            <Text style={[styles.clearText, { color: brandingColors.primary }]}>Limpar</Text>
          </TouchableOpacity>
        </View>
      )}

      {filtering && shownCount > 0 && (
        <Text style={styles.foundText}>
          {shownCount}{hasNextPage ? '+' : ''} {shownCount === 1 ? 'venda encontrada' : 'vendas encontradas'}
        </Text>
      )}
    </View>
  );

  return (
    <View style={styles.container}>
      <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more" title="Vendas" subtitle={periodLabel} />

      <FlatList
        data={sales || []}
        renderItem={renderItem}
        keyExtractor={item => item.id.toString()}
        ListHeaderComponent={header}
        contentContainerStyle={styles.listContent}
        onEndReached={loadMore}
        onEndReachedThreshold={0.4}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[brandingColors.primary]} />
        }
        ListFooterComponent={isFetchingNextPage ? <ActivityIndicator style={{ marginVertical: 16 }} /> : null}
        ListEmptyComponent={
          <EmptyState
            icon="receipt-outline"
            title="Nenhuma venda encontrada"
            description={hasFlags(flags) ? 'Nenhuma venda com estes filtros neste período. Limpe os filtros ou escolha outro período.' : search ? 'Tente outro nome, número ou peça.' : 'As vendas feitas neste período aparecem aqui.'}
            actionLabel={hasFlags(flags) ? 'Limpar filtros' : undefined}
            onAction={hasFlags(flags) ? () => setFlags(NO_FLAGS) : undefined}
          />
        }
      />

      <BottomSheet visible={filtersOpen} onDismiss={() => setFiltersOpen(false)} title="Filtrar vendas" icon="options-outline"
        actions={[
          ...(hasFlags(flags) ? [{ label: 'Limpar', variant: 'secondary' as const, onPress: () => setFlags(NO_FLAGS) }] : []),
          { label: 'Ver vendas', variant: 'primary' as const, onPress: () => setFiltersOpen(false) },
        ]}>
        <View style={{ gap: theme.spacing.md }}>
          {FLAG_GROUPS.map((g) => (
            <View key={g.title} style={{ gap: theme.spacing.sm }}>
              <Text style={styles.groupTitle}>{g.title}</Text>
              <View style={styles.groupRow}>
                {g.ids.map((id) => {
                  const c = FLAG_CHIPS.find((x) => x.id === id)!;
                  const on = isChipOn(flags, c);
                  return (
                    <TouchableOpacity key={c.id} onPress={() => setFlags((f) => toggleChip(f, c))} activeOpacity={0.75}
                      style={[styles.sheetChip, on && { backgroundColor: brandingColors.primary, borderColor: brandingColors.primary }]}
                      accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={c.label} testID={`sheet-${c.id}`}>
                      <Ionicons name={(on ? 'checkmark' : c.icon) as any} size={15} color={on ? Colors.light.onPrimary : Colors.light.textSecondary} />
                      <Text style={[styles.sheetChipText, on && { color: Colors.light.onPrimary }]}>{c.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      </BottomSheet>

      <FAB directRoute="/checkout" />
    </View>
  );
}

const TONES = {
  danger: { bg: Colors.light.errorSoft, fg: Colors.light.errorDark },
  warn: { bg: Colors.light.warningLight, fg: Colors.light.warningDark },
  ok: { bg: Colors.light.successLight, fg: Colors.light.successDark },
  neutral: { bg: Colors.light.backgroundSecondary, fg: Colors.light.textSecondary },
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },

  summaryCard: {
    marginTop: theme.spacing.sm, marginBottom: theme.spacing.sm, backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border, padding: theme.spacing.md,
    gap: 4, ...theme.shadows.sm,
  },
  summaryHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: theme.spacing.sm },
  summaryLabel: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, fontWeight: theme.fontWeight.semibold },
  summaryValue: { fontSize: theme.fontSize.xxxl, fontWeight: theme.fontWeight.extrabold, letterSpacing: -0.5, color: Colors.light.text },
  summaryMeta: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  summaryPlaceholder: { height: 58 },

  searchLine: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, marginBottom: theme.spacing.sm },
  searchRow: {
    flex: 1, flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.light.card, borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing.sm, height: 44, gap: theme.spacing.sm, borderWidth: 1, borderColor: Colors.light.border,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: theme.fontSize.md, color: Colors.light.text, paddingVertical: 0 },

  activeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginBottom: theme.spacing.sm },
  activeChip: {
    flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingLeft: 12, paddingRight: 8, borderRadius: 999,
    backgroundColor: Colors.light.card, borderWidth: 1, borderColor: Colors.light.border,
  },
  activeChipText: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  clearText: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, paddingHorizontal: 4 },
  foundText: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary, marginBottom: theme.spacing.sm },

  groupTitle: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  groupRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  sheetChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40, paddingHorizontal: 14, borderRadius: 999,
    borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.card,
  },
  sheetChipText: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },

  listContent: { paddingHorizontal: theme.spacing.md, paddingBottom: 120, gap: theme.spacing.sm },

  saleCard: {
    backgroundColor: Colors.light.card, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.md, paddingVertical: theme.spacing.sm + 4, gap: 3, ...theme.shadows.sm,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  customer: { flex: 1, minWidth: 0, fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  customerNone: { color: Colors.light.textSecondary, fontWeight: theme.fontWeight.semibold },
  amount: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text, flexShrink: 0 },
  amountNegative: { color: Colors.light.errorDark },
  metaText: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary },
  codesText: { fontSize: theme.fontSize.xs, color: Colors.light.textTertiary },
  subText: { fontSize: theme.fontSize.xs, color: Colors.light.textSecondary },
  tagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, maxWidth: '100%' },
  tagText: { fontSize: theme.fontSize.xs, fontWeight: theme.fontWeight.semibold, flexShrink: 1 },
});
