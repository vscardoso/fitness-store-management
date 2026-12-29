/**
 * Gaveta da loja: UM número (quanto tem na gaveta agora, o mesmo da conta Gaveta do Financeiro) e duas ações sempre à mão,
 * Colocar e Tirar, com ou sem caixa aberto. "Tirar" faz uma pergunta só: para onde vai o dinheiro (banco, pagar algo, guardar).
 * O caixa do turno é opcional e serve para CONFERIR: conta o dinheiro, compara com o sistema e mostra as vendas em dinheiro.
 * PIX e cartão não vão para a gaveta: aparecem à parte só para conferir com a maquininha e o banco.
 */
import React, { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { TextInput } from 'react-native-paper';
import AppButton from '@/components/ui/AppButton';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import PageHeader from '@/components/layout/PageHeader';
import BottomSheet from '@/components/ui/BottomSheet';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useAuth } from '@/hooks/useAuth';
import { Line, ClosedSummary, diffColor } from '@/components/cash/CashParts';
import { isAdminRole, isManagerRole } from '@/utils/roles';
import { formatCurrency, formatDateTime } from '@/utils/format';
import { parseApiError } from '@/utils/apiError';
import { differenceText, moneyInput, parseMoneyBr } from '@/utils/cashMoney';
import {
  addCashMovement,
  closeCash,
  getCashCurrent,
  openCash,
  type CashSession,
  type DrawerAlignment,
  type MovementKind,
} from '@/services/cashService';
import { announceHeld } from '@/services/bankApproval';
import { useDesktopContentStyle, useIsDesktop } from '@/hooks/useLayout';
import { getFinanceOverview } from '@/services/financeService';
import { goBackOr } from '@/utils/navBack';

// Uma pergunta só ("para onde vai" / "de onde vem"): cada resposta já é o motivo que o servidor guarda (REASONS em
// app/services/cash_register_service.py) e, quando é um banco, a conta da transferência.
type Dest = { key: string; label: string; reason: string; accountId: number | null };
const SUPPLY_FIXED: Dest[] = [
  { key: 'aporte', label: 'De fora (do bolso)', reason: 'aporte', accountId: null },
  { key: 'troco', label: 'Troco para o caixa', reason: 'troco', accountId: null },
];
const WITHDRAWAL_FIXED: Dest[] = [
  { key: 'pagamento', label: 'Pagar algo', reason: 'pagamento', accountId: null },
  { key: 'guardar', label: 'Guardar fora da gaveta', reason: 'guardar', accountId: null },
  { key: 'outro', label: 'Outro', reason: 'outro', accountId: null },
];

const METHOD_LABEL: Record<string, string> = {
  pix: 'PIX',
  debit_card: 'Cartão de débito',
  credit_card: 'Cartão de crédito',
  bank_transfer: 'Transferência',
  installments: 'Parcelado',
  on_account: 'Crediário',
  loyalty_points: 'Pontos de fidelidade',
  voucher: 'Vale-compras',
};

