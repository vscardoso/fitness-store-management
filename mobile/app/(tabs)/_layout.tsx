import { Tabs, usePathname, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import { View, StyleSheet, Platform } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from 'react-native-paper';
import { useAuthStore } from '@/store/authStore';
import { rememberReturnTo } from '@/utils/returnToStore';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors, useBrandingStore } from '@/store/brandingStore';
import { useUIStore } from '@/store/uiStore';
import { useIsDesktop } from '@/hooks/useLayout';
import { useNavReady } from '@/hooks/useNavReady';
import { useKeyboardState } from '@/hooks/useKeyboardInset';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { roleScreenLayout } from '@/components/layout/RoleGate';

export default function TabsLayout() {
  const { bottom: safeBottom } = useSafeAreaInsets();
  // No app web instalado (iPhone) a barra de gesto fica por cima: soma a área segura real
  const webBottom = Platform.OS === 'web' ? safeBottom : 0;
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const brandingColors = useBrandingColors();
  const brandingSynced = useBrandingStore((state) => state.synced);
  const brandingHydrating = useBrandingStore((state) => state.isHydrating);
  const initialSyncAttempted = useBrandingStore((state) => state.initialSyncAttempted);
  const fetchBrandingFromServer = useBrandingStore((state) => state.fetchFromServer);
  const triggerDashboardRefresh = useUIStore((s) => s.triggerDashboardRefresh);
  // Notebook: a barra lateral substitui as abas de baixo
  const isDesktop = useIsDesktop();
  // Teclado aberto no celular: a barra de baixo some (senão sobe junto e cobre a lista, como no iPhone instalado)
  const keyboardOpen = useKeyboardState(!isDesktop).open;

  // Voltar pelo gesto do iPhone / botão do navegador: trocar de aba NÃO cria entrada no histórico do navegador
  // (a troca substitui a entrada), então voltar de "Entradas" (aberta pelo Menu) caía no Início. Aqui lembramos de
  // qual aba a pessoa veio e, se o gesto de voltar cair no Início, levamos para essa aba (Menu).
  const pathname = usePathname();
  const prevPath = useRef(pathname);
  const origin = useRef<Record<string, string>>({});
  const popAt = useRef(0);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onPop = () => {
      popAt.current = Date.now();
      const from = prevPath.current;
      setTimeout(() => {
        const back = origin.current[from];
        if (window.location.pathname === '/' && from !== '/' && (back === '/more' || back === '/sale')) {
          router.replace((back === '/more' ? '/(tabs)/more' : '/(tabs)/sale') as any);
        }
      }, 120);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [router]);
  useEffect(() => {
    if (pathname === prevPath.current) return;
    if (Date.now() - popAt.current > 800) origin.current[pathname] = prevPath.current; // navegação normal, não voltar
    prevPath.current = pathname;
  }, [pathname]);

  // Se não autenticado, redirecionar para login. Abriu direto nesta aba sem sessão (aviso, atalho): guarda a aba para voltar a
  // ela depois de entrar. Sair pelo botão Sair não guarda (a sessão estava ativa quando esta tela abriu).
  // navReady: no link aberto direto, navegar antes de o layout raiz montar dava "Ops! Algo deu errado" no lugar do login.
  const navReady = useNavReady();
  const startedSignedOut = useRef(!isAuthenticated);
  useEffect(() => {
    if (isAuthenticated || !navReady) return;
    if (startedSignedOut.current) rememberReturnTo(pathname);
    router.replace('/(auth)/login');
  }, [isAuthenticated, navReady]);

  // Gatilho agressivo: antes da primeira render das tabs, garante tentativa inicial de hidratação.
  useEffect(() => {
    if (isAuthenticated && !brandingSynced && !initialSyncAttempted && !brandingHydrating) {
      fetchBrandingFromServer().catch(() => {});
    }
  }, [isAuthenticated, brandingSynced, initialSyncAttempted, brandingHydrating, fetchBrandingFromServer]);

  if (isAuthenticated && (brandingHydrating || (!brandingSynced && !initialSyncAttempted))) {
    return (
      <ScreenLoader style={{ backgroundColor: Colors.light.white }} />
    );
  }

  return (
    <Tabs
      // Voltar (botão, gesto do iPhone ou Voltar do navegador) leva à ÚLTIMA aba visitada, não à primeira:
      // Menu > Produtos > voltar = Menu (antes caía no Início)
      backBehavior="history"
      screenLayout={roleScreenLayout}
      screenOptions={{
        tabBarActiveTintColor: brandingColors.primary,
        tabBarInactiveTintColor: Colors.light.tabIconDefault,
        tabBarHideOnKeyboard: true,
        tabBarStyle: isDesktop || keyboardOpen ? { display: 'none' } : {
          // Web: área útil de 60px para ícone + rótulo (com 49px o texto era cortado) + área segura
          height: Platform.OS === 'web' ? 68 + webBottom : Platform.OS === 'ios' ? 85 : 65,
          paddingBottom: Platform.OS === 'web' ? webBottom : Platform.OS === 'ios' ? 20 : 8,
          paddingTop: 8,
          backgroundColor: Colors.light.background,
          borderTopWidth: 1,
          borderTopColor: Colors.light.border,
          elevation: 8,
          shadowColor: Colors.light.black,
          shadowOffset: { width: 0, height: -2 },
          shadowOpacity: 0.1,
          shadowRadius: 8,
        },
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '600',
          marginTop: 4,
        },
        headerShown: false,
      }}
    >
      {/* ========== TABS VISÍVEIS (4) ========== */}

      {/* Tab 1: Início (Esquerda) */}
      <Tabs.Screen
        name="index"
        options={{
          title: 'Início',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'home' : 'home-outline'}
              size={focused ? size + 4 : size}
              color={color}
            />
          ),
        }}
        listeners={({ navigation }) => ({
          tabPress: () => {
            if (navigation.isFocused()) {
              triggerDashboardRefresh();
            }
          },
        })}
      />

      {/* Tab 2: PDV (Centro - Botão Destacado) */}
      <Tabs.Screen
        name="sale"
        options={{
          title: 'PDV',
          tabBarIcon: ({ color, focused, size }) => (
            <View
              style={[
                styles.centralButton,
                { backgroundColor: brandingColors.primary + '33', borderColor: Colors.light.background },
                focused && [styles.centralButtonActive, { backgroundColor: brandingColors.primary }],
              ]}
            >
              <Ionicons
                name={focused ? 'cart' : 'cart-outline'}
                size={size + 6}
                color={focused ? Colors.light.white : color}
              />
            </View>
          ),
          tabBarLabel: ({ focused, color }) => (
            <Text
              style={[
                styles.centralLabel,
                { color: focused ? brandingColors.primary : color },
              ]}
            >
              PDV
            </Text>
          ),
        }}
      />

      {/* Tab 3: Menu (Direita) */}
      <Tabs.Screen
        name="more"
        options={{
          title: 'Menu',
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              name={focused ? 'menu' : 'menu-outline'}
              size={focused ? size + 4 : size}
              color={color}
            />
          ),
        }}
      />

      {/* ========== TELAS OCULTAS (Sem Tab, Rotas Preservadas) ========== */}
      
      {/* Oculta módulo de Vendas do tab bar, mantendo rota acessível */}
      <Tabs.Screen name="sales" options={{ href: null }} />

      <Tabs.Screen name="products" options={{ href: null }} />
      <Tabs.Screen name="categories" options={{ href: null }} />
      <Tabs.Screen name="customers" options={{ href: null }} />
      <Tabs.Screen name="inventory" options={{ href: null }} />
      
      {/* Envios Condicionais: oculto do tab bar mas mantém rotas acessíveis */}
      <Tabs.Screen name="conditional" options={{ href: null }} />
      
      {/* Entries: oculto do tab bar mas mantém rotas acessíveis com tab bar visível */}
      <Tabs.Screen name="entries" options={{ href: null }} />
      
      
      {/* Team: oculto do tab bar mas mantém rotas acessíveis com tab bar visível */}
      <Tabs.Screen name="team" options={{ href: null }} />

      {/* Demand: dashboard de demanda da wishlist, oculto do tab bar */}
      <Tabs.Screen name="demand" options={{ href: null }} />

      {/* Despesas: oculto do tab bar mas mantém rotas acessíveis */}
      <Tabs.Screen name="expenses" options={{ href: null }} />

      {/* Prejuízos: módulo financeiro separado, oculto do tab bar */}
      <Tabs.Screen name="stock-losses" options={{ href: null }} />

      {/* Central de Ajuda: oculta do tab bar mas mantém rota acessível com tab bar visível */}
      <Tabs.Screen name="help" options={{ href: null }} />

      {/* PDV: rotas de checkout e gestão, ocultas do tab bar */}
      <Tabs.Screen name="pdv/index" options={{ href: null }} />
      <Tabs.Screen name="pdv/pix-checkout" options={{ href: null }} />
      <Tabs.Screen name="pdv/terminal-checkout" options={{ href: null }} />
      <Tabs.Screen name="pdv/terminals" options={{ href: null }} />


    </Tabs>
  );
}

const styles = StyleSheet.create({
  brandingGateContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.light.background,
  },
  centralButton: {
    width: 56,
    minHeight: 56,
    borderRadius: 28,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
    borderWidth: 3,
    ...Platform.select({
      ios: {
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.3,
        shadowRadius: 8,
      },
      android: {
        elevation: 6,
      },
    }),
  },
  centralButtonActive: {
    transform: [{ scale: 1.05 }],
  },
  centralLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: -12,
  },
});
