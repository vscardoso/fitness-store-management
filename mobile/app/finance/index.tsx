/**
 * Financeiro: uma tela que diz o que fazer agora.
 *  - Dinheiro agora: total e um quadro por conta (gaveta, bancos, maquininha a receber) e o botão Transferir.
 *  - Precisa de você: só o que existe (compras sem conta, repasse da maquininha, crediário vencido, despesa vencida), uma ação por linha.
 *    Compras sem conta e repasse abrem o cartão completo no mesmo lugar.
 *  - Entradas e saídas, O mês e a Previsão (recolhida) levam às telas de detalhe.
 * No notebook (1024 px ou mais) vira duas colunas: dinheiro e pendências à esquerda, atalhos à direita.
 * Os números vêm do servidor: saldos e previsões em `GET /finance/accounts`, contas a pagar em `/finance/payables`.
 */
import React, { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import AppButton from '@/components/ui/AppButton';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';

import PageHeader from '@/components/layout/PageHeader';
import CashStatusCard from '@/components/cash/CashStatusCard';
import FiadoProjectionCard from '@/components/finance/FiadoProjectionCard';
import CardScheduleCard from '@/components/finance/CardScheduleCard';
import PendingPurchasesCard from '@/components/finance/PendingPurchasesCard';
import PurchasePaymentResultCard from '@/components/finance/PurchasePaymentResultCard';
import ReconciliationCard from '@/components/finance/ReconciliationCard';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useDesktopContentStyle, useIsDesktop } from '@/hooks/useLayout';
import { useAuth } from '@/hooks/useAuth';
import { isAdminRole } from '@/utils/roles';
import { formatCurrency } from '@/utils/format';
import { parseApiError } from '@/utils/apiError';
import { getFinanceOverview, listPayables, type FinanceAccount } from '@/services/financeService';
import { getCashCurrent } from '@/services/cashService';
import { getApprovalsSummary } from '@/services/bankApproval';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { FitText } from '@/components/ui/PriceDisplay';
import { ACCOUNT_GAP, accountColumns, accountTileWidth } from '@/utils/accountGrid';
import { accountHint as accountHintText, hintForSpeech } from '@/utils/accountHint';
import { plural, pluralWord } from '@/utils/plural';

type IconName = keyof typeof Ionicons.glyphMap;

/** Atalho com o valor já dito por extenso (a receber, a pagar), em quadro de duas colunas. */
function Tile({ icon, title, value, note, warn, onPress, color }: {
  icon: IconName; title: string; value?: string; note: string; warn?: boolean; onPress: () => void; color: string;
}) {
  return (
    <TouchableOpacity style={styles.tile} onPress={onPress} activeOpacity={0.8} accessibilityRole="button"
      accessibilityLabel={`${title}${value ? `, ${value}` : ''}, ${note}`}>
      <View style={[styles.tileIcon, { backgroundColor: color + '18' }]}><Ionicons name={icon} size={18} color={color} /></View>
      <Text style={styles.tileTitle} numberOfLines={2}>{title}</Text>
      {!!value && <Text style={styles.tileValue}>{value}</Text>}
      <Text style={[styles.tileNote, warn && { color: Colors.light.error, fontWeight: theme.fontWeight.bold }]}>{note}</Text>
    </TouchableOpacity>
  );
}

/** Quadro de uma conta dentro de "Dinheiro agora": ícone, nome, valor e a frase da conta, tudo centralizado. */
function AccountTile({ account, hint, width, onPress }: { account: FinanceAccount; hint: string; width?: number; onPress: () => void }) {
  const brand = useBrandingColors();
  const icon: IconName = account.kind === 'cash' ? 'cash-outline' : account.kind === 'card' ? 'card-outline' : 'business-outline';
  return (
    <TouchableOpacity style={[styles.account, width ? { width } : styles.accountUnmeasured]} onPress={onPress} activeOpacity={0.8} accessibilityRole="button"
      accessibilityLabel={`${account.name}, ${formatCurrency(account.balance)}${hint ? `, ${hintForSpeech(hint)}` : ''}`}>
      <View style={[styles.accountIcon, { backgroundColor: brand.primary + '18' }]}><Ionicons name={icon} size={16} color={brand.primary} /></View>
      <View style={styles.accountNameBox}><Text style={styles.accountName} numberOfLines={2}>{account.name}</Text></View>
      <FitText style={[styles.accountValue, account.balance < 0 && { color: Colors.light.error }]} minSize={11}>{formatCurrency(account.balance)}</FitText>
      {!!hint && <Text style={[styles.accountHint, { color: brand.primary }]} numberOfLines={2}>{hint}</Text>}
    </TouchableOpacity>
  );
}

