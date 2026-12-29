/**
 * Esqueci minha senha. O servidor ainda não manda e-mail com link nem senha temporária: quem troca a senha é o administrador da loja
 * (Equipe) ou o suporte. A tela diz isso direto, sem pedir um e-mail que não levaria a nada.
 */
import React from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import PageHeader from '@/components/layout/PageHeader';
import AppButton from '@/components/ui/AppButton';
import AppCard from '@/components/ui/AppCard';
import { Colors, theme } from '@/constants/Colors';
import { LEGAL_COMPANY as COMPANY } from '@/constants/legal';

const MAILTO = `mailto:${COMPANY.email}?subject=${encodeURIComponent('Esqueci minha senha do Provador')}`;

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const goLogin = () => router.replace('/(auth)/login');

  return (
    <View style={styles.container}>
      <PageHeader title="Esqueci minha senha" subtitle="Como voltar a entrar" showBackButton backFallback="/(auth)/login" />
      <ScrollView contentContainerStyle={styles.content}>
        <AppCard title="Você trabalha em uma loja">
          <Text style={styles.text}>
            Peça ao administrador da loja. No app dele: Menu, Equipe, tocar no seu nome e em "Resetar Senha". A senha nova vale na hora.
          </Text>
        </AppCard>

        <AppCard title="Você é o administrador da loja">
          <Text style={styles.text}>
            Escreva para o suporte usando o e-mail do seu cadastro. Por segurança, só trocamos a senha por pedido vindo dele.
          </Text>
          <Text style={styles.email} selectable testID="suporte-email">{COMPANY.email}</Text>
          <AppButton variant="primary" icon="mail-outline" label="Escrever para o suporte" onPress={() => { Linking.openURL(MAILTO).catch(() => {}); }} />
        </AppCard>

        <AppButton variant="text" label="Voltar para o login" onPress={goLogin} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },
  // no computador: coluna centralizada em vez de esticar na tela toda
  content: { width: '100%', maxWidth: 520, alignSelf: 'center', padding: theme.spacing.md, gap: theme.spacing.md },
  text: { fontSize: 15, lineHeight: 22, color: Colors.light.text },
  email: { fontSize: 16, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
});
