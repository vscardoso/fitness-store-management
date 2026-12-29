import { useState, useCallback } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  RefreshControl,
  TouchableOpacity,
  Text,
  TextInput,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
  withSpring,
  Easing,
} from 'react-native-reanimated';
import { useQuery } from '@tanstack/react-query';
import { useAuthStore } from '@/store/authStore';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAuth } from '@/hooks/useAuth';
import EmptyState from '@/components/ui/EmptyState';
import FAB from '@/components/FAB';
import PageHeader from '@/components/layout/PageHeader';
import { getAllCustomers } from '@/services/customerService';
import { customerMatches } from '@/utils/customerMatch';
import { formatPhone } from '@/utils/format';
import { plural } from '@/utils/plural';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import type { Customer } from '@/types';
import { useDesktopContentStyle, useListGrid } from '@/hooks/useLayout';
import ScreenLoader from '@/components/ui/ScreenLoader';

export default function CustomersScreen() {
  // no PC a lista vira grade de cartões (no celular continua uma coluna)
  const listGrid = useListGrid(200, 12, 8);
  const desktopColumn = useDesktopContentStyle();
  const router = useRouter();
  const { user } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const brandingColors = useBrandingColors();

  // ── Animação de entrada ──
  const headerOpacity  = useSharedValue(0);
  const headerScale    = useSharedValue(0.94);
  const contentOpacity = useSharedValue(0);
  const contentTransY  = useSharedValue(24);

  const {
    data: customers,
    isLoading,
    isError,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: ['customers'],
    queryFn: () => getAllCustomers(),
    enabled: isAuthenticated,
    retry: false,
  });

  useFocusEffect(
    useCallback(() => {
      if (isAuthenticated) refetch();

      headerOpacity.value  = 0;
      headerScale.value    = 0.94;
      contentOpacity.value = 0;
      contentTransY.value  = 24;

      headerOpacity.value = withTiming(1, { duration: 380, easing: Easing.out(Easing.quad) });
      headerScale.value   = withSpring(1, { damping: 16, stiffness: 200 });
      const t = setTimeout(() => {
        contentOpacity.value = withTiming(1, { duration: 340 });
        contentTransY.value  = withSpring(0, { damping: 18, stiffness: 200 });
      }, 140);
      return () => clearTimeout(t);
    }, [isAuthenticated, refetch])
  );

  const headerAnimStyle  = useAnimatedStyle(() => ({
    opacity: headerOpacity.value,
    transform: [{ scale: headerScale.value }],
  }));
  const contentAnimStyle = useAnimatedStyle(() => ({
    opacity: contentOpacity.value,
    transform: [{ translateY: contentTransY.value }],
  }));

  // ── Filtros ──
  // O servidor só devolve cliente ativa (a excluída sai da lista): sem filtro de situação, que mostrava "Inativos 0" sempre
  const filteredCustomers = customers?.filter((customer: Customer) => customerMatches(customer, searchQuery));
  const totalCount    = customers?.length || 0;
  const customerCount = filteredCustomers?.length || 0;

  // ── Item de cliente ──
  const renderCustomer = ({ item }: { item: Customer }) => (
    <TouchableOpacity
      style={[styles.cardWrapper, listGrid.cols > 2 && { width: Math.floor(listGrid.inner / listGrid.cols) - 12 }]}
      onPress={() => router.push(`/customers/${item.id}`)}
      activeOpacity={0.7}
    >
      <View style={styles.card}>
        {/* Avatar */}
        <View style={[styles.avatarContainer, { backgroundColor: brandingColors.primary + '15' }]}>
          <Ionicons name="person" size={24} color={brandingColors.primary} />
        </View>

        {/* Nome */}
        <Text style={styles.customerName} numberOfLines={2}>{item.full_name}</Text>

        {/* Email */}
        {item.email ? (
          <Text style={styles.customerEmail} numberOfLines={1}>{item.email}</Text>
        ) : null}

        {/* Telefone */}
        {item.phone ? (
          <View style={styles.infoRow}>
            <Ionicons name="call-outline" size={13} color={Colors.light.textSecondary} />
            <Text style={styles.infoText} numberOfLines={1}>{formatPhone(item.phone)}</Text>
          </View>
        ) : null}

        {/* Status */}
        <View style={styles.statusBadge}>
          <View style={[styles.statusDot, item.is_active ? styles.statusDotActive : styles.statusDotInactive]} />
          <Text style={[styles.statusText, item.is_active ? styles.statusTextActive : styles.statusTextInactive]}>
            {item.is_active ? 'Ativo' : 'Inativo'}
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>

      {/* ── Header animado ── */}
      <Animated.View style={headerAnimStyle}>
        <PageHeader showBackButton hideBackOnDesktop backFallback="/(tabs)/more"
          title="Clientes"
          subtitle={searchQuery.trim() ? `${customerCount} de ${plural(totalCount, 'cliente', 'clientes')}` : plural(totalCount, 'cliente', 'clientes')}
          rightActions={[
            { icon: 'person-outline', onPress: () => router.push('/(tabs)/more') },
          ]}
        />
      </Animated.View>
      {/* notebook: corpo da tela numa coluna central (no celular é só uma View com flex 1) */}
      <View style={[{ flex: 1 }, desktopColumn]}>

      {/* ── Conteúdo animado ── */}
      <Animated.View style={[{ flex: 1 }, contentAnimStyle]}>

        {isLoading && !isRefetching ? (
          <ScreenLoader message="Carregando clientes..." />
        ) : isError ? (
          <EmptyState
            icon="alert-circle-outline"
            title="Erro ao carregar clientes"
            description="Verifique sua conexão e tente novamente"
          />
        ) : (
          <>
            {/* Busca */}
            <View style={styles.searchRow}>
              <Ionicons name="search-outline" size={18} color={Colors.light.textTertiary} style={{ flexShrink: 0 }} />
              <TextInput
                style={styles.searchInput}
                placeholder="Buscar por nome, email, telefone..."
                placeholderTextColor={Colors.light.textTertiary}
                value={searchQuery}
                onChangeText={setSearchQuery}
                autoCorrect={false}
                returnKeyType="search"
              />
              {searchQuery.length > 0 && (
                <TouchableOpacity
                  onPress={() => setSearchQuery('')}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Ionicons name="close-circle" size={18} color={Colors.light.textTertiary} />
                </TouchableOpacity>
              )}
            </View>

            {/* Lista */}
            <FlatList
              key={listGrid.listKey}
          style={listGrid.bleedStyle}
              onLayout={(listGrid.listProps as { onLayout?: (e: any) => void }).onLayout}
              data={filteredCustomers}
              renderItem={renderCustomer}
              keyExtractor={(item) => item.id.toString()}
              numColumns={listGrid.listKey ? Math.max(2, listGrid.cols) : 2}
              contentContainerStyle={[styles.listContent, listGrid.gutter ? { paddingHorizontal: listGrid.gutter } : undefined]}
              columnWrapperStyle={styles.columnWrapper}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              refreshControl={
                <RefreshControl
                  refreshing={isRefetching}
                  onRefresh={refetch}
                  colors={[brandingColors.primary]}
                />
              }
              ListEmptyComponent={
                <EmptyState
                  icon="people-outline"
                  title={searchQuery ? 'Nenhum cliente encontrado' : 'Nenhum cliente cadastrado'}
                  description={searchQuery ? 'Tente outro termo de busca' : 'Toque no botão + para adicionar'}
                />
              }
            />
          </>
        )}
      </Animated.View>

      {/* FAB */}
      <FAB directRoute="/customers/add" />
      </View>
    </View>
  );
}

