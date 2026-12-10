/**
 * OptionGrid: escolha de UMA opção em blocos de largura igual.
 * Substitui os chips soltos que quebram de linha e deixam um sozinho embaixo: aqui as opções ficam em linhas de
 * `columns` blocos, e a última linha reparte a largura entre os blocos que tem (um bloco só vira linha inteira).
 *
 *   <OptionGrid columns={3} value={method} onChange={setMethod}
 *     options={[{ value: 'pix', label: 'PIX', icon: 'flash-outline' }, { value: 'cash', label: 'Dinheiro', icon: 'cash-outline' }]} />
 *
 * Com `icon` o bloco mostra o ícone em cima do texto; sem ele, só o texto. Sem altura fixa (minHeight).
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { FitText } from '@/components/ui/PriceDisplay';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';

export interface OptionGridItem<T extends string> {
  value: T;
  label: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
}

interface Props<T extends string> {
  options: readonly OptionGridItem<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Quantos blocos por linha (padrão 2). */
  columns?: number;
  /** Nome do grupo para leitor de tela, ex.: "Como ela pagou". */
  label?: string;
  testIDPrefix?: string;
  style?: StyleProp<ViewStyle>;
}

export default function OptionGrid<T extends string>({ options, value, onChange, columns = 2, label, testIDPrefix, style }: Props<T>) {
  const brand = useBrandingColors();
  const per = Math.max(1, Math.floor(columns));
  const rows: OptionGridItem<T>[][] = [];
  for (let i = 0; i < options.length; i += per) rows.push(options.slice(i, i + per));

  return (
    <View style={[styles.grid, style]} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {rows.map((row, r) => (
        <View key={r} style={styles.row}>
          {row.map((o) => {
            const on = o.value === value;
            return (
              <TouchableOpacity
                key={o.value}
                activeOpacity={0.8}
                onPress={() => onChange(o.value)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on, selected: on }}
                accessibilityLabel={o.label}
                testID={testIDPrefix ? `${testIDPrefix}-${o.value}` : undefined}
                style={[styles.tile, !!o.icon && styles.tileIcon, on && { borderColor: brand.primary, backgroundColor: brand.primary + '14' }]}
              >
                {!!o.icon && <Ionicons name={o.icon} size={20} color={on ? brand.primary : Colors.light.textSecondary} />}
                <FitText size={13} minSize={12} style={[styles.text, on && { color: brand.primary }]}>{o.label}</FitText>
              </TouchableOpacity>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { gap: 8 },
  row: { flexDirection: 'row', gap: 8 },
  tile: {
    flex: 1, minWidth: 0, minHeight: 48, alignItems: 'center', justifyContent: 'center', gap: 4,
    paddingVertical: 8, paddingHorizontal: 8, borderWidth: 1.5, borderRadius: 12,
    borderColor: Colors.light.border, backgroundColor: Colors.light.card,
  },
  tileIcon: { minHeight: 64 },
  text: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.text, textAlign: 'center' },
});
