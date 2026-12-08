/**
 * Lista de envios condicionais (revisão de 04/12/2026 com a skill de UX).
 *
 * - Um filtro só, com a contagem dentro (antes: 3 números no topo + 3 botões que repetiam os mesmos números).
 * - "Abertos" (padrão) mostra primeiro o que pede ação: atrasado, vence hoje, não saiu na hora (utils/conditionalView.ts).
 * - Cada cartão diz a situação em palavras ("Atrasado há 3 dias", "Volta amanhã às 18:00", "Venda parcial").
 * - Busca por nome (sem acento, palavras em qualquer ordem) ou telefone.
 */
import { useState, useCallback, useMemo } from 'react';
import { View, StyleSheet, FlatList, RefreshControl, TouchableOpacity, Text, TextInput, useWindowDimensions } from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import PageHeader from '@/components/layout/PageHeader';
import EmptyState from '@/components/ui/EmptyState';
import FAB from '@/components/FAB';
import { useAuth } from '@/hooks/useAuth';
import { listShipments } from '@/services/conditionalService';
import type { ConditionalShipmentList } from '@/types/conditional';
import { formatCurrency } from '@/utils/format';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useDesktopContentStyle, useListGrid } from '@/hooks/useLayout';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { customerMatches } from '@/utils/customerMatch';
import { isFinal, listBadge, sortShipments, urgency, type Tone } from '@/utils/conditionalView';

type FilterKey = 'open' | 'attention' | 'done' | 'all';

const TONE: Record<Tone, { bg: string; fg: string }> = {
  danger: { bg: Colors.light.errorSoft, fg: Colors.light.errorDark },
  warn: { bg: Colors.light.warningLight, fg: Colors.light.warningDarker },
  info: { bg: Colors.light.infoLight, fg: Colors.light.textStrong },
  ok: { bg: Colors.light.successSoft, fg: Colors.light.successDark },
  muted: { bg: Colors.light.backgroundSecondary, fg: Colors.light.textSecondary },
};