// ─── Estilos ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },


  // ── Stats ──

  // ── Busca ──
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: theme.spacing.md,
    marginVertical: theme.spacing.sm,
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing.sm,
    minHeight: 44,
    gap: theme.spacing.sm,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  searchInput: {
    flex: 1,
    fontSize: theme.fontSize.base,
    color: Colors.light.text,
    paddingVertical: 0,
  },

  // ── Filtros ──

  // ── Lista ──
  listContent: {
    paddingTop: theme.spacing.xs,
    paddingBottom: theme.spacing.xxl,
  },
  columnWrapper: {
    justifyContent: 'flex-start',
    paddingHorizontal: theme.spacing.sm,
  },

  // ── Card ──
  cardWrapper: {
    width: '47%',
    marginHorizontal: 6,
    marginBottom: theme.spacing.sm,
  },
  card: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.sm,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.light.border,
    ...theme.shadows.sm,
  },
  avatarContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  customerName: {
    fontSize: theme.fontSize.sm,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: theme.spacing.xs,
    color: Colors.light.text,
  },
  customerEmail: {
    color: Colors.light.textSecondary,
    fontSize: theme.fontSize.xxs,
    textAlign: 'center',
    marginBottom: theme.spacing.xs,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.spacing.xs,
    width: '100%',
    gap: 4,
  },
  infoText: {
    color: Colors.light.textSecondary,
    fontSize: theme.fontSize.xxs,
    flex: 1,
    minWidth: 0,
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: theme.spacing.xs,
    gap: 4,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusDotActive: {
    backgroundColor: Colors.light.success,
  },
  statusDotInactive: {
    backgroundColor: Colors.light.error,
  },
  statusText: {
    fontSize: theme.fontSize.xxs,
    color: Colors.light.textSecondary,
  },
  statusTextActive: {
    color: Colors.light.success,
    fontWeight: '600',
  },
  statusTextInactive: {
    color: Colors.light.error,
    fontWeight: '600',
  },
});
