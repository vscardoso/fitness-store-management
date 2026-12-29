/**
 * Avisos no celular "nascem ligados" (pedido do Victor, 04/12/2026).
 *
 * - Permissão JÁ dada: a cada abertura do app o aparelho é reinscrito no servidor sozinho (syncWebPush), sem toque.
 *   Antes o Menu mostrava "Ligadas" e nada chegava quando o servidor tinha apagado o aparelho.
 * - Permissão NUNCA pedida: ao abrir, oferece "Ligar avisos". O navegador (e o iPhone) só deixa pedir a permissão
 *   a partir de um toque da pessoa, então não dá para ligar sem esse toque.
 * - Na abertura em que o tutorial de boas-vindas aparece, o convite espera a próxima abertura (abria por cima dele).
 * - "Agora não" volta a perguntar depois de 7 dias; quem desligou no Menu não é religado nem perguntado.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { usePathname } from 'expo-router';
import BottomSheet from '@/components/ui/BottomSheet';
import { useTutorialContext } from '@/contexts/TutorialContext';
import { useAuthStore } from '@/store/authStore';
import { dismissWebPushOffer, enableWebPush, shouldOfferWebPush, syncWebPush } from '@/services/webPush';
import { Colors, theme } from '@/constants/Colors';

// telas em que o convite não pode aparecer (antes do login, termos, vitrine pública)
const SKIP = /^\/(login|signup|onboarding|forgot-password|create-store|aceite-termos|termos|privacidade|exclusao-de-dados|produtos)/;
// quem recebe aviso: venda nova (admin, gerente), WhatsApp e condicional (também vendedora); caixa não recebe nada
const ROLES = new Set(['admin', 'manager', 'seller']);

export default function WebPushOffer() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const role = String(useAuthStore((s) => (s.user as any)?.role ?? '')).toLowerCase();
  const pathname = usePathname() || '';
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const synced = useRef(false);
  const { isActive, welcomeShown, tutorialDismissed } = useTutorialContext();
  const tutorialOpen = useRef(false);
  tutorialOpen.current = isActive || (!welcomeShown && !tutorialDismissed);

  useEffect(() => {
    if (Platform.OS !== 'web' || !isAuthenticated || !ROLES.has(role) || SKIP.test(pathname)) return;
    if (synced.current) return;
    synced.current = true;
    const t = setTimeout(async () => {
      try {
        await syncWebPush();                       // reinscreve quem já permitiu (silencioso)
      } catch { /* sem rede agora: tenta na próxima abertura */ }
      if (shouldOfferWebPush() && !tutorialOpen.current) setOpen(true);
    }, 2500);                                      // depois da tela abrir, para não brigar com o carregamento
    return () => clearTimeout(t);
  }, [isAuthenticated, role, pathname]);

  const close = () => { dismissWebPushOffer(); setOpen(false); };

  const turnOn = async () => {
    setBusy(true); setMsg('');
    try {
      const st = await enableWebPush();
      if (st === 'on') { setOpen(false); return; }
      setMsg(st === 'denied'
        ? 'O celular bloqueou os avisos. Para ligar depois: Ajustes do celular > Notificações > Provador.'
        : 'Não deu para ligar agora. Tente pelo Menu > Notificações no celular.');
      dismissWebPushOffer();
    } catch {
      setMsg('Não deu para ligar agora. Tente pelo Menu > Notificações no celular.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      visible={open}
      onDismiss={close}
      title="Receber avisos no celular"
      subtitle="Aparecem na tela, mesmo com o app fechado"
      icon="notifications-outline"
      actions={[
        { label: 'Ligar avisos', variant: 'primary', icon: 'notifications', loading: busy, disabled: busy, onPress: turnOn },
        { label: 'Agora não', variant: 'secondary', onPress: close },
      ]}
    >
      <Text style={styles.text}>
        Venda nova, mensagem no WhatsApp da loja e condicional que vence hoje ou atrasou. O celular vai perguntar se
        permite: toque em Permitir.
      </Text>
      {!!msg && <Text style={styles.msg} accessibilityLiveRegion="polite">{msg}</Text>}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: theme.fontSize.md, lineHeight: 22, color: Colors.light.text },
  msg: { marginTop: theme.spacing.sm, fontSize: theme.fontSize.sm, color: Colors.light.error },
});
