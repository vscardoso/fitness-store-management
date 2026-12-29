/**
 * SuppliersTabs: atalhos entre as telas de fornecedores (lista, ranking, custos, reposição).
 * Usa replace para trocar de tela sem empilhar histórico.
 */
import { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import HScroll from '@/components/ui/HScroll';

export type SuppliersTab = 'list' | 'ranking' | 'costs' | 'restock' | 'returns';

const TABS: { key: SuppliersTab; label: string; icon: keyof typeof Ionicons.glyphMap; href: string }[] = [
  { key: 'list', label: 'Fornecedores', icon: 'business-outline', href: '/suppliers' },
  { key: 'ranking', label: 'Ranking', icon: 'trophy-outline', href: '/suppliers/ranking' },
  { key: 'costs', label: 'Custos', icon: 'pricetags-outline', href: '/suppliers/costs' },
  { key: 'restock', label: 'Reposição', icon: 'cart-outline', href: '/suppliers/restock' },
  { key: 'returns', label: 'Devoluções', icon: 'return-down-back-outline', href: '/suppliers/returns' },
];

export default function SuppliersTabs({ active }: { active: SuppliersTab }) {
  const router = useRouter();
  const brandingColors = useBrandingColors();
  const [activeX, setActiveX] = useState<number>();   // no celular as cinco abas não cabem: a atual rola para dentro da tela

  return (
    <HScroll
      showX={activeX}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      style={styles.scroll}
    >
      {TABS.map((tab) => {
        const isActive = tab.key === active;
        return (
          <TouchableOpacity
            key={tab.key}
            onLayout={isActive ? (e) => setActiveX(e.nativeEvent.layout.x) : undefined}
            activeOpacity={0.8}
            onPress={() => !isActive && router.replace(tab.href as any)}
            style={[
              styles.chip,
              isActive
                ? { backgroundColor: brandingColors.primary, borderColor: brandingColors.primary }
                : { backgroundColor: Colors.light.card, borderColor: Colors.light.border },
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: isActive }}
          >
            <Ionicons name={tab.icon} size={15} color={isActive ? Colors.light.white : Colors.light.textSecondary} />
            <Text style={[styles.label, { color: isActive ? Colors.light.white : Colors.light.textSecondary }]}>{tab.label}</Text>
          </TouchableOpacity>
        );
      })}
    </HScroll>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    gap: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    minHeight: 36,
    borderRadius: 18,
    borderWidth: 1,
  },
  label: { fontSize: 13, fontWeight: '600' },
});
