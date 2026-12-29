/**
 * Guarda de papel de cada tela (`screenLayout` dos navegadores). Quem não tem acesso vê por quê e um botão para voltar; a tela de
 * dentro nem é montada, então não dispara pedidos que o servidor recusaria. O mapa está em `utils/routeAccess.ts`.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import EmptyState from '@/components/ui/EmptyState';
import { Colors } from '@/constants/Colors';
import { useAuthStore } from '@/store/authStore';
import { canOpen, minRoleFor, ROLE_NAME, whoCanOpen, type Role } from '@/utils/routeAccess';
import { normalizeRole } from '@/utils/roles';

export function RoleGate({ name, children }: { name: string; children: React.ReactElement }) {
  const role = useAuthStore((s) => (s.isAuthenticated ? s.user?.role : undefined));
  const router = useRouter();
  // sem sessão quem decide é o login; aqui só entra quem está logado e não tem o papel da tela
  if (!role || canOpen(role, name)) return children;
  const need = minRoleFor(name) as Role;
  const mine = ROLE_NAME[normalizeRole(role) as Role];
  return (
    <View style={styles.wrap} testID="sem-acesso">
      <EmptyState
        icon="lock-closed-outline"
        title="Esta tela não é do seu acesso"
        description={`Ela é para ${whoCanOpen(need)}.${mine ? ` O seu acesso é de ${mine}.` : ''} Se precisar dela, fale com quem administra a loja.`}
        actionLabel="Voltar"
        actionIcon="arrow-left"
        onAction={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as any))}
      />
    </View>
  );
}

type LayoutArgs = { route: { name: string }; children: React.ReactElement };

/** Para `screenLayout` de um `Stack` ou `Tabs`. */
export const roleScreenLayout = ({ route, children }: LayoutArgs) => <RoleGate name={route.name}>{children}</RoleGate>;

/** Navegador dentro de uma pasta: o nome da tela vem sem a pasta ("add" é "/team/add"). */
export const roleScreenLayoutIn = (folder: string) => ({ route, children }: LayoutArgs) => (
  <RoleGate name={`${folder}/${route.name}`}>{children}</RoleGate>
);

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', backgroundColor: Colors.light.background },
});
