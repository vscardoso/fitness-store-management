/**
 * ColorPicker: escolha de cor em lista com busca (mesma ideia do SizePicker), em vez de digitar o nome.
 *
 * - "Deste produto": as cores que o produto já tem aparecem primeiro (lançar mais peça de uma cor existente é o caso comum).
 * - Depois a paleta do sistema (`COLOR_GROUPS`, a mesma do cadastro de produto), com a bolinha da cor.
 * - Digitar filtra a lista (sem acento e sem diferença de maiúscula). Se o que foi digitado NÃO existe na lista, aparece uma
 *   linha clara "Usar “X” como cor nova": a cor nova é uma escolha, nunca um erro de digitação ("preto" acha "Preto").
 * A lógica pura (normalizar, achar a cor da lista, cor nova) fica em `utils/colorChoice.ts`, testada em Node.
 */
import { useMemo, useState } from 'react';
import { Keyboard, StyleProp, StyleSheet, TouchableOpacity, View, ViewStyle } from 'react-native';
import { Text, TextInput } from 'react-native-paper';
import Ionicons from '@expo/vector-icons/Ionicons';
import BottomSheet from '@/components/ui/BottomSheet';
import { Colors } from '@/constants/Colors';
import { COLOR_GROUPS, DEFAULT_COLORS } from '@/types/productVariant';
import { colorExists, normColor, titleCaseColor } from '@/utils/colorChoice';

const PALETTE = DEFAULT_COLORS.map((c) => c.value);
import { useBrandingColors } from '@/store/brandingStore';

interface Props {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  /** Cores que o produto já tem: vão primeiro, em "Deste produto". */
  productColors?: string[];
  style?: StyleProp<ViewStyle>;
}

export function ColorPicker({ value, onChange, label = 'Cor', productColors = [], style }: Props) {
  const brand = useBrandingColors();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = normColor(value);
  const q = normColor(query);

  const own = useMemo(() => [...new Set(productColors.filter((c) => !!c))], [productColors]);
  const hexOf = (name: string) => DEFAULT_COLORS.find((c) => normColor(c.value) === normColor(name))?.hex;
  const matches = (name: string) => !q || normColor(name).includes(q);
  const ownShown = own.filter(matches);
  const ownKeys = new Set(own.map(normColor));
  const groups = useMemo(
    () => COLOR_GROUPS.map((g) => ({ label: g.label, colors: g.colors.filter((c) => !ownKeys.has(normColor(c.value)) && matches(c.value)) })).filter((g) => g.colors.length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [own, q],
  );
  // existe na lista (do produto ou do sistema)? Se não, vira a linha "Usar como cor nova"
  const exact = colorExists(query, PALETTE, own);

  const show = () => { Keyboard.dismiss(); setQuery(''); setOpen(true); };
  const pick = (name: string) => { onChange(name); setOpen(false); };

  const chip = (name: string, hex?: string) => {
    const selected = current === normColor(name);
    return (
      <TouchableOpacity key={name} activeOpacity={0.8} onPress={() => pick(name)} accessibilityRole="button" accessibilityLabel={`Cor ${name}`}
        style={[styles.chip, selected && { borderColor: brand.primary, backgroundColor: brand.primary + '18' }]}>
        <View style={[styles.dot, { backgroundColor: hex ?? Colors.light.backgroundSecondary }, !hex && styles.dotNone]} />
        <Text style={[styles.chipText, selected && { color: brand.primary, fontWeight: '700' }]} numberOfLines={1}>{name}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <View style={style}>
      <TouchableOpacity activeOpacity={0.8} onPress={show} accessibilityRole="button" accessibilityLabel={`${label}: ${value || 'não selecionada'}`}>
        <View pointerEvents="none">
          <TextInput label={label} value={value ?? ''} mode="outlined" editable={false} style={styles.fieldBg}
            left={<TextInput.Icon icon="palette" />} right={<TextInput.Icon icon="menu-down" />} />
        </View>
      </TouchableOpacity>

      <BottomSheet visible={open} onDismiss={() => setOpen(false)} title="Cor" icon="color-palette-outline" tall>
        <TextInput value={query} onChangeText={setQuery} mode="outlined" dense style={styles.fieldBg} placeholder="Buscar cor (ex.: Preto, Verde Militar)"
          left={<TextInput.Icon icon="magnify" />} autoCorrect={false} accessibilityLabel="Buscar cor" />

        {!!q && !exact && (
          <TouchableOpacity activeOpacity={0.8} onPress={() => pick(titleCaseColor(query))} accessibilityRole="button" testID="color-new"
            accessibilityLabel={`Usar ${titleCaseColor(query)} como cor nova`} style={[styles.newRow, { borderColor: brand.primary }]}>
            <Ionicons name="add-circle-outline" size={22} color={brand.primary} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.newTitle, { color: brand.primary }]}>Usar “{titleCaseColor(query)}” como cor nova</Text>
              <Text style={styles.newHelp}>Essa cor não está na lista do sistema. A peça entra com esse nome e o produto ganha essa cor.</Text>
            </View>
          </TouchableOpacity>
        )}

        {ownShown.length > 0 && (
          <>
            <Text style={styles.section}>Deste produto</Text>
            <View style={styles.grid}>{ownShown.map((c) => chip(c, hexOf(c)))}</View>
          </>
        )}
        {groups.map((g) => (
          <View key={g.label}>
            <Text style={styles.section}>{g.label}</Text>
            <View style={styles.grid}>{g.colors.map((c) => chip(c.value, c.hex))}</View>
          </View>
        ))}
        {!!value && (
          <TouchableOpacity onPress={() => pick('')} style={styles.clear} activeOpacity={0.8}>
            <Text style={styles.clearText}>Sem cor</Text>
          </TouchableOpacity>
        )}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldBg: { backgroundColor: Colors.light.card },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, borderWidth: 1, borderColor: Colors.light.border, maxWidth: '100%' },
  chipText: { fontSize: 14, color: Colors.light.text, flexShrink: 1 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 1, borderColor: Colors.light.border },
  dotNone: { borderStyle: 'dashed' },
  section: { marginTop: 14, marginBottom: 8, fontSize: 13, fontWeight: '600', color: Colors.light.textSecondary },
  newRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, padding: 12, borderRadius: 12, borderWidth: 1.5, borderStyle: 'dashed' },
  newTitle: { fontSize: 14, fontWeight: '700' },
  newHelp: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 2 },
  clear: { marginTop: 16, alignSelf: 'flex-start', paddingVertical: 6 },
  clearText: { color: Colors.light.error, fontSize: 14 },
});
