/**
 * "De onde saiu o dinheiro" da compra de mercadoria (Nova Entrada e entrada já lançada).
 *
 * Só aparece depois que o Financeiro da loja foi implantado. Escolher a conta faz o saldo dela cair sozinho, na hora, pelo
 * que a mercadoria custou (peças x custo menos desconto). Frete e outras despesas têm o próprio "Pago com".
 */
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import { Ionicons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import { useFinanceAccounts } from '@/hooks/useFinanceAccounts';
import { useAuthStore } from '@/store/authStore';
import { isAdminRole } from '@/utils/roles';
import { formatCurrency } from '@/utils/format';
import { Colors, theme } from '@/constants/Colors';
import { splitPurchase } from '@/utils/purchaseSplit';
import { useBrandingColors } from '@/store/brandingStore';
import { FitText } from '@/components/ui/PriceDisplay';

/**
 * Uma opção da escolha (só uma marcada): marcada = borda e fundo da loja + visto; tocar de novo NÃO desmarca.
 * `block`: linha inteira, uma por linha, todas da mesma largura (lista de contas com nome longo e saldo).
 * `detail`: o valor à direita da linha (o saldo da conta), em vermelho quando `negative`.
 */
export function Choice({ on, label, a11y, onPress, block, detail, negative }: {
  on: boolean; label: string; a11y?: string; onPress: () => void; block?: boolean; detail?: string; negative?: boolean;
}) {
  const brand = useBrandingColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: on }} aria-checked={on}
      accessibilityLabel={a11y ?? (detail ? `${label}, ${detail}` : label)}
      style={({ pressed }) => [styles.choice, block && styles.choiceBlock, on && { borderColor: brand.primary, backgroundColor: brand.primary + '14' }, pressed && { opacity: 0.75 }]}>
      <Ionicons name={on ? 'checkmark-circle' : 'ellipse-outline'} size={block ? 20 : 18} color={on ? brand.primary : Colors.light.textTertiary} />
      <Text style={[styles.choiceText, block && styles.choiceLabelBlock, on && { color: brand.primary, fontWeight: theme.fontWeight.bold }]}>{label}</Text>
      {!!detail && (
        <FitText size={theme.fontSize.sm} minSize={12}
          style={[styles.choiceDetail, negative && { color: Colors.light.error }]}>{detail}</FitText>
      )}
    </Pressable>
  );
}

export interface PurchasePayment {
  accountId: number | null;
  /** Pago por fora das contas do app (ex.: dinheiro pessoal): não tira de nenhuma conta. */
  outside: boolean;
  /** Gaveta + banco: a gaveta paga tudo o que tiver e `accountId` (um banco) paga o resto. */
  withCash?: boolean;
}

export const NO_PURCHASE_PAYMENT: PurchasePayment = { accountId: null, outside: false, withCash: false };

interface Props {
  value: PurchasePayment;
  onChange: (next: PurchasePayment) => void;
  /** O que a mercadoria custa (peças x custo menos desconto), para mostrar quanto sobra na conta. */
  amount: number;
  /** Dia da compra (AAAA-MM-DD): se for antes de o app começar a contar, o dinheiro dela já está no saldo de partida. */
  entryDate?: string;
  /** Texto do título (padrão: "De onde saiu o dinheiro"). */
  title?: string;
  /** Mostra o bloco dentro de um cartão, igual aos outros cartões da tela (ex.: Concluir compra). */
  asCard?: boolean;
  /** Sem título: a janela que abriu o bloco já faz a pergunta no cabeçalho (evita a mesma frase duas vezes). */
  hideTitle?: boolean;
}

