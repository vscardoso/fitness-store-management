/**
 * PageHeader - Componente de Header Universal
 * 
 * Header consolidado com CSS consistente e espaçamento correto.
 * Pode ser usado em qualquer tipo de tela: lista, formulário, detalhes.
 * 
 * @example
 * // Lista com contador
 * <PageHeader
 *   title="Equipe"
 *   subtitle="15 membros"
 *  
 * />
 * 
 * // Formulário
 * <PageHeader
 *   title="Novo Membro"
 *   subtitle="Adicione um colaborador à sua equipe"
 *   showBackButton
 * />
 * 
 * // Detalhes com ações
 * <PageHeader
 *   title="João Silva"
 *   subtitle="Vendedor"
 *   showBackButton
 *   rightActions={[
 *     { icon: 'pencil', onPress: () => {} },
 *     { icon: 'trash', onPress: () => {} },
 *   ]}
 * />
 */

import { View, StyleSheet, TouchableOpacity, StatusBar, Platform } from 'react-native';
import { Text } from 'react-native-paper';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useIsDesktop } from '@/hooks/useLayout';
import { useCurrentHelp } from '@/components/help/HelpHost';
import { useHelpStore } from '@/store/helpStore';

interface RightAction {
  icon: keyof typeof Ionicons.glyphMap;
  onPress: () => void;
  color?: string;
  variant?: 'default' | 'danger';
  /** Nome lido pelo leitor de tela */
  label?: string;
}

interface PageHeaderProps {
  /** Título principal */
  title: string;
  /** Subtítulo/contador */
  subtitle?: string;
  /** Mostrar botão de voltar */
  showBackButton?: boolean;
  /** Telas de menu: no notebook a barra lateral já leva ao menu, então a seta só aparece no celular. */
  hideBackOnDesktop?: boolean;
  /** Callback customizado para voltar */
  onBack?: () => void;
  /** Para onde o botão voltar leva quando não há tela anterior (app reaberto direto numa tela interna). Padrão: início */
  backFallback?: string;
  /** Elemento visual fixo à esquerda (quando não houver botão voltar) */
  leftVisual?: React.ReactNode;
  /** Ações à direita (máx 4) */
  rightActions?: RightAction[];
  /** Cores do gradiente (padrão: primary → secondary) */
  gradientColors?: [string, string];
  /** Elemento customizado abaixo do título (ex: badges, avatar) */
  children?: React.ReactNode;
  /** false esconde o botão de ajuda "?" (aparece sozinho quando a tela tem ficha em constants/help) */
  showHelp?: boolean;
}

