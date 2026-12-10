import { Colors } from '@/constants/Colors';
/**
 * Layout para telas de autenticação
 * Redireciona para tabs se já autenticado
 */

import { Stack } from 'expo-router';
import { useEffect, useRef } from 'react';
import { useRouter } from 'expo-router';
import { useAuthStore } from '@/store/authStore';
import { useNavReady } from '@/hooks/useNavReady';
import { takeReturnTo } from '@/utils/returnToStore';

export default function AuthLayout() {
  const router = useRouter();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const navReady = useNavReady();

  // Se já autenticado, vai para o início e, se a sessão caiu numa tela (ex.: aviso tocado com o login vencido), volta a ela.
  // O início fica por baixo: o Voltar dessa tela leva a ele. Roda uma vez por entrada (o efeito pode repetir).
  const handled = useRef(false);
  useEffect(() => {
    if (!isAuthenticated) {
      handled.current = false;
      return;
    }
    if (!navReady || handled.current) return;
    handled.current = true;
    (async () => {
      const back = await takeReturnTo(useAuthStore.getState().user?.id);
      router.replace('/(tabs)');
      if (back) router.push(back as any);
    })();
  }, [isAuthenticated, navReady]);

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: Colors.light.white },
      }}
    >
      <Stack.Screen name="onboarding" />
      <Stack.Screen name="login" />
      <Stack.Screen name="signup" />
      <Stack.Screen name="create-store" />
    </Stack>
  );
}
