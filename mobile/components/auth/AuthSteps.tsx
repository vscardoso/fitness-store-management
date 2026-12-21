import React from 'react';
import { View, StyleSheet } from 'react-native';
import { Text } from 'react-native-paper';
import { BRAND } from '@/constants/Brand';
import { Colors, theme } from '@/constants/Colors';

interface AuthStepsProps {
  /** passo em que a pessoa está (1 ou 2) */
  current: 1 | 2;
  labels?: [string, string];
}

/**
 * Passos do cadastro (acesso, depois loja): duas barras com o nome de cada passo.
 * A pessoa vê de cara que são só dois passos e onde está.
 */
export default function AuthSteps({ current, labels = ['Seu acesso', 'Sua loja'] }: AuthStepsProps) {
  return (
    <View
      style={styles.row}
      accessibilityRole="progressbar"
      accessibilityLabel={`Passo ${current} de 2: ${labels[current - 1]}`}
      accessibilityValue={{ min: 1, max: 2, now: current }}
    >
      {labels.map((label, i) => {
        const step = i + 1;
        const on = step <= current;
        const active = step === current;
        return (
          <View key={label} style={styles.item}>
            <View style={[styles.bar, on && styles.barOn]} />
            <Text style={[styles.label, active && styles.labelActive]}>{`${step}. ${label}`}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
    marginBottom: theme.spacing.md,
  },
  item: {
    flex: 1,
    gap: 6,
  },
  bar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: Colors.light.border,
  },
  barOn: {
    backgroundColor: BRAND.violet, // telas antes do login usam a cor do Provador, não a da loja
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.light.textSecondary,
  },
  labelActive: {
    color: Colors.light.text,
    fontWeight: '700',
  },
});
