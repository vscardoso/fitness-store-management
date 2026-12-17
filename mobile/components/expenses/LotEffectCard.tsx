/**
 * "O que muda no custo das peças": o efeito de um gasto de lote (frete, passagem, taxa) nas peças daquele lote.
 * Os números vêm do servidor (GET /expenses/lot-effect); aqui só se mostra. Serve para três momentos:
 *  - antes de lançar (`add`), com o que acontece no saldo da conta escolhida;
 *  - olhando uma despesa que já existe (`add`: o que ela faz hoje);
 *  - antes de apagar (`remove`).
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import AppCard from '@/components/ui/AppCard';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { Colors, theme } from '@/constants/Colors';
import { useLotEffect } from '@/hooks/useLotEffect';
import { formatCurrency } from '@/utils/format';
import { accountEffectLine, lotEffectLines, type LotEffectMode } from '@/utils/lotEffect';

interface Props {
  entryId: number | null | undefined;
  amount: number;
  mode: LotEffectMode;
  /** Nome da conta de onde saiu (ou vai sair) o dinheiro; vazio = sem conta. */
  accountName?: string | null;
  /** Financeiro ligado: só então existe "conta" para falar. */
  financeStarted?: boolean;
  /** Despesa paga por banco: apagar vira pedido para os administradores (o saldo só volta depois). */
  needsApproval?: boolean;
  title?: string;
}

export default function LotEffectCard({ entryId, amount, mode, accountName, financeStarted = false, needsApproval = false, title = 'O que muda no custo das peças' }: Props) {
  const q = useLotEffect(entryId, amount);
  if (!entryId || !(amount > 0)) return null;
  const lines = q.data ? lotEffectLines(q.data, mode, formatCurrency) : [];
  const account = accountEffectLine(mode, accountName, amount, formatCurrency, financeStarted, needsApproval);
  const noAccountWarn = mode === 'add' && financeStarted && !accountName;
  return (
    <View testID="lot-effect-card">
      <AppCard tone="info" flat>
        <View style={styles.head}>
          <Ionicons name="layers-outline" size={18} color={Colors.light.info} />
          <Text style={styles.title}>{title}</Text>
        </View>
        {q.isError ? (
          <Text style={styles.text}>Não foi possível calcular o efeito agora. O gasto pode ser lançado do mesmo jeito.</Text>
        ) : !q.data ? (
          <ScreenLoader compact />
        ) : (
          <View style={styles.lines}>
            {lines.map((l, i) => <Text key={i} style={styles.text}>{l}</Text>)}
            {!!account && <Text style={[styles.text, noAccountWarn && styles.warn]} testID="lot-effect-account">{account}</Text>}
          </View>
        )}
      </AppCard>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  lines: { gap: 6 },
  text: { fontSize: theme.fontSize.sm, lineHeight: 19, color: Colors.light.text },
  warn: { color: Colors.light.warningDark, fontWeight: theme.fontWeight.semibold },
});
