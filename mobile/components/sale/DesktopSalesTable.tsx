import { paymentText } from '@/utils/paymentLabel';
import { Colors, DESK, REFUNDED_COLOR } from '@/constants/Colors';
/**
 * Vendas no modo notebook (app web com 1024 px ou mais): tabela com período, situação, busca, ordenação e páginas.
 * O celular continua com a lista de cartões (app/(tabs)/sales/index.tsx).
 */
import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ScrollView, useWindowDimensions } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import PageHeader from '@/components/layout/PageHeader';
import DataTable, { DataColumn } from '@/components/ui/DataTable';
import EmptyState from '@/components/ui/EmptyState';
import PeriodFilter from '@/components/PeriodFilter';
import { usePeriodFilter } from '@/hooks/usePeriodFilter';
import { useBrandingColors } from '@/store/brandingStore';
import { getSales, getSalesPeriodSummary } from '@/services/saleService';
import { formatCurrency, formatDateTime, parseApiDate } from '@/utils/format';
import { VALUE_COLORS } from '@/constants/Colors';
import { saleCodes, saleCodesText } from '@/utils/saleCodes';
import { exchangeOriginText } from '@/utils/saleListView';
import { saleRefundView } from '@/utils/saleRefund';
import type { Sale } from '@/types';
import ScreenLoader from '@/components/ui/ScreenLoader';

const INK = DESK.ink;
const MUTED = DESK.muted;
const LINE = DESK.line;
const BATCH = 100;
const MAX_SALES = 3000;

const STATUS: Record<string, { label: string; color: string }> = {
  pending: { label: 'Pendente', color: Colors.light.warningDark },
  completed: { label: 'Concluída', color: Colors.light.successDark },
  cancelled: { label: 'Cancelada', color: VALUE_COLORS.negative },
  partially_refunded: { label: 'Dev. parcial', color: Colors.light.warningDark },
  refunded: { label: 'Devolvida', color: REFUNDED_COLOR },
};

type StatusFilter = 'all' | 'completed' | 'pending' | 'cancelled' | 'refunded';

