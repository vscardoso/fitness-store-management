/**
 * ProgressOverlay: trava a tela inteira (ninguém toca em nada por baixo) e mostra o andamento de uma tarefa demorada,
 * com barra, porcentagem, o que está acontecendo agora e há quantos segundos. Usado na leitura da foto pela IA e no envio das
 * fotos dos produtos. Não tem "fechar": termina sozinho quando a tarefa acaba (a tarefa tem o próprio limite de tempo).
 */
import React from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';

import ScreenLoader from '@/components/ui/ScreenLoader';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';

interface Props {
  visible: boolean;
  title: string;
  /** o que está acontecendo agora ("Enviando a foto", "A IA está lendo a peça") */
  phase: string;
  /** 0 a 1 */
  progress: number;
  /** segundos desde o começo */
  seconds?: number;
  /** frase extra embaixo (ex.: "Fique na tela, não feche o app") */
  hint?: string;
}

export default function ProgressOverlay({ visible, title, phase, progress, seconds, hint }: Props) {
  const brand = useBrandingColors();
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={styles.backdrop} accessibilityViewIsModal>
        <View style={styles.card} accessibilityRole="progressbar" accessibilityLabel={`${title}: ${pct}%`}
          accessibilityValue={{ min: 0, max: 100, now: pct }} testID="progress-overlay">
          <ScreenLoader compact />
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.phase}>{phase}</Text>
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${pct}%`, backgroundColor: brand.primary }]} />
          </View>
          <View style={styles.row}>
            <Text style={styles.pct}>{pct}%</Text>
            {seconds !== undefined && <Text style={styles.muted}>{seconds} s</Text>}
          </View>
          {!!hint && <Text style={styles.muted}>{hint}</Text>}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 10, 30, 0.55)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: '100%', maxWidth: 380, backgroundColor: Colors.light.card, borderRadius: theme.borderRadius.xl,
    paddingHorizontal: 20, paddingBottom: 20, alignItems: 'center', gap: 6,
  },
  title: { fontSize: theme.fontSize.lg, fontWeight: theme.fontWeight.bold, color: Colors.light.text, textAlign: 'center' },
  phase: { fontSize: theme.fontSize.md, color: Colors.light.textSecondary, textAlign: 'center', minHeight: 20 },
  track: { width: '100%', height: 10, borderRadius: 5, backgroundColor: Colors.light.backgroundSecondary, overflow: 'hidden', marginTop: 8 },
  fill: { height: '100%', borderRadius: 5 },
  row: { width: '100%', flexDirection: 'row', justifyContent: 'space-between' },
  pct: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  muted: { fontSize: 13, color: Colors.light.textSecondary, textAlign: 'center' },
});
