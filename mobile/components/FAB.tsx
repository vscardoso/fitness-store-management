import React, { useState } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  Modal,
  Animated,
  useWindowDimensions,
  Pressable,
} from 'react-native';
import { Text } from 'react-native-paper';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useIsDesktop } from '@/hooks/useLayout';
import { useKeyboardState } from '@/hooks/useKeyboardInset';
import { useAuth } from '@/hooks/useAuth';
import { FEATURES } from '@/constants/features';
import { isManagerRole } from '@/utils/roles';
import { canOpen } from '@/utils/routeAccess';
import { quickActionsFor, type QuickActionDef } from '@/utils/quickActions';

type QuickAction = QuickActionDef & { colors: [string, string] };

/**
 * Floating Action Button (FAB) com 3 modos de operação:
 * 1. onPress: Executa ação customizada (ex: abrir modal)
 * 2. directRoute: Navega diretamente para uma rota
 * 3. Sem props: Abre modal com ações rápidas
 * 
 * Prioridade: onPress > directRoute > modal de ações
 */
interface FABProps {
  bottom?: number;        // Distância do bottom (default: 20, acima do tab bar: 90)
  directRoute?: string;   // Navega diretamente para a rota
  onPress?: () => void;   // Executa ação customizada
  /** Texto do botão no notebook (lá ele vira um botão com texto). Sem ele, vem da rota. */
  label?: string;
}

/** Texto do botão no notebook, pela rota de destino. */
const ROUTE_LABELS: Record<string, string> = {
  '/customers/add': 'Novo cliente',
  '/categories/add': 'Nova categoria',
  '/entries/add': 'Nova entrada',
  '/checkout': 'Nova venda',
  '/team/add': 'Novo usuário',
  '/looks/builder': 'Novo look',
  '/(tabs)/conditional/create': 'Novo envio',
  '/products/wizard': 'Novo produto',
  '/receber': 'Receber compra',
};

