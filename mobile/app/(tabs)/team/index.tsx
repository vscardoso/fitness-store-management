/**
 * Team Management Screen
 * Lista e gerencia membros da equipe (usuários da loja)
 */

import { useState, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  FlatList,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import { Text, Card, Searchbar, Chip } from 'react-native-paper';
import { useRouter, useFocusEffect } from 'expo-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAuth } from '@/hooks/useAuth';
import { Colors, theme } from '@/constants/Colors';
import { phoneMask } from '@/utils/masks';
import { canOpen } from '@/utils/routeAccess';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import EmptyState from '@/components/ui/EmptyState';
import FAB from '@/components/FAB';
import PageHeader from '@/components/layout/PageHeader';
import {
  getTeamMembers,
  deactivateTeamMember,
  activateTeamMember,
  getRoleLabel,
  getRoleColor,
} from '@/services/teamService';
import { UserRole, type TeamMember } from '@/types';
import { useBrandingColors } from '@/store/brandingStore';
import { useListGrid } from '@/hooks/useLayout';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import { parseApiError } from '@/utils/apiError';

type DialogState = {
  visible: boolean;
  type: 'danger' | 'warning' | 'info' | 'success';
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
};
const DIALOG_HIDDEN: DialogState = { visible: false, type: 'info', title: '', message: '' };

export default function TeamScreen() {
  const desktopColumn = useDesktopContentStyle();
  // no PC a lista vira grade de cartões (no celular continua uma coluna)
  const listGrid = useListGrid(340, 12, 16);
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const router = useRouter();
  const { user } = useAuth();
  const canManage = canOpen(user?.role, '/team/1');   // gerente consulta a equipe; abrir, mudar e reativar é do administrador
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<DialogState>(DIALOG_HIDDEN);

  // Query: Lista de membros
  const {
    data: teamData,
    isLoading,
    isError,
    refetch,
    isRefetching,
  } = useQuery({
    queryKey: ['team-members', showInactive],
    queryFn: () => getTeamMembers({ include_inactive: showInactive }),
  });

  // Mutation: Desativar membro
  const deactivateMutation = useMutation({
    mutationFn: deactivateTeamMember,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-members'] });
      setDialog({ visible: true, type: 'success', title: 'Sucesso', message: 'Membro desativado com sucesso', confirmText: 'OK', onConfirm: () => setDialog(DIALOG_HIDDEN) });
    },
    onError: (error: any) => {
      setDialog({ visible: true, type: 'danger', title: 'Erro', message: parseApiError(error), confirmText: 'OK', onConfirm: () => setDialog(DIALOG_HIDDEN) });
    },
  });

  // Mutation: Ativar membro
  const activateMutation = useMutation({
    mutationFn: activateTeamMember,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-members'] });
      setDialog({ visible: true, type: 'success', title: 'Sucesso', message: 'Membro reativado com sucesso', confirmText: 'OK', onConfirm: () => setDialog(DIALOG_HIDDEN) });
    },
    onError: (error: any) => {
      setDialog({ visible: true, type: 'danger', title: 'Erro', message: parseApiError(error), confirmText: 'OK', onConfirm: () => setDialog(DIALOG_HIDDEN) });
    },
  });

  // Auto-refresh no foco
  useFocusEffect(
    useCallback(() => {
      refetch();
    }, [refetch])
  );

  // Filtrar por busca
  const filteredMembers = teamData?.items?.filter((member) => {
    const search = searchQuery.toLowerCase();
    return (
      member.full_name.toLowerCase().includes(search) ||
      member.email.toLowerCase().includes(search) ||
      member.phone?.includes(search)
    );
  });

  // Confirmar desativação
  const handleDeactivate = (member: TeamMember) => {
    setDialog({
      visible: true,
      type: 'danger',
      title: 'Desativar Membro',
      message: `Tem certeza que deseja desativar ${member.full_name}? Ele não poderá mais acessar o sistema.`,
      confirmText: 'Desativar',
      cancelText: 'Cancelar',
      onConfirm: () => { setDialog(DIALOG_HIDDEN); deactivateMutation.mutate(member.id); },
      onCancel: () => setDialog(DIALOG_HIDDEN),
    });
  };

  // Confirmar reativação
  const handleActivate = (member: TeamMember) => {
    setDialog({
      visible: true,
      type: 'warning',
      title: 'Reativar Membro',
      message: `Deseja reativar ${member.full_name}?`,
      confirmText: 'Reativar',
      cancelText: 'Cancelar',
      onConfirm: () => { setDialog(DIALOG_HIDDEN); activateMutation.mutate(member.id); },
      onCancel: () => setDialog(DIALOG_HIDDEN),
    });
  };

  // Renderizar card de membro
  const renderMember = ({ item }: { item: TeamMember }) => {
    const isCurrentUser = item.id === user?.id;
    const roleColor = getRoleColor(item.role as UserRole);

    return (
      <TouchableOpacity
        onPress={() => router.push(`/team/${item.id}`)}
        disabled={!canManage}
        activeOpacity={0.7}
        style={styles.cardWrapper}
      >
        <Card style={[styles.memberCard, !item.is_active && styles.inactiveCard]}>
          <Card.Content style={styles.memberContent}>
            {/* Avatar */}
            <View style={[styles.avatarContainer, { backgroundColor: roleColor + '20' }]}>
              <Text style={[styles.avatarText, { color: roleColor }]}>
                {item.full_name.charAt(0).toUpperCase()}
              </Text>
            </View>

            {/* Info */}
            <View style={styles.memberInfo}>
              <View style={styles.nameRow}>
                <Text style={styles.memberName}>{item.full_name}</Text>
                {isCurrentUser && (
                  <View style={[styles.youBadge, { backgroundColor: brandingColors.primary + '20' }]}>
                    <Text style={[styles.youBadgeText, { color: brandingColors.primary }]}>Você</Text>
                  </View>
                )}
              </View>
              <Text style={styles.memberEmail}>{item.email}</Text>
              {item.phone && (
                <Text style={styles.memberPhone}>{phoneMask(item.phone)}</Text>
              )}

              {/* Role badge */}
              <View style={[styles.roleBadge, { backgroundColor: roleColor + '15' }]}>
                <Text style={[styles.roleText, { color: roleColor }]}>
                  {getRoleLabel(item.role as UserRole)}
                </Text>
              </View>
            </View>

            {/* Status / Actions */}
            <View style={styles.memberActions}>
              {!canManage ? null : !item.is_active ? (
                <TouchableOpacity
                  style={styles.activateButton}
                  onPress={() => handleActivate(item)}
                >
                  <Ionicons name="checkmark-circle" size={24} color={Colors.light.success} />
                </TouchableOpacity>
              ) : !isCurrentUser ? (
                <TouchableOpacity
                  style={styles.menuButton}
                  onPress={() => router.push(`/team/${item.id}`)}
                >
                  <Ionicons name="chevron-forward" size={24} color={Colors.light.textTertiary} />
                </TouchableOpacity>
              ) : null}
            </View>
          </Card.Content>
        </Card>
      </TouchableOpacity>
    );
  };

  const memberCount = filteredMembers?.length || 0;

  return (
    <View style={styles.container}>
      {/* Header */}
      <PageHeader
        title="Equipe"
        subtitle={`${memberCount} ${memberCount === 1 ? 'membro' : 'membros'}`}
        showBackButton
      />
      {/* notebook: corpo da tela numa coluna central (no celular é só uma View com flex 1) */}
      <View style={[{ flex: 1 }, desktopColumn]}>

      {/* Search */}
      <Searchbar
        placeholder="Buscar por nome, email..."
        onChangeText={setSearchQuery}
        value={searchQuery}
        style={styles.searchbar}
      />

      {/* Filters */}
      <View style={styles.filters}>
        <Chip
          selected={!showInactive}
          onPress={() => setShowInactive(false)}
          style={styles.chip}
        >
          Ativos
        </Chip>
        <Chip
          selected={showInactive}
          onPress={() => setShowInactive(true)}
          style={styles.chip}
        >
          Todos
        </Chip>
      </View>

      {/* List */}
      <FlatList
          key={listGrid.listKey}
          style={listGrid.bleedStyle}
          {...listGrid.listProps}
        data={filteredMembers}
        renderItem={listGrid.wrap(renderMember)}
        keyExtractor={(item) => item.id.toString()}
        contentContainerStyle={[styles.listContent, listGrid.bleedContent]}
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
            title={searchQuery ? 'Nenhum membro encontrado' : 'Nenhum membro'}
            description={
              searchQuery
                ? 'Tente buscar por outro termo'
                : 'Adicione membros à sua equipe'
            }
          />
        }
      />

      {/* FAB: Adicionar membro */}
      <FAB directRoute="/team/add" bottom={90} />

      <ConfirmDialog
        visible={dialog.visible}
        type={dialog.type}
        title={dialog.title}
        message={dialog.message}
        confirmText={dialog.confirmText}
        cancelText={dialog.cancelText}
        onConfirm={dialog.onConfirm ?? (() => setDialog(DIALOG_HIDDEN))}
        onCancel={dialog.onCancel ?? (() => setDialog(DIALOG_HIDDEN))}
      />
      </View>
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  searchbar: {
    marginHorizontal: theme.spacing.md,
    marginTop: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    elevation: 0,
    backgroundColor: Colors.light.card,
  },
  filters: {
    flexDirection: 'row',
    paddingHorizontal: theme.spacing.md,
    gap: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  chip: {
    backgroundColor: Colors.light.card,
  },
  listContent: {
    paddingHorizontal: theme.spacing.md,
    paddingBottom: 100,
  },
  cardWrapper: {
    marginBottom: theme.spacing.sm,
  },
  memberCard: {
    borderRadius: theme.borderRadius.lg,
    elevation: 2,
    backgroundColor: Colors.light.card,
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  inactiveCard: {
    opacity: 0.6,
  },
  memberContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: theme.spacing.xs,
  },
  avatarContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: theme.spacing.sm,
  },
  avatarText: {
    fontSize: 20,
    fontWeight: '600',
  },
  memberInfo: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.spacing.xs,
  },
  memberName: {
    fontSize: theme.fontSize.base,
    fontWeight: '600',
    color: Colors.light.text,
  },
  youBadge: {
    backgroundColor: brand + '20',
    paddingHorizontal: theme.spacing.xs,
    paddingVertical: 2,
    borderRadius: theme.borderRadius.md,
  },
  youBadgeText: {
    fontSize: theme.fontSize.xxs,
    fontWeight: '600',
    color: brand,
  },
  memberEmail: {
    fontSize: theme.fontSize.sm,
    color: Colors.light.textSecondary,
    marginTop: 2,
  },
  memberPhone: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textTertiary,
    marginTop: 2,
  },
  roleBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: theme.spacing.xs + 2,
    paddingVertical: theme.spacing.xxs,
    borderRadius: theme.borderRadius.lg,
    marginTop: theme.spacing.xs,
  },
  roleText: {
    fontSize: theme.fontSize.xs,
    fontWeight: '600',
  },
  memberActions: {
    marginLeft: theme.spacing.xs,
  },
  activateButton: {
    padding: theme.spacing.xs,
  },
  menuButton: {
    padding: theme.spacing.xs,
  },
});