function initials(name?: string | null): string {
  const parts = String(name || '').trim().split(/\s+/).filter((w) => /^\p{L}/u.test(w));   // "Cliente Teste 002" vira CT, não C0
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export default function ConditionalShipmentsScreen() {
  // no PC a lista vira grade de cartões (no celular continua uma coluna)
  const listGrid = useListGrid(340, 12, 16);
  const desktopColumn = useDesktopContentStyle();
  const router = useRouter();
  const { user } = useAuth();
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('open');
  const narrow = useWindowDimensions().width < 360;   // 320 px: letra menor para as 4 opções caberem inteiras

  const { data: shipments, isLoading, isError, refetch, isRefetching } = useQuery({
    queryKey: ['conditional-shipments', 'all'],
    queryFn: () => listShipments({ limit: 1000 }),
    enabled: !!user,
  });

  useFocusEffect(
    useCallback(() => {
      if (user) queryClient.invalidateQueries({ queryKey: ['conditional-shipments'] });
    }, [user, queryClient]),
  );

  const now = new Date();
  const groups = useMemo(() => {
    const all = shipments || [];
    const n = new Date();
    const attention = all.filter((s) => ['late', 'today', 'notsent'].includes(urgency(s, n)));
    return {
      open: all.filter((s) => !isFinal(s.status)),
      attention,
      done: all.filter((s) => isFinal(s.status)),
      all,
    };
  }, [shipments]);

  const visible = useMemo(() => {
    const base = groups[filter].filter((s) =>
      customerMatches({ full_name: s.customer_name, phone: s.customer_phone }, searchQuery));
    return sortShipments(base, new Date());
  }, [groups, filter, searchQuery]);

  const FILTERS: { key: FilterKey; label: string; count: number; danger?: boolean }[] = [
    { key: 'open', label: 'Abertos', count: groups.open.length },
    { key: 'attention', label: 'Atenção', count: groups.attention.length, danger: true },
    { key: 'done', label: 'Finalizados', count: groups.done.length },
    { key: 'all', label: 'Todos', count: groups.all.length },
  ];

  const renderShipmentCard = ({ item }: { item: ConditionalShipmentList }) => {
    const badge = listBadge(item, now);
    const tone = TONE[badge.tone];
    const done = isFinal(item.status);
    const sold = item.status === 'COMPLETED_PARTIAL_SALE' || item.status === 'COMPLETED_FULL_SALE';
    const pieces = `${item.total_items_sent} ${item.total_items_sent === 1 ? 'peça' : 'peças'}`;
    const detail = sold ? `Ficou com ${item.total_items_kept} de ${pieces}` : pieces;
    const value = sold ? item.total_value_kept : item.total_value_sent;
    const late = badge.tone === 'danger';

    return (
      <TouchableOpacity
        onPress={() => router.push(`/(tabs)/conditional/${item.id}`)}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityLabel={`${item.customer_name ?? 'Cliente'}, ${badge.text}, ${detail}, ${formatCurrency(value)}`}
      >
        <View style={[styles.card, late && styles.cardLate]}>
          {!narrow && (   // 320 px: sem as iniciais, para o nome e a situação caberem inteiros
            <View style={[styles.avatar, done && styles.avatarDone]}>
              <Text style={[styles.avatarText, done && styles.avatarTextDone]}>{initials(item.customer_name)}</Text>
            </View>
          )}
          <View style={styles.cardMiddle}>
            <Text style={styles.customerName} numberOfLines={1}>{item.customer_name || `Cliente #${item.customer_id}`}</Text>
            <View style={[styles.badge, { backgroundColor: tone.bg }]}>
              <Text style={[styles.badgeText, { color: tone.fg }]} numberOfLines={1}>{badge.text}</Text>
            </View>
            <Text style={styles.detail} numberOfLines={1}>{detail}</Text>
          </View>
          <View style={styles.cardRight}>
            <Text style={[styles.value, item.status === 'CANCELLED' && styles.valueMuted, sold && styles.valueSold]}>
              {formatCurrency(value)}
            </Text>
            <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const emptyText = searchQuery
    ? { title: 'Ninguém com esse nome', description: 'Tente outro nome ou o telefone.' }
    : filter === 'attention'
      ? { title: 'Nada pedindo atenção', description: 'Nenhum envio atrasado, vencendo hoje ou esperando para sair.' }
      : filter === 'done'
        ? { title: 'Nenhum envio finalizado', description: 'Quando uma cliente devolver ou comprar, o envio aparece aqui.' }
        : { title: 'Nenhum envio aberto', description: 'Monte uma sacola para a cliente provar em casa.' };
  const showEmptyAction = !searchQuery && (filter === 'open' || filter === 'all');

  return (
    <View style={styles.container}>
      <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more"
        title="Condicionais"
        subtitle={groups.attention.length > 0
          ? `${groups.attention.length} ${groups.attention.length === 1 ? 'pede' : 'pedem'} atenção`
          : `${groups.open.length} ${groups.open.length === 1 ? 'envio aberto' : 'envios abertos'}`}
      />
      {/* notebook: corpo da tela numa coluna central (no celular é só uma View com flex 1) */}
      <View style={[{ flex: 1 }, desktopColumn]}>
        <View style={styles.searchbarRow}>
          <Ionicons name="search-outline" size={18} color={Colors.light.textTertiary} style={{ flexShrink: 0 }} />
          <TextInput
            style={styles.searchInput}
            placeholder="Buscar cliente ou telefone"
            placeholderTextColor={Colors.light.textTertiary}
            value={searchQuery}
            onChangeText={setSearchQuery}
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Buscar cliente ou telefone"
          />
          {searchQuery.length > 0 && (
            <TouchableOpacity onPress={() => setSearchQuery('')} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              accessibilityRole="button" accessibilityLabel="Limpar busca">
              <Ionicons name="close-circle" size={18} color={Colors.light.textTertiary} />
            </TouchableOpacity>
          )}
        </View>

        {/* filtro em UMA linha (controle segmentado): número só no "Atenção", e só quando há algo pedindo ação */}
        <View style={styles.segment} accessibilityRole="tablist">
          {FILTERS.map((f) => {
            const on = filter === f.key;
            const alert = f.danger && f.count > 0;
            return (
              <TouchableOpacity
                key={f.key}
                onPress={() => setFilter(f.key)}
                style={[styles.segItem, on && styles.segItemOn]}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${f.label}, ${f.count}`}
                activeOpacity={0.75}
              >
                <Text style={[styles.segText, narrow && styles.segTextNarrow, on && styles.segTextOn]} numberOfLines={1}>{f.label}</Text>
                {alert && (
                  <View style={styles.segBadge}>
                    <Text style={styles.segBadgeText}>{f.count}</Text>
                  </View>
                )}
              </TouchableOpacity>
            );
          })}
        </View>

        {isLoading ? (
          <ScreenLoader message="Carregando envios..." />
        ) : isError ? (
          <EmptyState
            icon="cloud-offline-outline"
            title="Não foi possível carregar os envios"
            description="Confira a internet e tente de novo."
            actionLabel="Tentar de novo"
            onAction={() => { void refetch(); }}
          />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={filter === 'attention' && !searchQuery ? 'checkmark-circle-outline' : 'bag-handle-outline'}
            title={emptyText.title}
            description={emptyText.description}
            actionLabel={showEmptyAction ? 'Novo condicional' : undefined}
            onAction={showEmptyAction ? () => router.push('/(tabs)/conditional/create') : undefined}
          />
        ) : (
          <FlatList
            key={listGrid.listKey}
            style={listGrid.bleedStyle}
            {...listGrid.listProps}
            data={visible}
            renderItem={listGrid.wrap(renderShipmentCard)}
            keyExtractor={(item) => item.id.toString()}
            contentContainerStyle={[styles.listContent, listGrid.bleedContent]}
            showsVerticalScrollIndicator={false}
            refreshControl={
              <RefreshControl refreshing={isRefetching && !isLoading} onRefresh={() => { void refetch(); }}
                colors={[brandingColors.primary]} />
            }
          />
        )}

        {/* lista vazia já tem o botão "Novo condicional" no meio: sem o + redondo repetindo a mesma ação */}
        {!(visible.length === 0 && showEmptyAction) && <FAB directRoute="/(tabs)/conditional/create" />}
      </View>
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },
  searchbarRow: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm,
    marginHorizontal: theme.spacing.md, marginTop: theme.spacing.md, paddingHorizontal: theme.spacing.md,
    minHeight: 48, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
  },
  searchInput: { flex: 1, fontSize: theme.fontSize.md, color: Colors.light.text, paddingVertical: 10 },
  segment: {
    flexDirection: 'row', gap: 2, padding: 3, marginHorizontal: theme.spacing.md, marginTop: theme.spacing.sm,
    marginBottom: theme.spacing.sm, borderRadius: theme.borderRadius.lg, backgroundColor: Colors.light.backgroundSecondary,
  },
  segItem: {
    flexGrow: 1, flexBasis: 'auto', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
    minHeight: 40, paddingHorizontal: 6, borderRadius: theme.borderRadius.md,
  },
  segItemOn: { backgroundColor: Colors.light.card, ...theme.shadows.sm },
  segText: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.medium, color: Colors.light.textSecondary },
  segTextNarrow: { fontSize: theme.fontSize.xs },
  segTextOn: { color: brand, fontWeight: theme.fontWeight.bold },
  segBadge: {
    minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.light.error,
  },
  segBadgeText: { fontSize: theme.fontSize.xs, fontWeight: theme.fontWeight.bold, color: Colors.light.white },
  listContent: { paddingHorizontal: theme.spacing.md, paddingTop: 4, paddingBottom: 120 },
  card: {
    flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, padding: theme.spacing.md,
    marginBottom: theme.spacing.sm, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: Colors.light.border,
    backgroundColor: Colors.light.card, ...theme.shadows.sm,
  },
  cardLate: { borderColor: Colors.light.errorLight, borderLeftWidth: 4, borderLeftColor: Colors.light.error },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: brand + '18' },
  avatarDone: { backgroundColor: Colors.light.backgroundSecondary },
  avatarText: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: brand },
  avatarTextDone: { color: Colors.light.textSecondary },
  cardMiddle: { flex: 1, minWidth: 0, gap: 4 },
  customerName: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  badge: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 3, borderRadius: theme.borderRadius.full, maxWidth: '100%' },
  badgeText: { fontSize: theme.fontSize.xs, fontWeight: theme.fontWeight.bold },
  detail: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary },
  cardRight: { alignItems: 'center', gap: 4, flexDirection: 'row' },
  value: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  valueMuted: { color: Colors.light.textTertiary, textDecorationLine: 'line-through' },
  valueSold: { color: Colors.light.successDark },
});