export default function FAB({ bottom = 20, directRoute, onPress, label }: FABProps) {
  const isDesktop = useIsDesktop();
  // No celular o + some com o teclado aberto: senão fica por cima da lista enquanto a pessoa digita
  const keyboardOpen = useKeyboardState(!isDesktop).open;
  const router = useRouter();
  const brandingColors = useBrandingColors();
  const { width } = useWindowDimensions();
  const [visible, setVisible] = useState(false);
  const [scaleAnim] = useState(new Animated.Value(0));
  const [rotateAnim] = useState(new Animated.Value(0));

  const { user } = useAuth();
  const tones: Record<QuickActionDef['tone'], [string, string]> = {
    success: [Colors.light.success, Colors.light.successDark],
    brand: brandingColors.gradient as [string, string],
    info: [Colors.light.info, brandingColors.primary],
    warning: [Colors.light.warning, Colors.light.warningDark],
  };
  const quickActions: QuickAction[] = quickActionsFor({ manager: isManagerRole(user?.role), receberCompra: FEATURES.receberCompra })
    .map((def) => ({ ...def, colors: tones[def.tone] }));

  const openModal = () => {
    setVisible(true);
    Animated.parallel([
      Animated.spring(scaleAnim, {
        toValue: 1,
        tension: 50,
        friction: 7,
        useNativeDriver: true,
      }),
      Animated.timing(rotateAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const closeModal = () => {
    Animated.parallel([
      Animated.timing(scaleAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(rotateAnim, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start(() => setVisible(false));
  };

  const handleActionPress = (route: string) => {
    closeModal();
    setTimeout(() => {
      router.push(route as any);
    }, 300);
  };

  const rotation = rotateAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '45deg'],
  });

  // modalContent tem width:'100%' + maxWidth:400 — a largura real é o menor
  // dos dois, não a largura bruta da janela (senão em telas largas/web o
  // card calcula uma largura maior que o espaço disponível e quebra a
  // grade em 1 coluna).
  const modalContentWidth = Math.min(width - theme.spacing.lg * 2, 400);
  // floor e -1: com a soma exata (2 cards + espaço = largura interna) qualquer arredondamento do
  // navegador empurra o segundo card para baixo e a grade vira 1 coluna.
  const actionCardWidth = Math.floor((modalContentWidth - theme.spacing.xl * 2 - theme.spacing.md) / 2) - 1;

  // Prioridade: onPress customizado > rota direta > modal de ações
  const handleFABPress = () => {
    if (onPress) {
      onPress();
    } else if (directRoute) {
      // no notebook o checkout vazio só volta ao PDV: abre o PDV direto
      router.push((isDesktop && directRoute === '/checkout' ? '/(tabs)/sale' : directRoute) as any);
    } else {
      openModal();
    }
  };

  // quem não pode abrir a tela de destino não vê o botão (o vendedor abria "Novo produto" e recebia recusa)
  if (!onPress && directRoute && !canOpen(user?.role, directRoute)) return null;

  return (
    <>
      {/* Botão FAB: no notebook vira botão com texto no canto (não há barra de abas embaixo) */}
      {isDesktop ? (
        <TouchableOpacity
          style={[styles.fabDesktop, { shadowColor: brandingColors.primary }]}
          onPress={handleFABPress}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={label || (directRoute && ROUTE_LABELS[directRoute]) || 'Cadastrar'}
        >
          <LinearGradient
            colors={brandingColors.gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.fabDesktopGradient}
          >
            <Ionicons name="add" size={20} color={Colors.light.white} />
            <Text style={styles.fabDesktopText}>
              {label || (directRoute && ROUTE_LABELS[directRoute]) || 'Cadastrar'}
            </Text>
          </LinearGradient>
        </TouchableOpacity>
      ) : keyboardOpen ? null : (
      <TouchableOpacity
        style={[styles.fab, { bottom, shadowColor: brandingColors.primary }]}
        onPress={handleFABPress}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={label || (directRoute && ROUTE_LABELS[directRoute]) || 'Cadastrar'}
      >
        <LinearGradient
          colors={brandingColors.gradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.fabGradient}
        >
          <Animated.View style={{ transform: [{ rotate: rotation }] }}>
            <Ionicons name="add" size={32} color={Colors.light.white} />
          </Animated.View>
        </LinearGradient>
      </TouchableOpacity>
      )}

      {/* Modal de Ações */}
      <Modal
        visible={visible}
        transparent
        animationType="none"
        onRequestClose={closeModal}
        statusBarTranslucent
      >
        <Pressable style={styles.modalOverlay} onPress={closeModal}>
          <Animated.View
            style={[
              styles.modalContent,
              {
                transform: [{ scale: scaleAnim }],
                opacity: scaleAnim,
              },
            ]}
          >
            <Pressable onPress={(e) => e.stopPropagation()}>
              {/* Header */}
              <View style={styles.modalHeader}>
                <View>
                  <Text style={styles.modalTitle}>Ações Rápidas</Text>
                  <Text style={styles.modalSubtitle}>Escolha uma operação</Text>
                </View>
                <TouchableOpacity onPress={closeModal} style={styles.closeButton}>
                  <Ionicons name="close" size={24} color={Colors.light.textSecondary} />
                </TouchableOpacity>
              </View>

              {/* Actions Grid */}
              <View style={styles.actionsGrid}>
                {quickActions.map((action) => (
                  <TouchableOpacity
                    key={action.id}
                    style={[styles.actionCard, { width: actionCardWidth, minHeight: actionCardWidth }]}
                    onPress={() => handleActionPress(action.route)}
                    activeOpacity={0.7}
                  >
                    <LinearGradient
                      colors={action.colors}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.actionGradient}
                    >
                      <View style={styles.actionIconContainer}>
                        <Ionicons name={action.icon as keyof typeof Ionicons.glyphMap} size={32} color={Colors.light.white} />
                      </View>
                      <Text style={styles.actionTitle}>{action.title}</Text>
                      <Text style={styles.actionSubtitle}>{action.subtitle}</Text>
                    </LinearGradient>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Footer */}
              <Text style={styles.modalFooter}>Toque fora para fechar</Text>
            </Pressable>
          </Animated.View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    bottom: 90,
    right: 20,
    width: 64,
    height: 64,
    borderRadius: 32,
    elevation: 8,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    zIndex: 1000,
  },
  fabDesktop: {
    position: 'absolute',
    bottom: 24,
    right: 24,
    borderRadius: 24,
    elevation: 6,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    zIndex: 1000,
    cursor: 'pointer',
  } as any,
  fabDesktopGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 24,
  },
  fabDesktopText: {
    color: Colors.light.white,
    fontSize: 14,
    fontWeight: '600',
  },
  fabGradient: {
    width: '100%',
    height: '100%',
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },

  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.lg,
  },
  modalContent: {
    backgroundColor: Colors.light.white,
    borderRadius: theme.borderRadius.xxl,
    width: '100%',
    maxWidth: 400,
    padding: theme.spacing.xl,
    elevation: 24,
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.3,
    shadowRadius: 16,
  },

  // Header
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: theme.spacing.xl,
  },
  modalTitle: {
    fontSize: theme.fontSize.xxl,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: theme.spacing.xs,
  },
  modalSubtitle: {
    fontSize: theme.fontSize.md,
    color: Colors.light.textSecondary,
  },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: theme.borderRadius.full,
    backgroundColor: Colors.light.backgroundSecondary,
    justifyContent: 'center',
    alignItems: 'center',
  },

  // Actions Grid
  actionsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center', // cartão sozinho na última fileira fica no meio, não encostado na esquerda
    gap: theme.spacing.md,
    marginBottom: theme.spacing.lg,
  },
  // Sem aspectRatio: o cartão tem a altura mínima de um quadrado (minHeight, passado no JSX) mas CRESCE com o
  // texto. Com aspectRatio:1 + overflow:hidden, título ou subtítulo em duas linhas (tela estreita, fonte maior do
  // sistema, texto novo) passava da altura e era cortado. Cartões da mesma fileira ficam com a mesma altura.
  actionCard: {
    borderRadius: theme.borderRadius.xl,
    overflow: 'hidden',
    elevation: 4,
  },
  actionGradient: {
    flexGrow: 1,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
    justifyContent: 'space-between',
  },
  actionIconContainer: {
    width: 48,
    height: 48,
    borderRadius: theme.borderRadius.xl,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionTitle: {
    fontSize: theme.fontSize.md,
    fontWeight: '700',
    color: Colors.light.white,
    marginBottom: 2,
  },
  actionSubtitle: {
    fontSize: theme.fontSize.xs,
    color: Colors.light.white,
    opacity: 0.9,
  },

  // Footer
  modalFooter: {
    textAlign: 'center',
    fontSize: theme.fontSize.sm,
    color: Colors.light.textTertiary,
  },
});