export default function CashScreen() {
  const desktopContent = useDesktopContentStyle();
  const isDesktop = useIsDesktop();
  const router = useRouter();
  const brand = useBrandingColors();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const manager = isManagerRole(user?.role);
  // loja que já funcionava: gaveta, bancos e contas a pagar entram pela implantação do financeiro
  const { data: finance } = useQuery({ queryKey: ['finance'], queryFn: getFinanceOverview, enabled: isAdminRole(user?.role) });

  const [openAmount, setOpenAmount] = useState('');
  const [openNote, setOpenNote] = useState('');
  const [openReason, setOpenReason] = useState('');
  const [closeReason, setCloseReason] = useState('');
  const [aligned, setAligned] = useState<{ text: string; warn: boolean } | null>(null);
  const [moveKind, setMoveKind] = useState<MovementKind | null>(null);
  const [moveAmount, setMoveAmount] = useState('');
  const [moveDest, setMoveDest] = useState('');
  const [moveNote, setMoveNote] = useState('');
  const [showOpen, setShowOpen] = useState(false);
  const [done, setDone] = useState('');
  const [closing, setClosing] = useState(false);
  const [counted, setCounted] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [closed, setClosed] = useState<CashSession | null>(null);
  const [error, setError] = useState('');

  const { data, isLoading, isRefetching, refetch } = useQuery({
    queryKey: ['cash', 'current'],
    queryFn: getCashCurrent,
    refetchInterval: 15_000, // as vendas em dinheiro mudam o esperado
  });
  const session = data?.session ?? null;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['cash'] });
  const fail = (e: unknown) => setError(parseApiError(e) || 'Não foi possível concluir. Tente de novo.');

  // Depois de abrir ou fechar contando diferente do esperado: diz o que aconteceu com a gaveta do Financeiro
  const showAlignment = (al?: DrawerAlignment) => {
    setAligned(null);
    if (!al || al.difference === 0) return;
    if (al.approval) {
      announceHeld({ approval_required: true, approval: al.approval as any,
        message: 'O caixa foi registrado com o valor que você contou. O acerto da gaveta no Financeiro só vale quando outro administrador aprovar.' });
      setAligned({ text: `Falta outro administrador aprovar o acerto da gaveta (${formatCurrency(al.difference)}).`, warn: true });
    } else if (al.applied) {
      setAligned({ text: `A gaveta no Financeiro foi acertada pela sua contagem (${al.difference > 0 ? '+' : '-'} ${formatCurrency(Math.abs(al.difference))}).`, warn: false });
    } else if (al.error) {
      setAligned({ text: `O caixa foi registrado, mas a gaveta no Financeiro não foi acertada: ${al.error}`, warn: true });
    }
  };

  const open = useMutation({
    mutationFn: () => openCash(parseMoneyBr(openAmount) ?? 0, openNote.trim(), openReason.trim()),
    onSuccess: (s) => {
      showAlignment(s.drawer_alignment);
      setOpenAmount('');
      setOpenNote('');
      setOpenReason('');
      setClosed(null);
      setError('');
      refresh();
    },
    onError: fail,
  });
  const move = useMutation({
    mutationFn: () => addCashMovement(moveKind as MovementKind, parseMoneyBr(moveAmount) as number, chosenDest?.reason ?? 'outro', moveNote.trim(), chosenDest?.accountId ?? null),
    onSuccess: (r: any) => {
      const now = r?.drawer?.started ? r.drawer.expected : r?.session?.expected_amount;
      setDone(`${moveKind === 'supply' ? 'Colocado' : 'Tirado'}: ${formatCurrency(parseMoneyBr(moveAmount) ?? 0)}${chosenDest ? ` (${chosenDest.label})` : ''}.${typeof now === 'number' ? ` Agora há ${formatCurrency(now)} na gaveta.` : ''}`);
      setMoveKind(null);
      setError('');
      queryClient.invalidateQueries();
    },
    onError: fail,
  });
  const close = useMutation({
    mutationFn: () => closeCash(parseMoneyBr(counted) as number, closeNote.trim(), closeReason.trim() || closeNote.trim()),
    onSuccess: (s) => {
      showAlignment(s.drawer_alignment);
      setClosing(false);
      setClosed(s);
      setCounted('');
      setCloseNote('');
      setCloseReason('');
      setError('');
      refresh();
    },
    onError: fail,
  });

  const startMove = (kind: MovementKind) => {
    setMoveKind(kind);
    setMoveAmount('');
    setMoveDest('');
    setMoveNote('');
    setDone('');
    setError('');
  };
  // bancos do Financeiro para onde a retirada vai (depósito) / de onde o reforço vem (saque)
  const otherAccounts = finance?.started ? finance.accounts.filter((a) => a.kind === 'bank') : [];
  const banks: Dest[] = otherAccounts.map((a) => (
    moveKind === 'supply'
      ? { key: `bank:${a.id}`, label: `Do ${a.name}`, reason: 'aporte', accountId: a.id }
      : { key: `bank:${a.id}`, label: `Depositar no ${a.name}`, reason: 'sangria', accountId: a.id }
  ));
  const dests: Dest[] = moveKind === 'supply' ? [...SUPPLY_FIXED, ...banks] : [...banks, ...WITHDRAWAL_FIXED];
  const chosenDest = dests.find((d) => d.key === moveDest) ?? null;

  const openValue = parseMoneyBr(openAmount);
  const moveValue = parseMoneyBr(moveAmount);
  const countedValue = parseMoneyBr(counted);
  // a gaveta no Financeiro: o que o sistema espera nela. Contar diferente exige motivo; acima de R$ 10 outro administrador aprova.
  const drawerExpected = data?.drawer?.started ? data.drawer.expected : null;
  const openDiff = drawerExpected != null && openValue !== null ? Math.round((openValue - drawerExpected) * 100) / 100 : 0;
  const closeDiff = drawerExpected != null && countedValue !== null ? Math.round((countedValue - drawerExpected) * 100) / 100 : 0;
  const openReasonMin = Math.abs(openDiff) > 10 ? 20 : 5;
  const closeReasonMin = Math.abs(closeDiff) > 10 ? 20 : 5;
  const openReasonShort = openDiff !== 0 && openReason.trim().length < openReasonMin;
  const closeReasonShort = closeDiff !== 0 && (closeReason.trim() || closeNote.trim()).length < closeReasonMin;
  // UM número para a gaveta: o do Financeiro quando ele está implantado (o mesmo da conta Gaveta); senão, o do turno
  const hasDrawer = !!session || drawerExpected != null;
  const drawerNow = session ? (drawerExpected != null ? drawerExpected : session.expected_amount) : drawerExpected;
  const drawerOther = drawerExpected != null ? (data?.drawer?.other ?? 0) : 0;
  const liveDiff = session && drawerNow !== null && countedValue !== null ? differenceText(countedValue - drawerNow, formatCurrency) : null;
  const others = useMemo(() => Object.entries(session?.other_methods ?? {}), [session]);

  const sheetOpen = moveKind !== null || closing;
  const subtitle = session
    ? `Conferência aberta desde ${formatDateTime(session.opened_at)}${session.opened_by ? ` por ${session.opened_by}` : ''}`
    : 'Sem conferência aberta';

  // O número da gaveta e as duas ações sempre à mão; a conferência (caixa do turno) é um passo à parte, opcional
  const hero = hasDrawer && (
    <View style={styles.card} testID="cash-expected">
      <Text style={styles.eyebrow}>NA GAVETA AGORA</Text>
      <Text style={styles.big}>{formatCurrency(drawerNow ?? 0)}</Text>
      {!!session && <Text style={styles.small}>{session.sales_count} venda{session.sales_count === 1 ? '' : 's'} desde que a conferência abriu</Text>}
      <View style={styles.actions}>
        <AppButton label="Colocar" variant="secondary" icon="add" onPress={() => startMove('supply')} style={styles.flex} />
        <AppButton label="Tirar" variant="secondary" icon="remove" onPress={() => startMove('withdrawal')} style={styles.flex} />
      </View>
      {!!done && <Text style={[styles.note, { color: Colors.light.success }]} testID="cash-done">{done}</Text>}
      {!!session && (
        <AppButton
          label="Conferir e fechar o caixa"
          variant="outlined"
          icon="lock-closed-outline"
          onPress={() => {
            setClosing(true);
            setCounted('');
            setCloseNote('');
            setError('');
          }}
          fullWidth
          style={styles.btn}
        />
      )}
    </View>
  );
  const details = session && (
    <>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>DE ONDE VEM ESTE VALOR</Text>
        <Line label="Dinheiro ao abrir" value={session.opening_amount} />
        <Line label="Vendas em dinheiro" value={session.cash_sales} plus />
        {(session.receivables_cash ?? 0) >= 0.005 && <Line label="Crediário recebido em dinheiro" value={session.receivables_cash ?? 0} plus />}
        <Line label="Devoluções pagas em dinheiro" value={session.cash_refunds} minus />
        <Line label="Dinheiro colocado" value={session.supplies} plus />
        <Line label="Dinheiro retirado" value={session.withdrawals} minus />
        {Math.abs(drawerOther) >= 0.005 && (
          <Line label="Pagamentos e acertos da gaveta no Financeiro" value={Math.abs(drawerOther)} plus={drawerOther > 0} minus={drawerOther < 0} />
        )}
      </View>

      {others.length > 0 && (
        <View style={styles.card}>
          <Text style={styles.eyebrow}>RECEBIDO DE OUTRAS FORMAS</Text>
          <Text style={styles.small}>Não vai para a gaveta: use para conferir com a maquininha e o banco.</Text>
          {others.map(([k, v]) => (
            <View key={k} style={styles.line}>
              <Text style={styles.lineLabel}>
                {METHOD_LABEL[k] ?? k} ({v.sales})
              </Text>
              <Text style={styles.lineValue}>{formatCurrency(v.amount)}</Text>
            </View>
          ))}
        </View>
      )}

      {session.movements.length > 0 && (
        <View style={styles.card}>
          <Text style={styles.eyebrow}>DINHEIRO COLOCADO E RETIRADO</Text>
          {session.movements.map((m) => (
            <View key={m.id} style={styles.line}>
              <View style={{ flex: 1 }}>
                <Text style={styles.lineLabel}>{m.reason_label}</Text>
                <Text style={styles.small}>
                  {formatDateTime(m.created_at)}
                  {m.created_by ? ` · ${m.created_by}` : ''}
                  {m.note ? ` · ${m.note}` : ''}
                </Text>
              </View>
              <Text style={[styles.lineValue, { color: m.kind === 'supply' ? Colors.light.success : Colors.light.error }]}>
                {m.kind === 'supply' ? '+' : '-'} {formatCurrency(m.amount)}
              </Text>
            </View>
          ))}
        </View>
      )}
    </>
  );

  return (
    <View style={styles.container}>
      <PageHeader
        title="Caixa da gaveta"
        subtitle={subtitle}
        showBackButton
        onBack={() => goBackOr(router, isAdminRole(user?.role) ? '/finance' : '/(tabs)/more')}
        rightActions={manager ? [{ icon: 'time-outline', onPress: () => router.push('/cash/history' as any) }] : undefined}
      />
      <ScrollView
        contentContainerStyle={[styles.content, desktopContent]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} />}
      >
        {!!error && !sheetOpen && <Text style={styles.error}>{error}</Text>}

        {!!aligned && (
          <Text style={[styles.note, { color: aligned.warn ? Colors.light.warningDark : Colors.light.success }]} testID="cash-aligned">{aligned.text}</Text>
        )}

        {closed && !session && (
          <View style={styles.card}>
            <ClosedSummary s={closed} title="Caixa fechado" />
          </View>
        )}

        {!isLoading && !session && hasDrawer && hero}

        {!isLoading && !session && hasDrawer && !showOpen && (
          <View style={styles.card}>
            <Text style={styles.title}>Conferir a gaveta</Text>
            <Text style={styles.note}>Opcional. Conte o dinheiro e compare com o sistema; dali em diante o app mostra as vendas em dinheiro do turno.</Text>
            <AppButton label="Abrir o caixa do turno" variant="outlined" icon="lock-open-outline" onPress={() => setShowOpen(true)} fullWidth style={styles.btn} />
          </View>
        )}

        {!isLoading && !session && (!hasDrawer || showOpen) && (
          <View style={styles.card}>
            <Text style={styles.title}>Abrir o caixa do turno</Text>
            <Text style={styles.note}>Conte o dinheiro da gaveta e informe. Dali em diante o app soma as vendas em dinheiro.</Text>
            {drawerExpected != null && (
              <Text style={styles.note} testID="cash-drawer-expected">
                {`Pelo Financeiro, a gaveta deveria ter ${formatCurrency(drawerExpected)}. Conte o dinheiro e digite o que tem de verdade.`}
              </Text>
            )}
            {data?.last_closed && (
              <Text style={styles.small}>
                Último caixa fechou com {formatCurrency(data.last_closed.counted_amount)} ({formatDateTime(data.last_closed.closed_at)}).
              </Text>
            )}
            <TextInput
              mode="outlined"
              label="Dinheiro na gaveta (R$)"
              value={openAmount}
              onChangeText={(t) => setOpenAmount(moneyInput(t))}
              keyboardType="decimal-pad"
              placeholder="0,00"
              style={styles.input}
            />
            {openDiff !== 0 && (
              <>
                <Text style={[styles.diff, { color: Colors.light.warningDark }]}>
                  {`${openDiff > 0 ? 'Sobrou' : 'Faltou'} ${formatCurrency(Math.abs(openDiff))} em relação ao Financeiro.`}
                </Text>
                <TextInput mode="outlined" label={`Motivo da diferença (mínimo ${openReasonMin} letras)`} value={openReason} onChangeText={setOpenReason} style={styles.input} />
                <Text style={styles.small}>
                  {Math.abs(openDiff) > 10
                    ? 'Diferença acima de R$ 10: o caixa abre com o que você contou. Se a loja tem outro administrador, ele precisa aprovar o acerto da gaveta no Financeiro; se só há um, vale na hora.'
                    : 'O caixa abre com o que você contou e a gaveta no Financeiro é acertada na hora, com este motivo.'}
                </Text>
              </>
            )}
            <TextInput mode="outlined" label="Observação (opcional)" value={openNote} onChangeText={setOpenNote} style={styles.input} />
            <AppButton
              label="Abrir caixa"
              onPress={() => open.mutate()}
              disabled={openValue === null || openReasonShort || open.isPending}
              loading={open.isPending}
              fullWidth
              style={styles.btn}
            />
            {isAdminRole(user?.role) && finance && !finance.started && (
              <TouchableOpacity onPress={() => router.push('/finance' as any)} accessibilityRole="link" style={styles.financeLink}>
                <Text style={[styles.small, { color: brand.primary, fontWeight: theme.fontWeight.bold }]}>
                  A loja já funcionava? Lance também os bancos, a maquininha e as contas a pagar em Caixa e contas.
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}

        {!!session && (isDesktop ? (
          <View style={styles.columns}>
            <View style={styles.col}>{hero}</View>
            <View style={styles.col}>{details}</View>
          </View>
        ) : (
          <>
            {hero}
            {details}
          </>
        ))}
      </ScrollView>

      <BottomSheet
        visible={moveKind !== null}
        onDismiss={() => setMoveKind(null)}
        title={moveKind === 'supply' ? 'Colocar dinheiro na gaveta' : 'Tirar dinheiro da gaveta'}
        subtitle={hasDrawer ? `Agora há ${formatCurrency(drawerNow ?? 0)} na gaveta` : undefined}
        icon={moveKind === 'supply' ? 'add-circle-outline' : 'remove-circle-outline'}
        actions={[
          { label: 'Cancelar', variant: 'secondary', onPress: () => setMoveKind(null) },
          {
            label: 'Confirmar',
            onPress: () => move.mutate(),
            loading: move.isPending,
            disabled: moveValue === null || moveValue <= 0 || !chosenDest || move.isPending,
          },
        ]}
      >
        <TextInput
          mode="outlined"
          label="Valor (R$)"
          value={moveAmount}
          onChangeText={(t) => setMoveAmount(moneyInput(t))}
          keyboardType="decimal-pad"
          placeholder="0,00"
          style={styles.input}
        />
        <Text style={styles.label}>{moveKind === 'supply' ? 'De onde vem o dinheiro?' : 'Para onde vai o dinheiro?'}</Text>
        <View style={styles.chips}>
          {dests.map((d) => (
            <TouchableOpacity
              key={d.key}
              onPress={() => setMoveDest(d.key)}
              style={[styles.chip, moveDest === d.key && { backgroundColor: brand.primary, borderColor: brand.primary }]}
            >
              <Text style={[styles.chipText, moveDest === d.key && { color: Colors.light.white }]}>{d.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        {chosenDest?.accountId != null && (
          <Text style={styles.small}>
            {moveKind === 'supply'
              ? 'O valor sai dessa conta e entra na gaveta no Financeiro.'
              : 'O valor sai da gaveta e entra no banco no Financeiro. Não precisa transferir de novo.'}
          </Text>
        )}
        <TextInput mode="outlined" label="Observação (opcional)" value={moveNote} onChangeText={setMoveNote} style={styles.input} />
        {moveValue !== null && moveValue > 0 && !chosenDest && (
          <Text style={styles.note} testID="cash-move-missing">
            {moveKind === 'supply' ? 'Falta escolher de onde vem o dinheiro.' : 'Falta escolher para onde vai o dinheiro.'}
          </Text>
        )}
        {!!error && <Text style={styles.error}>{error}</Text>}
      </BottomSheet>

      <BottomSheet
        visible={closing}
        onDismiss={() => setClosing(false)}
        title="Conferir e fechar o caixa"
        subtitle={session ? `O sistema espera ${formatCurrency(drawerNow ?? session.expected_amount)}` : undefined}
        icon="lock-closed-outline"
        actions={[
          { label: 'Cancelar', variant: 'secondary', onPress: () => setClosing(false) },
          { label: 'Fechar caixa', onPress: () => close.mutate(), loading: close.isPending, disabled: countedValue === null || closeReasonShort || close.isPending },
        ]}
      >
        <Text style={styles.note}>Conte o dinheiro que está na gaveta e informe o valor. Depois de fechar, o resultado não muda mais.</Text>
        <TextInput
          mode="outlined"
          label="Dinheiro contado (R$)"
          value={counted}
          onChangeText={(t) => setCounted(moneyInput(t))}
          keyboardType="decimal-pad"
          placeholder="0,00"
          style={styles.input}
        />
        {liveDiff && <Text style={[styles.diff, { color: diffColor(liveDiff.kind) }]}>{liveDiff.text}</Text>}
        {closeDiff !== 0 && (
          <>
            <Text style={[styles.small, { color: Colors.light.warningDark }]}>
              {Math.abs(closeDiff) > 10
                ? 'Diferença acima de R$ 10: se a loja tem outro administrador, ele precisa aprovar o acerto da gaveta; se só há um, vale na hora.' : 'A gaveta é acertada na hora, com o motivo.'}
            </Text>
            <TextInput mode="outlined" label={`Motivo da diferença (mínimo ${closeReasonMin} letras)`} value={closeReason} onChangeText={setCloseReason} style={styles.input} />
          </>
        )}
        <TextInput mode="outlined" label="Observação (ex.: motivo da diferença)" value={closeNote} onChangeText={setCloseNote} style={styles.input} />
        {!!error && <Text style={styles.error}>{error}</Text>}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  financeLink: { paddingVertical: 8 },
  container: { flex: 1, backgroundColor: Colors.light.background },
  content: { padding: 16, paddingBottom: 48 },
  columns: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  col: { flex: 1, minWidth: 0 },
  card: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: Colors.light.border },
  title: { fontSize: theme.fontSize.base, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  eyebrow: { fontSize: 11, fontWeight: theme.fontWeight.extrabold, letterSpacing: 1, color: Colors.light.textSecondary },
  big: { fontSize: 34, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text, marginTop: 4 },
  note: { fontSize: 13, lineHeight: 19, color: Colors.light.textSecondary, marginTop: 6 },
  small: { fontSize: 12, color: Colors.light.textSecondary, marginTop: 4 },
  error: { color: Colors.light.error, marginTop: 6, marginBottom: 6, lineHeight: 19 },
  input: { marginTop: 10, backgroundColor: Colors.light.card },
  btn: { marginTop: 12 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  flex: { flex: 1 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: 1, borderTopColor: Colors.light.border },
  lineLabel: { flex: 1, fontSize: 14, color: Colors.light.text },
  lineValue: { fontSize: 14, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: Colors.light.border, backgroundColor: Colors.light.card },
  chipText: { fontSize: 13, color: Colors.light.text },
  diff: { fontSize: 20, fontWeight: theme.fontWeight.extrabold, marginTop: 10, marginBottom: 4 },
  label: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.text, marginTop: 10 },
});
