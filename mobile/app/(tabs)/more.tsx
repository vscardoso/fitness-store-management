import { useUnreadCount } from '@/hooks/useNotificationInbox';
import { useEffect, useState } from 'react';
import { disableWebPush, enableWebPush, getWebPushState, type WebPushState } from '@/services/webPush';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  RefreshControl,
  TouchableOpacity,
} from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'expo-router';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import PageHeader from '@/components/layout/PageHeader';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useWhatsappUnread } from '@/hooks/useWhatsappUnread';
import { isAdminRole, isManagerRole, normalizeRole } from '@/utils/roles';
import { canOpen } from '@/utils/routeAccess';
import { FEATURES, temPagamentoIntegrado } from '@/constants/features';

interface MenuItemProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
  onPress: () => void;
  badge?: string | number;
  iconColor?: string;
  iconBg?: string;
}

function MenuItem({ icon, title, subtitle, onPress, badge, iconColor, iconBg }: MenuItemProps) {
  const brandingColors = useBrandingColors();
  return (
    <TouchableOpacity
      style={styles.menuItem}
      onPress={onPress}
      activeOpacity={0.7}
    >
      <View style={[styles.menuIconContainer, { backgroundColor: iconBg || Colors.light.backgroundSecondary }]}>
        <Ionicons name={icon} size={22} color={iconColor || brandingColors.primary} />
      </View>
      <View style={styles.menuItemContent}>
        <Text style={styles.menuItemTitle}>{title}</Text>
        {subtitle && <Text style={styles.menuItemSubtitle}>{subtitle}</Text>}
      </View>
      {badge && (
        <View style={styles.menuBadge}>
          <Text style={styles.menuBadgeText}>{badge}</Text>
        </View>
      )}
      <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />
    </TouchableOpacity>
  );
}

const PUSH_TEXT: Record<WebPushState, string> = {
  on: 'Ligadas: venda nova, mensagem no WhatsApp e condicional. Toque para desligar',
  off: 'Toque para receber venda nova, mensagem no WhatsApp e condicional',
  'needs-install': 'Instale o app na tela de início para receber',
  denied: 'Bloqueadas no aparelho: libere nos Ajustes do celular',
  'server-off': 'Ainda não disponíveis',
  unsupported: '',
};

/** Por que não dá para ligar agora, e o que fazer (o toque sempre responde algo, nunca fica parado). */
const PUSH_HELP: Partial<Record<WebPushState, { title: string; message: string }>> = {
  'needs-install': {
    title: 'Abra pelo ícone do app',
    message: 'No iPhone, as notificações só funcionam com o app instalado. No Safari, toque em Compartilhar e em "Adicionar à Tela de Início"; depois abra o Provador pelo ícone e toque aqui de novo.',
  },
  denied: {
    title: 'Notificações bloqueadas',
    message: 'O celular está bloqueando as notificações do Provador. No iPhone: Ajustes > Notificações > Provador > Permitir Notificações. Depois volte e toque aqui de novo.',
  },
  'server-off': {
    title: 'Ainda não disponíveis',
    message: 'O servidor ainda não está enviando notificações. Tente de novo em alguns minutos.',
  },
};