export default function PageHeader({
  title,
  subtitle,
  showBackButton = false,
  hideBackOnDesktop = false,
  onBack,
  backFallback = '/(tabs)',
  leftVisual,
  rightActions = [],
  gradientColors,
  children,
  showHelp = true,
}: PageHeaderProps) {
  const router = useRouter();
  // iPhone instalado (PWA): o efeito de vidro da barra de status cobre o topo; começa o conteúdo abaixo da área segura
  const { top: safeTop } = useSafeAreaInsets();
  const webTopPad = Platform.OS === 'web' ? { paddingTop: Math.max(64, safeTop + 20) } : null;
  const brandingColors = useBrandingColors();
  const resolvedGradient = gradientColors ?? brandingColors.gradient;
  // Notebook: faixa baixa com o título à esquerda (o cabeçalho alto de celular comia 1/5 da tela)
  const isDesktop = useIsDesktop();
  const help = useCurrentHelp();
  const toggleHelp = useHelpStore((s) => s.toggle);
  const helpOpen = useHelpStore((s) => !!help && s.openId === help.id);
  const allActions: RightAction[] = showHelp && help
    ? [...rightActions.slice(0, 3), { icon: 'help-circle-outline', onPress: () => toggleHelp(help.id), label: 'Ajuda desta tela' }]
    : rightActions;

  const handleBack = () => {
    if (onBack) {
      onBack();
    } else if (router.canGoBack()) {
      router.back();
    } else {
      // o app foi fechado e reaberto direto nesta tela: não há histórico para voltar
      router.replace(backFallback as any);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={resolvedGradient[0]} />
      <LinearGradient
        colors={resolvedGradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={isDesktop ? styles.gradientDesktop : [styles.gradient, webTopPad]}
      >
        <View style={styles.content}>
          {/* Linha única: Botão voltar + Título centralizado + Ações */}
          <View style={[styles.topRow, isDesktop && styles.topRowDesktop]}>
            {/* Botão voltar à esquerda */}
            {showBackButton && !(hideBackOnDesktop && isDesktop) ? (
              <TouchableOpacity onPress={handleBack} style={styles.backButton} accessibilityRole="button" accessibilityLabel="Voltar">
                <Ionicons name="arrow-back" size={24} color={Colors.light.white} />
              </TouchableOpacity>
            ) : leftVisual && !isDesktop ? (
              <View style={styles.leftVisualWrap}>{leftVisual}</View>
            ) : isDesktop ? null : (
              <View style={styles.placeholder} />
            )}

            {/* Título e subtítulo centralizados */}
            <View style={[styles.headerInfo, isDesktop && styles.headerInfoDesktop]}>
              <Text style={[styles.title, isDesktop && styles.titleDesktop]}>{title}</Text>
              {!!subtitle && <Text style={[styles.subtitle, isDesktop && styles.subtitleDesktop]}>{subtitle}</Text>}
            </View>

            {/* Ações à direita */}
            {allActions.length > 0 ? (
              <View style={styles.actions}>
                {allActions.slice(0, 4).map((action, index) => (
                  <TouchableOpacity
                    key={index}
                    onPress={action.onPress}
                    style={[
                      styles.actionButton,
                      action.variant === 'danger' && styles.actionButtonDanger,
                      action.label === 'Ajuda desta tela' && helpOpen && styles.actionButtonActive,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={action.label}
                  >
                    <Ionicons
                      name={action.icon}
                      size={20}
                      color={Colors.light.white}
                    />
                  </TouchableOpacity>
                ))}
              </View>
            ) : (
              <View style={styles.placeholder} />
            )}
          </View>

          {/* Elemento customizado (badges, avatar, etc) */}
          {!!children && <View style={[styles.customContent, isDesktop && styles.customContentDesktop]}>{children}</View>}
        </View>
      </LinearGradient>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 0,
  },
  gradient: {
    paddingHorizontal: theme.spacing.md,     // 16
    paddingTop: theme.spacing.xl + 32,       // 64 (StatusBar + espaço)
    paddingBottom: theme.spacing.xl,         // ✅ 32 (respiração adequada)
    borderBottomLeftRadius: theme.borderRadius.xxl, // 24
    borderBottomRightRadius: theme.borderRadius.xxl,
  },
  gradientDesktop: {
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 12,
  },
  topRowDesktop: {
    gap: 12,
  },
  headerInfoDesktop: {
    alignItems: 'flex-start',
    paddingHorizontal: 0,
  },
  titleDesktop: {
    textAlign: 'left',
    paddingHorizontal: 0,
  },
  subtitleDesktop: {
    textAlign: 'left',
    marginTop: 2,
  },
  customContentDesktop: {
    marginTop: 10,
    alignItems: 'flex-start',
  },
  content: {
    // Container do conteúdo
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,                    // Altura mínima para dar mais espaço vertical
  },
  backButton: {
    width: 44,
    minHeight: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholder: {
    width: 44, // Mesmo tamanho do botão voltar para manter centralizado
  },
  leftVisualWrap: {
    width: 44,
    height: 44, // altura-fixa-ok: espaço de 44 px; o logo da Início (65 px) transborda de propósito e com minHeight o cabeçalho cresceria 17 px
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerInfo: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: theme.spacing.sm, // 8
    minHeight: 44,                    // Altura mínima para dar mais espaço
    justifyContent: 'center',         // Centralizar verticalmente
  },
  title: {
    fontSize: theme.fontSize.xl,      // 20 (era 24 - reduzir para detalhes cabem melhor)
    fontWeight: '700',
    color: Colors.light.white,
    textAlign: 'center',
    lineHeight: 24,                   // Proporção melhor
    paddingHorizontal: 4,             // Margem interna para não grudar nas bordas
  },
  subtitle: {
    fontSize: theme.fontSize.sm,     // 14
    color: 'rgba(255, 255, 255, 0.9)',
    textAlign: 'center',
    marginTop: theme.spacing.xs,     // 4
  },
  actions: {
    flexDirection: 'row',
    gap: theme.spacing.sm, // 8
  },
  actionButton: {
    width: 44,
    minHeight: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButtonActive: {
    backgroundColor: 'rgba(255, 255, 255, 0.4)',
  },
  actionButtonDanger: {
    backgroundColor: 'rgba(239, 68, 68, 0.35)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  customContent: {
    marginTop: theme.spacing.md, // 16 (mais espaço entre título e badges)
    alignItems: 'center',
  },
});
