/**
 * Faixa de manutenção programada no topo do app, para TODOS os usuários (qualquer loja e papel, logado ou não).
 * Fica no fluxo da tela (empurra o conteúdo, não cobre cabeçalho nem botão) e some sozinha quando a manutenção passa.
 *
 * A faixa ocupa a área do relógio do celular; por isso o conteúdo de baixo recebe `top: 0` na área segura enquanto ela
 * aparece (os cabeçalhos leem `useSafeAreaInsets().top`), senão o espaço do relógio contaria duas vezes.
 * A árvore é sempre a mesma (com ou sem faixa) para as telas de baixo nunca serem recriadas.
 *
 * "Entendi" esconde a faixa naquela fase; ela volta quando faltam 30 minutos e de novo na hora marcada (utils/maintenanceNotice.ts).
 * Quando o sistema cai de verdade, a tela "Estamos atualizando o sistema" (SystemUpdateOverlay) cobre tudo.
 */
import React, { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';

import AppButton from '@/components/ui/AppButton';
import { Colors, theme } from '@/constants/Colors';
import { useSystemNotice } from '@/hooks/useSystemNotice';
import { dismissKey, noticeCopy } from '@/utils/maintenanceNotice';

const STORE_KEY = 'provador:aviso-manutencao:dispensados';

/** Quais fases de qual aviso a pessoa já dispensou neste aparelho (guarda só as 20 últimas). */
function useDismissed() {
  const [keys, setKeys] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const ref = useRef<string[]>([]);

  useEffect(() => {
    AsyncStorage.getItem(STORE_KEY)
      .then((raw) => {
        const list = raw ? JSON.parse(raw) : [];
        if (Array.isArray(list)) {
          ref.current = list.filter((k): k is string => typeof k === 'string');
          setKeys(ref.current);
        }
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  const add = useCallback((key: string) => {
    const next = [...ref.current.filter((k) => k !== key), key].slice(-20);
    ref.current = next;
    setKeys(next);
    AsyncStorage.setItem(STORE_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  return { keys, loaded, add };
}

export default function MaintenanceNotice({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { notice, now, finished } = useSystemNotice();
  const dismissed = useDismissed();

  const copy = notice && !finished ? noticeCopy(notice, now) : null;
  const key = notice && copy ? dismissKey(notice, copy.phase) : null;
  const visible = !!copy && !!key && dismissed.loaded && !dismissed.keys.includes(key);

  const innerInsets = useMemo(() => (visible ? { ...insets, top: 0 } : insets), [visible, insets]);

  return (
    <View style={styles.fill}>
      {visible && !!copy && !!key && (
        <View
          style={[styles.strip, { paddingTop: insets.top + 10 }]}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
        >
          <Ionicons name="construct-outline" size={22} color={Colors.light.warningDarker} />
          <View style={styles.body}>
            <Text style={styles.title}>{copy.title}</Text>
            <Text style={styles.text}>{copy.text}</Text>
          </View>
          <AppButton variant="warning" size="sm" label="Entendi" onPress={() => dismissed.add(key)} />
        </View>
      )}
      <SafeAreaInsetsContext.Provider value={innerInsets}>{children}</SafeAreaInsetsContext.Provider>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingBottom: 10,
    backgroundColor: Colors.light.warningLight,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.warning,
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 14, fontWeight: theme.fontWeight.bold, color: Colors.light.warningDarker },
  text: { fontSize: 13, lineHeight: 18, color: Colors.light.warningDarker },
});
