/**
 * Vale-compras no checkout (só administrador). Parte da compra que a loja não cobra: prêmio de sorteio, cortesia combinada.
 * Não é desconto: a venda sai pelo preço cheio (a peça nunca é vendida abaixo do custo) e o valor do vale vira uma linha
 * própria no Resultado do mês, como os brindes. Nenhuma conta (Gaveta, banco) recebe nem perde dinheiro por causa dele.
 * O motivo é obrigatório e fica gravado na venda.
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { TextInput } from 'react-native-paper';
import Ionicons from '@expo/vector-icons/Ionicons';

import AppButton from '@/components/ui/AppButton';
import { Colors } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { formatCurrency } from '@/utils/format';
import { maskCurrencyBR, unmaskCurrency } from '@/utils/priceFormatter';
import { VOUCHER_NOTE_MIN, voucherProblem } from '@/utils/voucher';

interface Props {
  /** Quanto ainda há para pagar na compra, antes do vale (R$) */
  payable: number;
  /** Vale aplicado agora (R$); 0 = sem vale */
  value: number;
  /** Motivo aplicado agora */
  note: string;
  onApply: (amount: number, note: string) => void;
  onRemove: () => void;
}

export default function VoucherCard({ payable, value, note, onApply, onRemove }: Props) {
  const brand = useBrandingColors();
  const [open, setOpen] = useState(false);
  const [amountText, setAmountText] = useState('');
  const [noteText, setNoteText] = useState('');

  // o total diminuiu (peça tirada do carrinho) e o vale passou do que dá para abater: ajusta para o máximo
  useEffect(() => {
    if (value > 0 && value > payable + 0.004) onApply(Math.max(0, payable), note);
  }, [payable, value, note, onApply]);

  const amount = unmaskCurrency(amountText);
  const problem = voucherProblem(amount, noteText, payable);

  const apply = () => {
    if (problem) return;
    onApply(amount, noteText.trim());
    setOpen(false);
    // o vale aplicado vem das props; o formulário volta vazio se ele for removido depois
    setAmountText('');
    setNoteText('');
  };

  if (value > 0) {
    return (
      <View style={styles.card} testID="vale-compras-aplicado">
        <View style={styles.head}>
          <Ionicons name="gift-outline" size={18} color={brand.primary} />
          <Text style={styles.title}>Vale-compras</Text>
        </View>
        <Text style={[styles.using, { color: brand.primary }]}>Usando {formatCurrency(value)} em vale</Text>
        <Text style={styles.note}>Motivo: {note}</Text>
        <Text style={styles.note}>Esse valor não entra no caixa: vira uma linha de vales no Resultado do mês.</Text>
        <AppButton label="Remover vale" variant="outlined" onPress={onRemove} fullWidth />
      </View>
    );
  }

  return (
    <View style={styles.card} testID="vale-compras">
      <View style={styles.head}>
        <Ionicons name="gift-outline" size={18} color={brand.primary} />
        <Text style={styles.title}>Vale-compras</Text>
      </View>
      {!open ? (
        <>
          <Text style={styles.note}>Para prêmio de sorteio ou cortesia. A venda sai pelo preço cheio e o vale não é cobrado da cliente.</Text>
          <AppButton label="Usar vale-compras" variant="outlined" onPress={() => setOpen(true)} disabled={payable <= 0.004} fullWidth />
        </>
      ) : (
        <View style={{ gap: 8 }}>
          <TextInput
            mode="outlined" dense label="Valor do vale (R$)" value={amountText} keyboardType="number-pad" placeholder="0,00"
            onChangeText={(t) => setAmountText(maskCurrencyBR(t))}
          />
          <TextInput
            mode="outlined" dense label="Motivo (ex.: sorteio de dezembro)" value={noteText}
            onChangeText={setNoteText} maxLength={120}
          />
          {!!problem && (amountText !== '' || noteText !== '') && <Text style={styles.warn}>{problem}</Text>}
          <Text style={styles.note}>
            {`Pode usar até ${formatCurrency(Math.max(0, payable))}. O motivo precisa de pelo menos ${VOUCHER_NOTE_MIN} letras e fica na venda.`}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <AppButton label="Cancelar" variant="outlined" onPress={() => { setOpen(false); setAmountText(''); setNoteText(''); }} style={{ flex: 1 }} />
            <AppButton label="Aplicar vale" onPress={apply} disabled={!!problem} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: Colors.light.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: Colors.light.border, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '700', color: Colors.light.text },
  note: { fontSize: 13, color: Colors.light.textSecondary },
  using: { fontSize: 14, fontWeight: '700' },
  warn: { fontSize: 13, color: Colors.light.warning, fontWeight: '600' },
});