/** Notificações do app instalado (Web Push): liga e desliga neste aparelho. Só no app web. */
function WebPushItem() {
  const [state, setState] = useState<WebPushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState<{ title: string; message: string } | null>(null);
  useEffect(() => {
    getWebPushState().then(setState).catch(() => setState('unsupported'));
  }, []);
  if (!state || state === 'unsupported') return null;
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // confere de novo na hora: o Menu pode ter aberto antes de as notificações ficarem disponíveis
      const now = await getWebPushState().catch(() => state);
      let next: WebPushState = now;
      if (now === 'on') next = await disableWebPush();
      else if (now === 'off') next = await enableWebPush();
      setState(next);
      if (next !== 'on' && next !== 'off' && PUSH_HELP[next]) setHelp(PUSH_HELP[next]!);
      else if (now === 'off' && next === 'off') {
        setHelp({ title: 'Permissão não concedida', message: 'Para receber, toque aqui de novo e escolha "Permitir" quando o celular perguntar.' });
      }
    } catch (e: any) {
      setState(await getWebPushState().catch(() => 'off' as WebPushState));
      setHelp({ title: 'Não foi possível ligar', message: `O celular recusou a inscrição (${e?.message || 'erro desconhecido'}). Feche o app, abra de novo pelo ícone e tente outra vez.` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <MenuItem
        icon={state === 'on' ? 'notifications' : 'notifications-off-outline'}
        title={busy ? 'Notificações no celular…' : 'Notificações no celular'}
        subtitle={PUSH_TEXT[state]}
        onPress={toggle}
        iconColor={state === 'on' ? '#16A34A' : '#64748B'}
        iconBg={state === 'on' ? '#DCFCE7' : '#F1F5F9'}
      />
      <ConfirmDialog
        visible={!!help}
        type="info"
        icon="notifications-outline"
        title={help?.title ?? ''}
        message={help?.message ?? ''}
        confirmText="Entendi"
        cancelText=""
        onConfirm={() => setHelp(null)}
        onCancel={() => setHelp(null)}
      />
    </>
  );
}

export default function MoreScreen() {
  const { user, logout } = useAuth();
  // Caixa e vendedor não têm acesso a custos, despesas e relatórios (a API devolve 403); o menu some para eles
  const isManager = isManagerRole(user?.role);
  // o menu não oferece tela que a pessoa não pode abrir (mesmo mapa da própria tela)
  const can = (route: string) => canOpen(user?.role, route);
  const router = useRouter();
  const brandingColors = useBrandingColors();
  const { data: unreadAlerts = 0 } = useUnreadCount();
  const { data: waUnread = 0 } = useWhatsappUnread(normalizeRole(user?.role) !== 'cashier');
  const [refreshing, setRefreshing] = useState(false);
  const [showLogoutDialog, setShowLogoutDialog] = useState(false);
  const [showDevDialog, setShowDevDialog] = useState(false);
  const [devDialogTitle, setDevDialogTitle] = useState('');

  const onRefresh = async () => {
    setRefreshing(true);
    await new Promise(resolve => setTimeout(resolve, 1000));
    setRefreshing(false);
  };

  const handleLogout = () => setShowLogoutDialog(true);

  const showDev = (title: string) => {
    setDevDialogTitle(title);
    setShowDevDialog(true);
  };

  const getRoleLabel = (role: string) => {
    const roles: Record<string, string> = {
      ADMIN: 'Administrador', admin: 'Administrador',
      SELLER: 'Vendedor', seller: 'Vendedor',
      MANAGER: 'Gerente', manager: 'Gerente',
      EMPLOYEE: 'Funcionário',
      CASHIER: 'Caixa', cashier: 'Caixa',
    };
    return roles[role] || role;
  };

  return (
    <View style={styles.container}>
      <PageHeader
        title={user?.full_name || 'Perfil'}
        subtitle={getRoleLabel(user?.role || '')}
      />

      <ScrollView
        style={styles.scrollView}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[brandingColors.primary]} />
        }
      >
        {/* Ações Rápidas */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Ações Rápidas</Text>
          <View style={styles.quickActionsGrid}>
            <TouchableOpacity
              style={[styles.quickActionCard, { backgroundColor: Colors.light.success }]}
              onPress={() => router.push('/(tabs)/sale')}
              activeOpacity={0.8}
            >
              <View style={styles.quickActionIcon}>
                <Ionicons name="cart" size={26} color={Colors.light.white} />
              </View>
              <Text style={styles.quickActionTitle}>Nova Venda</Text>
              <Text style={styles.quickActionSubtitle}>Registrar no PDV</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.quickActionCard, { backgroundColor: Colors.light.info }]}
              onPress={() => router.push('/customers/add')}
              activeOpacity={0.8}
            >
              <View style={styles.quickActionIcon}>
                <Ionicons name="person-add" size={26} color={Colors.light.white} />
              </View>
              <Text style={styles.quickActionTitle}>Novo Cliente</Text>
              <Text style={styles.quickActionSubtitle}>Cadastrar</Text>
            </TouchableOpacity>

            {/* Novo Produto e Nova Entrada viraram uma tela só (Receber compra): os dois atalhos levavam ao mesmo lugar */}
            {can('/receber') && <TouchableOpacity
              style={[styles.quickActionCard, { backgroundColor: '#8B5CF6' }]}
              onPress={() => router.push('/receber' as any)}
              activeOpacity={0.8}
              accessibilityRole="button" accessibilityLabel="Receber compra"
            >
              <View style={styles.quickActionIcon}>
                <Ionicons name="download" size={26} color={Colors.light.white} />
              </View>
              <Text style={styles.quickActionTitle}>Receber compra</Text>
              <Text style={styles.quickActionSubtitle}>Peças novas e já cadastradas</Text>
            </TouchableOpacity>}

            <TouchableOpacity
              style={[styles.quickActionCard, { backgroundColor: '#EC4899' }]}
              onPress={() => router.push('/products/consult' as any)}
              activeOpacity={0.8}
              accessibilityRole="button" accessibilityLabel="Consultar peça"
            >
              <View style={styles.quickActionIcon}>
                <Ionicons name="qr-code" size={26} color={Colors.light.white} />
              </View>
              <Text style={styles.quickActionTitle}>Consultar peça</Text>
              <Text style={styles.quickActionSubtitle}>Preço e estoque pela etiqueta</Text>
            </TouchableOpacity>

          </View>
        </View>

        {/* Gestão */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Gestão</Text>
          <View style={styles.menuCard}>
            <MenuItem icon="cube-outline" title="Produtos" subtitle="Catálogo e gerenciamento" onPress={() => router.push('/(tabs)/products')} iconColor={brandingColors.primary} iconBg={brandingColors.primary + '20'} />
            <MenuItem icon="receipt-outline" title="Histórico de vendas" subtitle="Todas as vendas, com filtro e detalhe" onPress={() => router.push('/(tabs)/sales' as any)} iconColor={Colors.light.success} iconBg={Colors.light.successLight} />
            <MenuItem icon="qr-code-outline" title="Consultar Peça" subtitle="Bipe a etiqueta e veja preço e estoque" onPress={() => router.push('/products/consult' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />
            <MenuItem icon="people-outline" title="Clientes" subtitle="Gerenciar clientes e fidelidade" onPress={() => router.push('/(tabs)/customers')} iconColor={Colors.light.info} iconBg={Colors.light.infoLight} />
            {can('/conditional') && <MenuItem icon="swap-horizontal-outline" title="Condicionais" subtitle="Peças que estão com o cliente para experimentar" onPress={() => router.push('/(tabs)/conditional' as any)} iconColor={Colors.light.warning} iconBg={Colors.light.warningLight} />}
            {isManager && FEATURES.receberCompra && <MenuItem icon="download-outline" title="Receber compra" subtitle="Lance a mercadoria que chegou, tudo numa tela" onPress={() => router.push('/receber' as any)} iconColor={brandingColors.primary} iconBg={brandingColors.primary + '14'} />}
            {isManager && <MenuItem icon="layers-outline" title="Entradas" subtitle="Compras e controle de entradas" onPress={() => router.push('/entries')} iconColor="#9333EA" iconBg="#F3E8FF" />}
            {isManager && <MenuItem icon="print-outline" title="Fila de impressão" subtitle="Etiquetas das peças que chegaram, prontas para imprimir" onPress={() => router.push('/etiquetas/fila' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />}
            {isManager && <MenuItem icon="cloud-upload-outline" title="Importar estoque" subtitle="Traga as peças que a loja já tem, por planilha" onPress={() => router.push('/entries/import' as any)} iconColor="#9333EA" iconBg="#F3E8FF" />}
            {isManager && <MenuItem icon="business-outline" title="Fornecedores" subtitle="Catálogo de fornecedores" onPress={() => router.push('/suppliers' as any)} iconColor="#F97316" iconBg="#FFEDD5" />}
            {can('/products/label') && <MenuItem icon="print-outline" title="Estúdio de etiquetas" subtitle="Monte e imprima os adesivos das peças" onPress={() => router.push('/products/label' as any)} iconColor="#DB2777" iconBg={Colors.light.secondaryLight} />}
            <MenuItem icon="pricetags-outline" title="Categorias" subtitle="Organizar produtos por categoria" onPress={() => router.push('/(tabs)/categories')} iconColor="#9333EA" iconBg="#F3E8FF" />
            {isAdminRole(user?.role) && <MenuItem icon="gift-outline" title="Brindes" subtitle="Peças dadas sem cobrança e o custo para a loja" onPress={() => router.push('/gifts' as any)} iconColor="#DB2777" iconBg={Colors.light.secondaryLight} />}
            {can('/inventory') && <MenuItem icon="layers-outline" title="Inventário" subtitle="Dashboard de estoque e alertas" onPress={() => router.push('/(tabs)/inventory')} iconColor={Colors.light.warning} iconBg={Colors.light.warningLight} />}
          </View>
        </View>

        {/* WhatsApp da loja */}
        {normalizeRole(user?.role) !== 'cashier' && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>WhatsApp</Text>
            <View style={styles.menuCard}>
              <MenuItem icon="logo-whatsapp" title="Conversas" subtitle="Responda as clientes no número da loja" onPress={() => router.push('/whatsapp' as any)} badge={waUnread > 0 ? String(waUnread) : undefined} iconColor="#16A34A" iconBg="#DCFCE7" />
              {isAdminRole(user?.role) && (
                <>
                  <MenuItem icon="link-outline" title="Conectar o WhatsApp" subtitle="Usar o número do celular da loja também no Provador" onPress={() => router.push('/settings/whatsapp-connect' as any)} iconColor="#16A34A" iconBg="#DCFCE7" />
                  <MenuItem icon="business-outline" title="Perfil do WhatsApp" subtitle="Recado, descrição, endereço e sites que a cliente vê" onPress={() => router.push('/settings/whatsapp-profile' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />
                  <MenuItem icon="time-outline" title="Horário e ausência" subtitle="Quando a loja atende e o aviso fora do horário" onPress={() => router.push('/settings/whatsapp-hours' as any)} iconColor={Colors.light.warning} iconBg={Colors.light.warningLight} />
                  <MenuItem icon="chatbubble-ellipses-outline" title="Saudação automática" subtitle="Mensagem quando a cliente escreve para a loja" onPress={() => router.push('/settings/whatsapp-greeting' as any)} iconColor="#16A34A" iconBg="#DCFCE7" />
                  <MenuItem icon="storefront-outline" title="Catálogo do WhatsApp" subtitle="Link para a Meta mostrar seus produtos publicados" onPress={() => router.push('/settings/whatsapp-catalog' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />
                  <MenuItem icon="flash-outline" title="Respostas rápidas" subtitle="Textos prontos que se chamam com /" onPress={() => router.push('/settings/whatsapp-quick-replies' as any)} iconColor="#8B5CF6" iconBg={Colors.light.primaryLight} />
                  <MenuItem icon="pricetags-outline" title="Etiquetas" subtitle="Organize e filtre as conversas" onPress={() => router.push('/settings/whatsapp-labels' as any)} iconColor="#EC4899" iconBg={Colors.light.secondaryLight} />
                </>
              )}
            </View>
          </View>
        )}

        {/* Financeiro: o caixa da gaveta faz parte dele (caixa e vendedor só veem o caixa) */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Financeiro</Text>
          <View style={styles.menuCard}>
            {/* só admin: um menu só ("Financeiro") com caixa, contas, crediário, a pagar, retiradas, relatório e fechamento; os outros veem só o caixa e o crediário */}
            {isAdminRole(user?.role)
              ? <MenuItem icon="wallet-outline" title="Financeiro" subtitle="Quanto tenho, o que entra e sai, como foi o mês" onPress={() => router.push('/finance' as any)} iconColor="#0E7490" iconBg="#CFFAFE" />
              : <MenuItem icon="cash-outline" title="Caixa da gaveta" subtitle="Abrir, colocar e retirar dinheiro, fechar" onPress={() => router.push('/cash' as any)} iconColor="#16A34A" iconBg="#DCFCE7" />}
            {!isAdminRole(user?.role) && <MenuItem icon="book-outline" title="Crediário" subtitle="Quem deve, quanto e quando vence; receber" onPress={() => router.push('/finance/receivables' as any)} iconColor={Colors.light.warningDark} iconBg={Colors.light.warningLight} />}
            {!isAdminRole(user?.role) && can('/expenses') && <MenuItem icon="receipt-outline" title="Despesas" subtitle="Lançar e ver os gastos da loja" onPress={() => router.push('/(tabs)/expenses' as any)} iconColor={Colors.light.error} iconBg={Colors.light.errorLight} />}
          </View>
        </View>

        {/* Relatórios */}
        {isManager && (
<View style={styles.section}>
          <Text style={styles.sectionTitle}>Relatórios</Text>
          <View style={styles.menuCard}>
            <MenuItem icon="bar-chart-outline" title="Vendas" subtitle="Relatório de vendas e faturamento" onPress={() => router.push('/reports/sales')} iconColor={Colors.light.success} iconBg={Colors.light.successLight} />
            <MenuItem icon="checkbox-outline" title="Conferência de Estoque" subtitle="Compare o sistema com a contagem das prateleiras" onPress={() => router.push('/reports/stock-check' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />
            <MenuItem icon="document-text-outline" title="Estoque atual em PDF" subtitle="Peças em estoque com entrada, fornecedor e produto" onPress={() => router.push('/reports/stock-chain' as any)} iconColor="#7C3AED" iconBg={Colors.light.primaryLight} />
            <MenuItem icon="time-outline" title="Conferências Salvas" subtitle="Histórico das contagens do estoque, com data" onPress={() => router.push('/reports/stock-counts' as any)} iconColor="#0EA5E9" iconBg="#E0F2FE" />
            <MenuItem icon="layers-outline" title="Lucro por Lote" subtitle="Quanto gastou, vendeu e sobrou em cada compra" onPress={() => router.push('/reports/lots' as any)} iconColor={Colors.light.success} iconBg={Colors.light.successLight} />
            <MenuItem icon="trending-up" title="Produtos Mais Vendidos" subtitle="Ranking e análise de performance" onPress={() => router.push('/reports/top-products')} iconColor="#EC4899" iconBg={Colors.light.secondaryLight} />
            <MenuItem icon="calendar-outline" title="Histórico" subtitle="Vendas, entradas e movimentações" onPress={() => router.push('/reports/history')} iconColor="#8B5CF6" iconBg={Colors.light.primaryLight} />
          </View>
        </View>
        )}

        {/* Looks & Wishlist (fase 2: escondido enquanto as chaves em constants/features.ts estiverem falsas) */}
        {isManager && (FEATURES.lookbook || FEATURES.wishlist) && (
<View style={styles.section}>
          <Text style={styles.sectionTitle}>Looks & Wishlist</Text>
          <View style={styles.menuCard}>
            {FEATURES.lookbook && <MenuItem icon="shirt-outline" title="Lookbook" subtitle="Montar e gerenciar looks" onPress={() => router.push('/looks')} iconColor="#EC4899" iconBg={Colors.light.secondaryLight} />}
            {FEATURES.wishlist && <MenuItem icon="heart-outline" title="Demanda Wishlist" subtitle="Produtos mais desejados por clientes" onPress={() => router.push('/(tabs)/demand')} iconColor="#8B5CF6" iconBg={Colors.light.primaryLight} />}
          </View>
        </View>
        )}

        {/* PDV: quem não abre nenhum item não vê o título sozinho com um cartão vazio */}
        {(isAdminRole(user?.role) || temPagamentoIntegrado() || FEATURES.maquininhas) && <View style={styles.section}>
          <Text style={styles.sectionTitle}>PDV</Text>
          <View style={styles.menuCard}>
            {temPagamentoIntegrado() && (
              <MenuItem
                icon="time-outline"
                title="Pagamentos Pendentes"
                subtitle="PIX e maquininha aguardando confirmação"
                onPress={() => router.push('/(tabs)/pdv/' as any)}
                iconColor="#E4851A"
                iconBg="#FEF0E0"
              />
            )}
            {FEATURES.maquininhas && (
              <MenuItem
                icon="hardware-chip-outline"
                title="Terminais"
                subtitle="Gerenciar maquininhas"
                onPress={() => router.push('/(tabs)/pdv/terminals' as any)}
                iconColor="#003DA5"
                iconBg="#E0E9FF"
              />
            )}
            {isAdminRole(user?.role) && FEATURES.pixIntegrado && (
              <MenuItem
                icon="qr-code-outline"
                title="Chave PIX"
                subtitle="QR Code PIX sem integração externa"
                onPress={() => router.push('/settings/pix-key' as any)}
                iconColor={Colors.light.success}
                iconBg={Colors.light.successLight}
              />
            )}
            {isAdminRole(user?.role) && (
              <MenuItem
                icon="time-outline"
                title="Histórico de alterações"
                subtitle="Quem mudou valores, o que mudou e quando"
                onPress={() => router.push('/settings/audit' as any)}
                iconColor="#475569"
                iconBg="#E2E8F0"
              />
            )}
            {isAdminRole(user?.role) && (
              <MenuItem
                icon="star-outline"
                title="Fidelidade"
                subtitle="Pontos que viram desconto, validade e quanto vale cada ponto"
                onPress={() => router.push('/settings/loyalty' as any)}
                iconColor="#D97706"
                iconBg={Colors.light.warningLight}
              />
            )}
            {isAdminRole(user?.role) && (
              <MenuItem
                icon="swap-horizontal-outline"
                title="Prazo de troca e devolução"
                subtitle="Dias que o cliente tem e se a loja devolve dinheiro"
                onPress={() => router.push('/settings/returns' as any)}
                iconColor={Colors.light.warning}
                iconBg={Colors.light.warningLight}
              />
            )}
          </View>
        </View>}

        {/* Configurações */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Configurações</Text>
          <View style={styles.menuCard}>
            {isAdminRole(user?.role) && (
              <MenuItem icon="color-palette-outline" title="Identidade da Loja" subtitle="Cores, logo e personalização" onPress={() => router.push('/settings/branding')} iconColor={brandingColors.primary} iconBg="#E0E7FF" />
            )}
            {can('/team') && (
              <MenuItem icon="people-outline" title="Gerenciar Equipe" subtitle="Usuários e permissões da loja" onPress={() => router.push('/team')} iconColor="#8B5CF6" iconBg={Colors.light.primaryLight} />
            )}
            {isAdminRole(user?.role) && (
              <MenuItem icon="cash-outline" title="Descontos de Pagamento" subtitle="Configure descontos por forma de pagamento" onPress={() => router.push('/settings/payment-discounts')} iconColor={Colors.light.success} iconBg={Colors.light.successLight} />
            )}
            {FEATURES.meuPerfil && <MenuItem icon="person-circle-outline" title="Meu Perfil" subtitle="Dados pessoais e preferências" onPress={() => showDev('Meu Perfil')} iconColor={brandingColors.primary} iconBg={brandingColors.primary + '20'} />}
            <MenuItem icon="notifications-outline" title="Notificações" subtitle="Alertas e lembretes" onPress={() => router.push('/notifications' as any)} badge={unreadAlerts > 0 ? String(unreadAlerts) : undefined} iconColor="#F97316" iconBg="#FFEDD5" />
            <WebPushItem />
            <MenuItem icon="help-circle-outline" title="Ajuda e Tutoriais" subtitle="Aprenda a usar o app" onPress={() => router.push('/help')} iconColor="#06B6D4" iconBg="#CFFAFE" />
          </View>
        </View>

        {/* Botão Sair */}
        <View style={styles.logoutSection}>
          <TouchableOpacity style={styles.logoutButton} onPress={handleLogout} activeOpacity={0.75}>
            <Ionicons name="log-out-outline" size={20} color={Colors.light.error} />
            <Text style={styles.logoutText}>Sair da Conta</Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.version}>Versão 1.0.0 · Provador</Text>
      </ScrollView>

      {/* Dialog de Logout */}
      <ConfirmDialog
        visible={showLogoutDialog}
        title="Sair da conta?"
        message="Tem certeza que deseja sair do aplicativo?"
        confirmText="Sair"
        cancelText="Cancelar"
        type="danger"
        icon="log-out-outline"
        onConfirm={async () => {
          setShowLogoutDialog(false);
          await logout();
          router.replace('/(auth)/login');
        }}
        onCancel={() => setShowLogoutDialog(false)}
      />

      {/* Dialog Em Desenvolvimento */}
      <ConfirmDialog
        visible={showDevDialog}
        title={devDialogTitle}
        message="Esta funcionalidade será implementada em breve!"
        confirmText="OK"
        type="info"
        icon="construct-outline"
        onConfirm={() => setShowDevDialog(false)}
        onCancel={() => setShowDevDialog(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  scrollView: {
    flex: 1,
  },
  section: {
    marginTop: theme.spacing.lg,
    paddingHorizontal: theme.spacing.md,
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: theme.spacing.sm,
  },
  menuCard: {
    backgroundColor: Colors.light.card,
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: Colors.light.border,
    overflow: 'hidden',
    ...theme.shadows.sm,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.sm + 2,
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: 0.5,
    borderBottomColor: Colors.light.border,
  },
  menuIconContainer: {
    width: 44,
    height: 44,
    borderRadius: theme.borderRadius.lg,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: theme.spacing.sm,
    flexShrink: 0,
  },
  menuItemContent: {
    flex: 1,
    minWidth: 0,
  },
  menuItemTitle: {
    fontSize: theme.fontSize.base - 1,
    fontWeight: '800',
    color: Colors.light.text,
    marginBottom: 2,
  },
  menuItemSubtitle: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.textSecondary,
    lineHeight: 16,
  },
  menuOpenTag: {
    borderRadius: theme.borderRadius.full,
    backgroundColor: Colors.light.backgroundSecondary,
    borderWidth: 1,
    borderColor: Colors.light.border,
    paddingHorizontal: theme.spacing.xs + 2,
    paddingVertical: 4,
    marginRight: theme.spacing.xs,
  },
  menuOpenTagText: {
    fontSize: 12,
    fontWeight: '800',
    color: Colors.light.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  menuBadge: {
    backgroundColor: Colors.light.error,
    borderRadius: theme.borderRadius.full,
    minWidth: 22,
    height: 22,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 6,
    marginRight: theme.spacing.sm,
  },
  menuBadgeText: {
    color: Colors.light.white,
    fontSize: theme.fontSize.xxs,
    fontWeight: '700',
  },
  quickActionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
  },
  quickActionCard: {
    flex: 1,
    minWidth: '47%',
    borderRadius: theme.borderRadius.xl,
    padding: theme.spacing.md,
    alignItems: 'center',
    ...theme.shadows.sm,
  },
  quickActionIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  quickActionTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: '700',
    color: Colors.light.white,
    marginBottom: 2,
    textAlign: 'center',
  },
  quickActionSubtitle: {
    fontSize: theme.fontSize.xs,
    color: 'rgba(255,255,255,0.85)',
    textAlign: 'center',
  },
  logoutSection: {
    marginTop: theme.spacing.xl,
    marginBottom: theme.spacing.lg,
    paddingHorizontal: theme.spacing.md,
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    borderWidth: 1.5,
    borderColor: Colors.light.error,
    borderRadius: theme.borderRadius.xl,
    paddingVertical: 14,
  },
  logoutText: {
    fontSize: theme.fontSize.base - 1,
    fontWeight: '700',
    color: Colors.light.error,
  },
  version: {
    textAlign: 'center',
    fontSize: theme.fontSize.xs,
    color: Colors.light.textTertiary,
    marginBottom: theme.spacing.xl,
  },
});
