import { Stack } from 'expo-router';
import { roleScreenLayoutIn } from '@/components/layout/RoleGate';

// ver a equipe é do gerente para cima; cadastrar e alterar, só do administrador
const teamScreenLayout = roleScreenLayoutIn('team');

export default function TeamLayout() {
  return (
    <Stack
      screenLayout={teamScreenLayout}
      screenOptions={{
        headerShown: false,
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen name="add" />
      <Stack.Screen name="[id]" />
    </Stack>
  );
}
