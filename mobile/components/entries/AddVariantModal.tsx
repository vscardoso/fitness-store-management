/**
 * "Outra variação deste produto": lança numa entrada existente uma peça de outra cor/tamanho de um produto
 * já cadastrado (ex.: faltou 1 unidade do Preto G). Se a variação não existe, o servidor cria; tudo de uma vez.
 * Cor e tamanho são ESCOLHIDOS em lista (as cores e tamanhos do produto primeiro, depois a paleta do sistema), não digitados:
 * uma cor ou tamanho que não está na lista só entra por uma escolha explícita de "novo", e a grafia da lista é a que vale
 * ("preto" vira "Preto"), para a mesma cor não virar duas variações.
 */
import React, { useEffect, useState } from 'react';
import { Text, StyleSheet } from 'react-native';
import { TextInput } from 'react-native-paper';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import BottomSheet from '@/components/ui/BottomSheet';
import { ColorPicker } from '@/components/ui/ColorPicker';
import { resolveColor } from '@/utils/colorChoice';
import { DEFAULT_COLORS } from '@/types/productVariant';
import { SizePicker } from '@/components/ui/SizePicker';
import { Colors, VALUE_COLORS } from '@/constants/Colors';
import { addVariantToEntry } from '@/services/stockEntryService';
import { getProductById } from '@/services/productService';
import { parseApiError } from '@/utils/apiError';
import { maskCurrencyBR, unmaskCurrency } from '@/utils/priceFormatter';

interface Props {
  visible: boolean;
  onClose: () => void;
  entryId: number;
  productId: number;
  productName: string;
  /** Custo da peça já lançada, só para sugerir o valor. */
  suggestedCost?: number;
  /** Preço de venda atual, só para sugerir o valor. */
  suggestedPrice?: number;
}

export default function AddVariantModal({ visible, onClose, entryId, productId, productName, suggestedCost, suggestedPrice }: Props) {
  const queryClient = useQueryClient();
  const [color, setColor] = useState('');
  const [size, setSize] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<string | null>(null);

  // as cores e os tamanhos que o produto JÁ tem (vão primeiro nas listas)
  const productQ = useQuery({
    queryKey: ['add-variant-product', productId], enabled: visible, staleTime: 30_000,
    queryFn: () => getProductById(productId, { headers: { 'X-Skip-Loading': 'true' } }),
  });
  const activeVariants = (productQ.data?.variants ?? []).filter((v) => v.is_active !== false);
  const productColors = [...new Set(activeVariants.map((v) => (v.color ?? '').trim()).filter(Boolean))];
  const productSizes = [...new Set(activeVariants.map((v) => (v.size ?? '').trim()).filter(Boolean))];

  useEffect(() => {
    if (visible) {
      setColor('');
      setSize('');
      setQuantity('1');
      setCost(suggestedCost ? maskCurrencyBR(String(Math.round(suggestedCost * 100))) : '');
      setPrice(suggestedPrice ? maskCurrencyBR(String(Math.round(suggestedPrice * 100))) : '');
      setError('');
      setDone(null);
    }
  }, [visible, suggestedCost, suggestedPrice]);

  const mutation = useMutation({
    mutationFn: () =>
      addVariantToEntry(entryId, {
        product_id: productId,
        color: color.trim() ? resolveColor(color, DEFAULT_COLORS.map((c) => c.value), productColors).name : undefined,
        size: size.trim() || undefined,
        quantity: parseInt(quantity, 10),
        cost_price: unmaskCurrency(cost),
        price: unmaskCurrency(price) > 0 ? unmaskCurrency(price) : undefined,
      }),
    onSuccess: (r) => {
      ['stock-entry', 'stock-entries', 'lot-analytics', 'lot-costs', 'lot-profit-ranking', 'grouped-products', 'products', 'inventory-valuation']
        .forEach((k) => queryClient.invalidateQueries({ queryKey: [k] }));
      setDone(
        `${r.variant_created ? 'Variação criada e ' : ''}${r.quantity_received} un lançada(s): ${[r.color, r.size].filter(Boolean).join(' / ')} (SKU ${r.sku}).`
      );
    },
    onError: (e: any) => setError(parseApiError(e) || 'Não foi possível lançar. Tente de novo.'),
  });

  const submit = () => {
    if (!color.trim() && !size.trim()) return setError('Informe a cor ou o tamanho.');
    const q = parseInt(quantity, 10);
    if (!Number.isFinite(q) || q <= 0) return setError('A quantidade deve ser maior que zero.');
    if (unmaskCurrency(cost) <= 0) return setError('Informe quanto custou cada peça.');
    setError('');
    mutation.mutate();
  };

  return (
    <BottomSheet
      visible={visible}
      onDismiss={onClose}
      title="Outra variação deste produto"
      subtitle={productName}
      icon="color-palette-outline"
      dismissOnBackdrop={!mutation.isPending}
      actions={
        done
          ? [{ label: 'Fechar', onPress: onClose, variant: 'primary' }]
          : [
              { label: 'Cancelar', onPress: onClose, variant: 'secondary', disabled: mutation.isPending },
              { label: 'Lançar na entrada', onPress: submit, variant: 'primary', loading: mutation.isPending, disabled: mutation.isPending },
            ]
      }
    >
      <Text style={styles.help}>
        Use quando faltou lançar uma peça de outra cor ou tamanho deste produto. Se essa variação ainda não existe, o app cria e já lança na
        entrada. Se já existe, só soma a quantidade.
      </Text>

      {done ? (
        <Text style={styles.success}>{done}</Text>
      ) : (
        <>
          <ColorPicker value={color} onChange={setColor} productColors={productColors} style={styles.input} />
          <SizePicker value={size} onChange={setSize} productSizes={productSizes} style={styles.input} />
          <TextInput label="Quantidade" value={quantity} onChangeText={(t) => setQuantity(t.replace(/\D/g, ''))} mode="outlined" keyboardType="numeric" style={styles.input} />
          <TextInput
            label="Quanto custou cada peça?"
            value={cost}
            onChangeText={(t) => setCost(maskCurrencyBR(t))}
            mode="outlined"
            keyboardType="numeric"
            placeholder="0,00"
            left={<TextInput.Affix text="R$" />}
            style={styles.input}
          />
          <TextInput
            label="Preço de venda (se vazio, igual às outras)"
            value={price}
            onChangeText={(t) => setPrice(maskCurrencyBR(t))}
            mode="outlined"
            keyboardType="numeric"
            placeholder="0,00"
            left={<TextInput.Affix text="R$" />}
            style={styles.input}
          />
          {!!error && <Text style={styles.error}>{error}</Text>}
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
  card: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 18, maxHeight: '92%' },
  title: { fontSize: 18, fontWeight: '700', color: Colors.light.text },
  product: { fontSize: 14, fontWeight: '600', color: Colors.light.textSecondary, marginTop: 2 },
  help: { fontSize: 13, lineHeight: 19, color: Colors.light.textSecondary, marginTop: 8 },
  input: { marginTop: 10, backgroundColor: Colors.light.card },
  error: { color: VALUE_COLORS.negative, marginTop: 10, fontSize: 13 },
  success: { color: VALUE_COLORS.positive, marginTop: 14, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 16 },
  cancel: { paddingVertical: 12, paddingHorizontal: 18, borderRadius: 12, borderWidth: 1, borderColor: Colors.light.border, alignItems: 'center' },
  cancelText: { color: Colors.light.text, fontWeight: '600' },
  save: { paddingVertical: 12, borderRadius: 12, alignItems: 'center', marginTop: 4 },
  saveText: { color: Colors.light.white, fontWeight: '700' },
});