const norm = (s?: string | null) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export default function DesktopSalesTable() {
  const router = useRouter();
  const colors = useBrandingColors();
  const pf = usePeriodFilter();           // o mesmo seletor e a mesma conta de datas do celular
  const [status, setStatus] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const range = pf.dates;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['sales', 'desktop', range],
    queryFn: async () => {
      const all: Sale[] = [];
      for (let skip = 0; skip < MAX_SALES; skip += BATCH) {
        const page = await getSales({ skip, limit: BATCH, ...range });
        all.push(...page);
        if (page.length < BATCH) break;
      }
      return all;
    },
  });
  const sales = data ?? [];

  // total do período: a mesma conta do servidor que o celular e o Início usam (vendido menos devolvido).
  // Somar a lista aqui pulava a venda com devolução parcial.
  const { data: summary, isError: summaryFailed } = useQuery({
    queryKey: ['sales', 'period-summary', range],
    queryFn: () => getSalesPeriodSummary(range.start_date, range.end_date),
  });

  const waiting = summaryFailed ? 'não carregou' : '...';

  const counts = useMemo(() => {
    const c = { completed: 0, pending: 0, cancelled: 0, refunded: 0 };
    for (const s of sales) {
      const st = s.status as string; // o servidor também devolve 'refunded' (venda devolvida por inteiro)
      if (st === 'completed') c.completed++;
      else if (st === 'pending') c.pending++;
      else if (st === 'cancelled') c.cancelled++;
      else c.refunded++;
    }
    return c;
  }, [sales]);

  const rows = useMemo(() => {
    const words = norm(search).split(/\s+/).filter(Boolean);
    return sales.filter((s) => {
      const st = s.status as string;
      if (status === 'completed' && st !== 'completed') return false;
      if (status === 'pending' && st !== 'pending') return false;
      if (status === 'cancelled' && st !== 'cancelled') return false;
      if (status === 'refunded' && st !== 'refunded' && st !== 'partially_refunded') return false;
      if (!words.length) return true;
      const hay = norm([s.sale_number, s.customer_name, s.seller_name, paymentText(s), ...saleCodes(s)].filter(Boolean).join(' '));
      return words.every((w) => hay.includes(w));
    });
  }, [sales, status, search]);

  const { width: winWidth } = useWindowDimensions();
  const columns: DataColumn<Sale>[] = useMemo(() => [
    {
      key: 'number', title: 'Venda', flex: 1.4, minWidth: 90,
      sortValue: (s) => s.sale_number,
      render: (s) => (
        <View style={{ gap: 1 }}>
          <Text style={styles.number}>#{s.sale_number.split('-').pop()}</Text>
          <Text style={styles.sub} numberOfLines={1}>{s.sale_number}</Text>
          {!!exchangeOriginText(s.notes) && (
            <Text style={[styles.sub, { color: Colors.light.info }]} numberOfLines={1} testID="selo-troca">{exchangeOriginText(s.notes)}</Text>
          )}
        </View>
      ),
    },
    {
      key: 'codes', title: 'Peças', flex: 1.7, minWidth: 100,
      sortValue: (s) => saleCodes(s)[0] ?? '',
      render: (s) => {
        const txt = saleCodesText(s, 3);
        const pieces = (s.items ?? []).reduce((n, i) => n + Number(i.quantity || 0), 0);
        return (
          <View style={{ gap: 1 }}>
            <Text style={[styles.cellText, !txt && styles.muted]} numberOfLines={1}>{txt || 'Sem etiqueta'}</Text>
            {pieces > 0 && <Text style={styles.sub}>{pieces} {pieces === 1 ? 'peça' : 'peças'}</Text>}
          </View>
        );
      },
    },
    {
      key: 'date', title: 'Data', flex: 1.3, minWidth: 112,
      sortValue: (s) => parseApiDate(s.created_at).getTime(),
      render: (s) => <Text style={styles.cellText}>{formatDateTime(s.created_at)}</Text>,
    },
    {
      key: 'customer', title: 'Cliente', flex: 2, minWidth: 90,
      sortValue: (s) => s.customer_name ?? '',
      render: (s) => <Text style={[styles.cellText, !s.customer_name && styles.muted]} numberOfLines={1}>{s.customer_name || 'Sem cliente'}</Text>,
    },
    {
      key: 'seller', title: 'Vendedor', flex: 1.4, minWidth: 90,
      sortValue: (s) => s.seller_name ?? '',
      render: (s) => <Text style={styles.cellText} numberOfLines={1}>{s.seller_name || '-'}</Text>,
    },
    {
      key: 'payment', title: 'Pagamento', flex: 1.1, minWidth: 80,
      sortValue: (s) => paymentText(s),
      render: (s) => <Text style={styles.cellText} numberOfLines={1}>{paymentText(s) || '-'}</Text>,
    },
    {
      key: 'total', title: 'Total', flex: 1.2, minWidth: 90, align: 'right',
      // o valor da linha é o que a loja ficou (igual ao celular): venda menos o que foi devolvido
      sortValue: (s) => saleRefundView(s, formatCurrency).amount,
      render: (s) => {
        const view = saleRefundView(s, formatCurrency);
        return (
          <View style={{ alignItems: 'flex-end', gap: 1 }}>
            <Text style={[styles.total, view.negative && { color: VALUE_COLORS.negative }]}>{formatCurrency(view.amount)}</Text>
            {/* a coluna é estreita: a frase inteira do celular cortava o valor; a situação ao lado já diz se foi devolução */}
            {view.kind !== 'normal' && <Text style={[styles.sub, { textAlign: 'right' }]}>era {formatCurrency(Number(s.total_amount))}</Text>}
          </View>
        );
      },
    },
    {
      key: 'status', title: 'Situação', flex: 1.2, minWidth: 96, align: 'center',
      sortValue: (s) => STATUS[s.status]?.label ?? '',
      render: (s) => {
        const st = STATUS[s.status] ?? STATUS.pending;
        return (
          <View style={[styles.badge, { backgroundColor: st.color + '18' }]}>
            <Text style={[styles.badgeText, { color: st.color }]}>{st.label}</Text>
          </View>
        );
      },
    },
  ], [colors.primary]);
  // janela estreita (a barra lateral já come 240 px): tira colunas de menos importância para a tabela caber sem rolar para o lado
  // (medido: cada coluna ocupa o mínimo + ~18 px de respiro; 6 colunas cabem em 1024 px, 7 em 1140 px e as 8 em 1260 px)
  const shownColumns = useMemo(() => {
    if (winWidth >= 1260) return columns;
    if (winWidth >= 1140) return columns.filter((c) => c.key !== 'seller');
    return columns.filter((c) => c.key !== 'seller' && c.key !== 'payment');
  }, [columns, winWidth]);

  const header = (
    <PageHeader
      title="Vendas"
      subtitle={pf.label}
      rightActions={[{ icon: 'cart-outline', onPress: () => router.push('/(tabs)/sale') }]}
    />
  );

  if (isLoading) {
    return (
      <View style={styles.screen}>
        {header}
        <ScreenLoader message="Carregando vendas..." />
      </View>
    );
  }
  if (isError) {
    return (
      <View style={styles.screen}>
        {header}
        <EmptyState icon="alert-circle-outline" title="Erro ao carregar vendas" description="Verifique sua conexão e tente novamente" />
        <TouchableOpacity onPress={() => refetch()} style={[styles.primaryBtn, { backgroundColor: colors.primary, alignSelf: 'center' }]}>
          <Text style={styles.primaryBtnText}>Tentar de novo</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const chips: { key: StatusFilter; label: string }[] = [
    { key: 'all', label: `Todas (${sales.length})` },
    { key: 'completed', label: `Concluídas (${counts.completed})` },
    { key: 'pending', label: `Pendentes (${counts.pending})` },
    { key: 'refunded', label: `Devolvidas (${counts.refunded})` },
    { key: 'cancelled', label: `Canceladas (${counts.cancelled})` },
  ];

  return (
    <View style={styles.screen}>
      {header}
      {/* rolagem da página inteira (a barra fica na borda da janela; o conteúdo segue na largura padrão) */}
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
        <View style={styles.summaryRow}>
          <View style={styles.summaryCard}>
            <Text style={styles.summaryLabel}>Vendido no período</Text>
            <Text style={[styles.summaryValue, { color: colors.primary }]}>{summary ? formatCurrency(summary.revenue) : waiting}</Text>
            {!!summary && summary.returns_count > 0 && (
              <Text style={styles.sub}>
                já sem {summary.returns_count} {summary.returns_count === 1 ? 'devolução' : 'devoluções'} ({formatCurrency(summary.refunds)})
              </Text>
            )}
          </View>
          <View style={styles.summaryCard}>
            <Text style={styles.summaryLabel}>Vendas</Text>
            <Text style={styles.summaryValue}>{summary ? summary.sales_count : waiting}</Text>
          </View>
          <View style={styles.summaryCard}>
            <Text style={styles.summaryLabel}>Ticket médio</Text>
            <Text style={styles.summaryValue}>{summary ? formatCurrency(summary.average_ticket) : waiting}</Text>
          </View>
        </View>

        <View style={styles.toolbar}>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={DESK.faint} />
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Buscar por número, cliente, vendedor, pagamento ou código da peça"
              placeholderTextColor={DESK.faint}
              style={styles.searchInput}
              autoCorrect={false}
              accessibilityLabel="Buscar venda"
            />
            {search ? (
              <TouchableOpacity onPress={() => setSearch('')} accessibilityLabel="Limpar busca">
                <Ionicons name="close-circle" size={18} color={DESK.faint} />
              </TouchableOpacity>
            ) : null}
          </View>
          <PeriodFilter {...pf.filterProps} />
          <TouchableOpacity style={[styles.primaryBtn, { backgroundColor: colors.primary }]} onPress={() => router.push('/(tabs)/sale')}>
            <Ionicons name="add" size={18} color={Colors.light.white} />
            <Text style={styles.primaryBtnText}>Nova venda</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.chips}>
          {chips.map((c) => (
            <TouchableOpacity key={c.key} onPress={() => setStatus(c.key)} style={[styles.chip, status === c.key && styles.chipOn]}>
              <Text style={[styles.chipText, status === c.key && styles.chipTextOn]}>{c.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <DataTable
          columns={shownColumns}
          rows={rows}
          rowKey={(s) => s.id}
          onRowPress={(s) => router.push(`/sales/${s.id}`)}
          defaultSort={{ key: 'date', dir: 'desc' }}
          resetKey={`${search}|${status}|${pf.key}`}
          emptyTitle="Nenhuma venda encontrada"
          emptyHint="Mude o período ou limpe os filtros."
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: DESK.screen },
  // no PC largo as colunas espalhavam por 1.800 px: tabela na largura padrão do PC, centralizada
  scroll: { flex: 1 },
  body: { flexGrow: 1, padding: 20, gap: 12, width: '100%', maxWidth: 1200, alignSelf: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summaryRow: { flexDirection: 'row', gap: 12 },
  summaryCard: { flex: 1, backgroundColor: Colors.light.white, borderRadius: 12, borderWidth: 1, borderColor: LINE, padding: 14, gap: 4 },
  summaryLabel: { fontSize: 12, color: MUTED, fontWeight: '600' },
  summaryValue: { fontSize: 22, fontWeight: '800', color: INK },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: LINE, backgroundColor: Colors.light.white },
  searchInput: { flex: 1, minWidth: 0, fontSize: 14, color: INK, outlineStyle: 'none' } as any,
  primaryBtn: { height: 44, paddingHorizontal: 16, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  primaryBtnText: { color: Colors.light.white, fontSize: 14, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { height: 32, paddingHorizontal: 12, borderRadius: 999, borderWidth: 1, borderColor: DESK.border, backgroundColor: Colors.light.white, justifyContent: 'center' },
  chipOn: { backgroundColor: INK, borderColor: INK },
  chipText: { fontSize: 13, fontWeight: '600', color: INK },
  chipTextOn: { color: Colors.light.white },
  number: { fontSize: 13, fontWeight: '700', color: INK },
  cellText: { fontSize: 14, color: INK },
  muted: { color: MUTED },
  sub: { fontSize: 12, color: MUTED },
  total: { fontSize: 14, fontWeight: '700' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: '700' },
});