/** As contas em colunas iguais pela largura medida (utils/accountGrid.ts): nenhuma sozinha numa faixa larga, a última linha centralizada. */
function AccountGrid({ accounts, hintOf, onOpen }: { accounts: FinanceAccount[]; hintOf: (a: FinanceAccount) => string; onOpen: (a: FinanceAccount) => void }) {
  const [width, setWidth] = useState(0);
  const cols = accountColumns(width, accounts.length);
  const tileWidth = width > 0 ? accountTileWidth(width, cols) : undefined;
  return (
    <View style={styles.accountsRow} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      {accounts.map((a) => (
        <AccountTile key={a.id} account={a} hint={hintOf(a)} width={tileWidth} onPress={() => onOpen(a)} />
      ))}
    </View>
  );
}

/** Linha de "Precisa de você": resumo e uma ação. */
function TodoRow({ title, note, action, onPress, open }: { title: string; note: string; action: string; onPress: () => void; open?: boolean }) {
  return (
    <View style={styles.todo}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.todoTitle}>{title}</Text>
        {!open && <Text style={styles.todoNote}>{note}</Text>}
      </View>
      <AppButton variant="outlined" size="sm" label={open ? 'Fechar' : action} onPress={onPress} />
    </View>
  );
}

export default function FinanceHomeScreen() {
  const router = useRouter();
  const brand = useBrandingColors();
  const desktop = useDesktopContentStyle();
  const isDesktop = useIsDesktop();
  const { user } = useAuth();
  const admin = isAdminRole(user?.role);
  const { data, isLoading, refetch, isRefetching, error } = useQuery({ queryKey: ['finance'], queryFn: getFinanceOverview });
  const { data: payables } = useQuery({
    queryKey: ['finance-payables', 'open'], queryFn: () => listPayables('open'), enabled: !!data?.started,
  });
  const { data: cash } = useQuery({ queryKey: ['cash', 'current'], queryFn: getCashCurrent, refetchInterval: 30_000, enabled: !!data?.started });
  const { data: approvals } = useQuery({
    queryKey: ['finance-approvals-summary'], queryFn: getApprovalsSummary, enabled: !!data?.started, refetchInterval: 30_000,
  });
  const [openTodo, setOpenTodo] = useState<'purchases' | 'card' | null>(null);
  const [showForecast, setShowForecast] = useState(false);
  const go = (path: string) => router.push(path as any);

  if (isLoading) {
    return <ScreenLoader />;
  }

  const p = data?.projection;
  const pending = data?.purchases_pending;
  const card = data?.card_schedule ?? null;
  const cardDue = !!card && card.due_now > 0.004;
  const payOverdue = !!payables && payables.overdue_count > 0;
  const fiadoOverdue = !!p && p.fiado_overdue > 0.004;
  const approvalsForMe = admin ? (approvals?.waiting_for_me ?? 0) : 0;
  const todoCount = (pending && pending.count > 0 ? 1 : 0) + (cardDue ? 1 : 0) + (fiadoOverdue ? 1 : 0) + (payOverdue ? 1 : 0) + (approvalsForMe > 0 ? 1 : 0);

  // frase só quando diz algo que o nome e o ícone da conta não dizem (utils/accountHint.ts)
  const accountHint = (a: FinanceAccount): string =>
    accountHintText(a, { cashOpen: !!cash?.session, nextCard: card?.items?.[0] ?? null });

  // Bloco 1: dinheiro agora
  const money = (
    <View style={styles.hero} testID="finance-money-now">
      <Text style={[styles.eyebrow, styles.center]}>DINHEIRO AGORA</Text>
      <View style={styles.heroTop}>
        <FitText style={[styles.total, (data?.total ?? 0) < 0 && { color: Colors.light.error }]} minSize={20}>{formatCurrency(data?.total ?? 0)}</FitText>
        <TouchableOpacity onPress={() => go('/finance/accounts')} accessibilityRole="link" hitSlop={8}>
          <Text style={[styles.link, { color: brand.primary }]}>Contas e saldos ›</Text>
        </TouchableOpacity>
      </View>
      {(data?.accounts ?? []).some((a) => a.kind === 'card') && (
        <Text style={[styles.splitNote, styles.center]}>
          {`Disponível (gaveta e bancos): ${formatCurrency((data?.accounts ?? []).filter((a) => a.kind !== 'card').reduce((t, a) => t + a.balance, 0))}. A receber da maquininha: ${formatCurrency((data?.accounts ?? []).filter((a) => a.kind === 'card').reduce((t, a) => t + a.balance, 0))}. O total soma os dois.`}
        </Text>
      )}
      <AccountGrid accounts={data?.accounts ?? []} hintOf={accountHint} onOpen={(a) => go(a.kind === 'cash' ? '/cash' : '/finance/accounts')} />
      <AppButton variant="primary" size="md" fullWidth icon="swap-horizontal-outline" label="Transferir entre contas" onPress={() => go('/finance/accounts?transfer=1')} />
    </View>
  );

  // Bloco 2: precisa de você
  const todos = (
    <View style={styles.section} testID="finance-todo">
      <Text style={styles.eyebrow}>{todoCount > 0 ? `PRECISA DE VOCÊ · ${todoCount}` : 'PRECISA DE VOCÊ'}</Text>
      {todoCount === 0 && (
        <View style={styles.allGood}>
          <Ionicons name="checkmark-circle" size={22} color={Colors.light.success} />
          <Text style={styles.todoTitle}>Tudo em dia: nenhuma pendência de dinheiro.</Text>
        </View>
      )}
      {approvalsForMe > 0 && (
        <TodoRow title="Pedido para mexer no saldo do banco" note={`${plural(approvalsForMe, 'pedido', 'pedidos')} esperando o seu voto`}
          action="Ver pedidos" onPress={() => go('/finance/approvals')} />
      )}
      {!!pending && pending.count > 0 && (
        <>
          <TodoRow title="Compras sem conta" note={`${plural(pending.count, 'compra', 'compras')}, ${formatCurrency(pending.total)}, ainda não ${pluralWord(pending.count, 'saiu', 'saíram')} de nenhuma conta`}
            action="Descontar" open={openTodo === 'purchases'} onPress={() => setOpenTodo(openTodo === 'purchases' ? null : 'purchases')} />
          {openTodo === 'purchases' && <PendingPurchasesCard pending={pending} />}
        </>
      )}
      {cardDue && card && (
        <>
          <TodoRow title="Repasse da maquininha" note={`${formatCurrency(card.due_now)} já pode ir para ${card.bank_name ?? 'o banco'}`}
            action="Fazer repasse" open={openTodo === 'card'} onPress={() => setOpenTodo(openTodo === 'card' ? null : 'card')} />
          {openTodo === 'card' && <CardScheduleCard schedule={card} />}
        </>
      )}
      {fiadoOverdue && p && (
        <TodoRow title="Crediário vencido" note={`${formatCurrency(p.fiado_overdue)} de clientes que já passaram do prazo`} action="Receber" onPress={() => go('/finance/receivables')} />
      )}
      {payOverdue && payables && (
        <TodoRow title="Despesa vencida" note={`${plural(payables.overdue_count, 'conta', 'contas')}, ${formatCurrency(payables.overdue_total)}`} action="Pagar" onPress={() => go('/finance/payables')} />
      )}
    </View>
  );

  // Blocos 3 a 5: para onde ir
  const tiles = (
    <>
      <View style={styles.section}>
        <Text style={styles.eyebrow}>ENTRADAS E SAÍDAS</Text>
        <View style={styles.tiles}>
          <Tile icon="book-outline" color={Colors.light.warningDark} title="Crediário" onPress={() => go('/finance/receivables')}
            value={p ? formatCurrency(p.fiado_open) : undefined}
            note={fiadoOverdue ? `a receber · ${formatCurrency(p!.fiado_overdue)} vencido` : 'a receber'} warn={fiadoOverdue} />
          <Tile icon="receipt-outline" color={Colors.light.error} title="Despesas" onPress={() => go('/(tabs)/expenses')}
            value={payables ? formatCurrency(payables.open_total) : undefined}
            note={payOverdue ? `a pagar · ${plural(payables!.overdue_count, 'vencida', 'vencidas')}` : 'a pagar'} warn={payOverdue} />
          <Tile icon="swap-vertical-outline" color={Colors.light.info} title="Retiradas e empréstimos" note="sócia, empréstimo, fatura do cartão" onPress={() => go('/finance/entries')} />
          <Tile icon="warning-outline" color={Colors.light.errorDark} title="Prejuízos" note="perdas de estoque" onPress={() => go('/(tabs)/stock-losses')} />
          <Tile icon="shield-checkmark-outline" color={Colors.light.warningDark} title="Pedidos de aprovação"
            note={(approvals?.pending ?? 0) > 0 ? `${approvals!.pending} esperando aprovação` : 'mexer no saldo do banco'} warn={approvalsForMe > 0}
            onPress={() => go('/finance/approvals')} />
        </View>
      </View>
      <View style={styles.section}>
        <Text style={styles.eyebrow}>O MÊS</Text>
        <View style={styles.tiles}>
          <Tile icon="reader-outline" color={brand.primary} title="Relatório mensal" note="vendas, lucro, dinheiro e estoque, com PDF" onPress={() => go('/reports/monthly')} />
          <Tile icon="calendar-outline" color={brand.primary} title="Fechamento do mês" note="o dinheiro bate? compare o que deveria ter com o que tem" onPress={() => go('/finance/closing')} />
        </View>
      </View>
      {(!!p || (!!card && !cardDue)) && (
        <View style={styles.section}>
          <TouchableOpacity style={styles.forecastHead} onPress={() => setShowForecast((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: showForecast }}>
            <Text style={styles.forecastTitle}>Previsão e maquininha</Text>
            <Ionicons name={showForecast ? 'chevron-up' : 'chevron-down'} size={18} color={Colors.light.textSecondary} />
          </TouchableOpacity>
          {showForecast && (
            <>
              {!!card && !cardDue && <CardScheduleCard schedule={card} />}
              {!!p && <FiadoProjectionCard projection={p} />}
            </>
          )}
        </View>
      )}
    </>
  );

  return (
    <View style={styles.container}>
      <PageHeader title="Financeiro" subtitle="Seu dinheiro e o que precisa de você" showBackButton backFallback="/(tabs)/more" />
      <ScrollView contentContainerStyle={[styles.content, desktop]} refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} />}>
        {!!error && <Text style={styles.error}>{parseApiError(error)}</Text>}

        {!data ? (
          // sem dados do financeiro (sem permissão, sessão vencida ou servidor fora do ar): o erro já está no topo; o que o papel pode usar continua à mão
          <>
            <CashStatusCard />
            <View style={styles.tiles}>
              <Tile icon="book-outline" color={Colors.light.warningDark} title="Crediário" note="receber e lançar crediário antigo" onPress={() => go('/finance/receivables')} />
              <Tile icon="reader-outline" color={brand.primary} title="Relatório mensal" note="vendas, lucro e estoque do mês, com PDF" onPress={() => go('/reports/monthly')} />
            </View>
          </>
        ) : !data.started ? (
          <>
            <CashStatusCard />
            <View style={styles.card}>
              <Ionicons name="storefront-outline" size={32} color={brand.primary} />
              <Text style={styles.title}>A loja já funcionava antes do Provador?</Text>
              <Text style={styles.text}>
                Informe quanto tem na gaveta, em cada banco e para receber da maquininha, e as contas a pagar que já existem.
                A partir do dia que você escolher, o app soma as vendas e desconta os pagamentos sozinho, conta por conta.
              </Text>
              {admin ? (
                <AppButton variant="primary" size="md" fullWidth label="Começar a controlar o dinheiro" onPress={() => go('/finance/setup')} />
              ) : (
                <Text style={styles.text}>Quem administra a loja faz esta etapa.</Text>
              )}
            </View>
            <View style={styles.tiles}>
              <Tile icon="book-outline" color={Colors.light.warningDark} title="Crediário" note="receber e lançar crediário antigo" onPress={() => go('/finance/receivables')} />
              <Tile icon="reader-outline" color={brand.primary} title="Relatório mensal" note="vendas, lucro e estoque do mês, com PDF" onPress={() => go('/reports/monthly')} />
            </View>
          </>
        ) : isDesktop ? (
          <View style={styles.columns}>
            <View style={styles.col}>
              {money}
              <ReconciliationCard />
              <PurchasePaymentResultCard />
              {todos}
            </View>
            <View style={styles.col}>{tiles}</View>
          </View>
        ) : (
          <>
            {money}
            <ReconciliationCard />
            <PurchasePaymentResultCard />
            {todos}
            {tiles}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },
  content: { padding: 16, paddingBottom: 48, gap: 16 },
  columns: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  col: { flex: 1, gap: 16, minWidth: 0 },
  section: { gap: 8 },
  eyebrow: { fontSize: 11, fontWeight: theme.fontWeight.extrabold, letterSpacing: 1, color: Colors.light.textSecondary },
  hero: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: Colors.light.border, gap: 12 },
  center: { textAlign: 'center' },
  heroTop: { alignItems: 'center', gap: 4 },
  total: { fontSize: 32, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text, textAlign: 'center' },
  splitNote: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary },
  link: { fontSize: 13, fontWeight: theme.fontWeight.bold },
  accountsRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: ACCOUNT_GAP },
  account: { backgroundColor: Colors.light.background, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 8, borderWidth: 1, borderColor: Colors.light.border, gap: 2, alignItems: 'center' },
  accountUnmeasured: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
  accountIcon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  // duas linhas reservadas para o nome, encostado no valor: o valor fica na mesma altura em todos os quadros
  accountNameBox: { alignSelf: 'stretch', minHeight: 32, justifyContent: 'flex-end' },
  accountName: { fontSize: 12, lineHeight: 16, color: Colors.light.textSecondary, textAlign: 'center' },
  accountValue: { fontSize: 16, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text, textAlign: 'center' },
  accountHint: { fontSize: 11, fontWeight: theme.fontWeight.bold, textAlign: 'center' },
  todo: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: Colors.light.warningLight, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: Colors.light.warning },
  todoTitle: { fontSize: 14, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  todoNote: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary },
  allGood: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: Colors.light.card, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: Colors.light.border },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { flexGrow: 1, flexBasis: 150, minWidth: 0, backgroundColor: Colors.light.card, borderRadius: 14, padding: 12, borderWidth: 1, borderColor: Colors.light.border, gap: 4 },
  tileIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 2 },
  tileTitle: { fontSize: 14, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  tileValue: { fontSize: 18, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  tileNote: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary },
  forecastHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderWidth: 1, borderStyle: 'dashed', borderColor: Colors.light.border, borderRadius: 12, padding: 12 },
  forecastTitle: { fontSize: 14, fontWeight: theme.fontWeight.bold, color: Colors.light.textSecondary },
  card: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: Colors.light.border, gap: 8 },
  title: { fontSize: 16, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  text: { fontSize: 14, lineHeight: 20, color: Colors.light.textSecondary },
  error: { color: Colors.light.error, fontWeight: '600' },
});