export default function PurchasePaidFrom({ value, onChange, amount, entryDate, title = 'De onde saiu o dinheiro', asCard, hideTitle }: Props) {
  const { data: finance } = useFinanceAccounts();
  const isAdmin = isAdminRole(useAuthStore((s) => s.user?.role));
  // o gerente lança a compra, mas saldo de conta é só do administrador: diz o que acontece em vez de sumir com a pergunta
  if (!isAdmin) {
    return asCard ? (
      <View style={styles.card} testID="purchase-paid-from-later">
        <Text style={styles.cardTitle}>{title}</Text>
        <Text style={styles.helpFlat}>Quem escolhe a conta é o administrador da loja. Se a loja usa o Financeiro, esta compra fica esperando por ele em “Compras sem conta”.</Text>
      </View>
    ) : null;
  }
  if (!finance?.started) return null;
  const accounts = finance.accounts.filter((a) => a.kind !== 'card');
  if (accounts.length === 0) return null;
  const beforeStart = !!entryDate && !!finance.start_date && entryDate < finance.start_date;

  const chosen = accounts.find((a) => a.id === value.accountId) || null;
  const cash = accounts.find((a) => a.kind === 'cash') || null;
  const withCash = !!value.withCash && !!chosen && chosen.kind === 'bank';
  const split = withCash && cash ? splitPurchase(amount, cash.balance, chosen!.balance) : null;
  const left = chosen ? chosen.balance - amount : 0;
  const tooMuch = !!chosen && chosen.kind === 'cash' && amount > 0 && left < 0;

  const pick = (next: PurchasePayment) => onChange(next);

  return (
    <View style={asCard ? styles.card : styles.wrap} testID="purchase-paid-from">
      {!hideTitle && <Text style={asCard ? styles.cardTitle : styles.label}>{title}</Text>}
      <View style={styles.chips}>
        {accounts.map((a) => {
          const on = value.accountId === a.id && !value.outside && !value.withCash;
          return (
            <Choice key={a.id} block on={on} label={a.name} detail={formatCurrency(a.balance)} negative={a.balance < 0}
              a11y={`Pago com ${a.name}, saldo ${formatCurrency(a.balance)}`}
              onPress={() => pick({ accountId: a.id, outside: false, withCash: false })} />
          );
        })}
        {cash && accounts.filter((a) => a.kind === 'bank').map((b) => {
          const on = value.accountId === b.id && !!value.withCash && !value.outside;
          return (
            <Choice key={`cash-${b.id}`} block on={on} label={`${b.name} + Caixa (gaveta)`} a11y={`Pago com o dinheiro do caixa e o resto de ${b.name}`}
              onPress={() => pick({ accountId: b.id, outside: false, withCash: true })} />
          );
        })}
        <Choice block on={value.outside} label="Não saiu das contas do app"
          onPress={() => pick({ accountId: null, outside: true, withCash: false })} />
        <Choice block on={!value.outside && !value.accountId} label="Escolher depois"
          a11y="Escolher a conta depois: a compra fica em Compras sem conta"
          onPress={() => pick(NO_PURCHASE_PAYMENT)} />
      </View>
      {beforeStart ? (
        <Text style={styles.help}>
          Esta compra é de antes de o app começar a contar: o dinheiro dela já está dentro do saldo de partida, então
          nada é descontado.
        </Text>
      ) : split && cash ? (
        <Text style={styles.help}>
          {split.cash > 0
            ? `Sai ${formatCurrency(split.cash)} da Gaveta (tudo o que ela tem para esta compra) e ${formatCurrency(split.bank)} de ${chosen!.name}. A gaveta fica em ${formatCurrency(split.cashLeft)} e ${chosen!.name} em ${formatCurrency(split.bankLeft)}. Se precisar, lance dinheiro no caixa depois.`
            : `A gaveta está sem dinheiro: sai tudo de ${chosen!.name} (${formatCurrency(split.bank)}).`}
        </Text>
      ) : tooMuch ? (
        <Text style={[styles.help, { color: Colors.light.error }]}>
          {`A gaveta tem ${formatCurrency(chosen!.balance)} e esta compra custa ${formatCurrency(amount)}. Escolha "banco + Caixa (gaveta)" (a gaveta paga o que tiver e o banco paga o resto) ou só o banco.`}
        </Text>
      ) : chosen ? (
        <Text style={styles.help}>
          {`Sai ${formatCurrency(amount)} de ${chosen.name} e o saldo fica em ${formatCurrency(left)}. O desconto do fornecedor já está abatido. Passagem e frete têm a própria escolha de conta.`}
        </Text>
      ) : value.outside ? (
        <Text style={styles.help}>Não desconta de nenhuma conta. Use quando você pagou com dinheiro que não é da loja.</Text>
      ) : (
        <Text style={styles.help}>
          Escolha a conta para o saldo cair sozinho. Sem escolher, o saldo das contas não desconta esta compra e ela fica
          na lista "Compras sem conta" do Financeiro.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: theme.spacing.md },
  // mesmo cartão e mesmo título dos outros blocos da tela Concluir compra (mobile/app/receber/index.tsx)
  card: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: Colors.light.border, gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  label: { fontSize: theme.fontSize.md, fontWeight: theme.fontWeight.semibold, color: Colors.light.text, marginBottom: theme.spacing.sm },
  chips: { gap: theme.spacing.sm },   // uma opção por linha, todas da mesma largura
  choice: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, borderRadius: 10,
    borderWidth: 1.5, borderColor: Colors.light.border, backgroundColor: Colors.light.card },
  choiceBlock: { alignSelf: 'stretch', gap: 10, minHeight: 48, paddingHorizontal: 14 },
  choiceText: { fontSize: theme.fontSize.sm, color: Colors.light.text },
  choiceLabelBlock: { flex: 1 },
  choiceDetail: { fontWeight: theme.fontWeight.semibold, color: Colors.light.textSecondary, textAlign: 'right' },
  help: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, marginTop: theme.spacing.sm },
  helpFlat: { fontSize: theme.fontSize.sm, color: Colors.light.textSecondary, lineHeight: 20 },
});
