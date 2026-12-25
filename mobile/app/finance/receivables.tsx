/**
 * Crediário (a receber): quanto as clientes devem, vencidas em destaque, por cliente. Receber é POR PARCELA ou POR COMPRA
 * (contrato): a pessoa marca a parcela (ou todas as de uma compra, de uma ou de várias compras) e, em cada uma, pode digitar um
 * valor menor se a cliente pagou só uma parte ou negociou; nunca abre com o total da cliente. Ver e desfazer recebimentos (gerente), mudar o vencimento de uma
 * parcela em aberto quando a cliente negociou outra data (gerente), lançar crediário antigo e cancelar lançamento errado
 * (gerente). O dinheiro recebido cai na conta da forma (backend: /receivables).
 *
 * Organização: resumo (a receber, vencido, vence em 7 dias), faixa "Cobrar agora" só quando há vencido, filtros em chips
 * e a lista por cliente com uma ação principal (Receber). No notebook: resumo e filtros à esquerda, lista à direita.
 */
import React, { useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { TextInput } from 'react-native-paper';
import { useLocalSearchParams } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';

import PageHeader from '@/components/layout/PageHeader';
import AppButton from '@/components/ui/AppButton';
import Badge from '@/components/ui/Badge';
import EmptyState from '@/components/ui/EmptyState';
import BottomSheet from '@/components/ui/BottomSheet';
import OptionGrid from '@/components/ui/OptionGrid';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DateTimeInput from '@/components/ui/DateTimeInput';
import CustomerSelectionModal from '@/components/sale/CustomerSelectionModal';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useDesktopContentStyle, useIsDesktop } from '@/hooks/useLayout';
import { useAuth } from '@/hooks/useAuth';
import { isManagerRole } from '@/utils/roles';
import { formatCurrency, formatDate } from '@/utils/format';
import { parseApiError, showApiError, showApiSuccess } from '@/utils/apiError';
import { brDay, byDueDate, dueChangedNotice, receivedNotice, withNewDueDate } from '@/utils/fiadoNotice';
import { moneyInput, parseMoneyBr } from '@/utils/cashMoney';
import { dateToIso, isoToDate } from '@/utils/dateBr';
import { FIADO_INTERVALS, type FiadoInterval, defaultFirstDue, dueDates, splitAmount } from '@/utils/fiadoPlan';
import { fiadoSplitText } from '@/utils/fiadoLabel';
import {
  groupByContract, hasPickProblem, keepStillOpen, openParcels, partName, parcelName, pickAllocations, pickProblem, pickTotal, pickValue,
  toggleContract,
} from '@/utils/fiadoPick';
import { dueInfo, groupSummary, lastPaidDay, payLine, todayIso, type DueTone } from '@/utils/fiadoDue';
import { FitText } from '@/components/ui/PriceDisplay';
import { plural } from '@/utils/plural';
import {
  RECEIVE_METHODS, cancelReceivable, changeReceivableDueDate, createOpeningFiado, listReceivablePayments, listReceivables,
  receiveFiado, undoReceivablePayment, type Receivable, type ReceivableFilter, type ReceiveMethod,
} from '@/services/receivableService';
import type { Customer } from '@/types';
import ScreenLoader from '@/components/ui/ScreenLoader';

const FILTERS: { id: ReceivableFilter; label: string }[] = [
  { id: 'open', label: 'Em aberto' }, { id: 'overdue', label: 'Vencidas' }, { id: 'paid', label: 'Pagas' }, { id: 'all', label: 'Todas' },
];

export default function ReceivablesScreen() {
  const queryClient = useQueryClient();
  const brand = useBrandingColors();
  const desktop = useDesktopContentStyle();
  const isDesktop = useIsDesktop();
  const { user } = useAuth();
  const manager = isManagerRole(user?.role);
  const params = useLocalSearchParams<{ customer?: string }>();
  const customerFilter = params.customer ? Number(params.customer) : undefined;

  const [filter, setFilter] = useState<ReceivableFilter>('open');
  const { data, isError, isPlaceholderData, refetch, isRefetching } = useQuery({
    queryKey: ['receivables', filter, customerFilter ?? null],
    queryFn: () => listReceivables(filter, customerFilter),
    // trocar de filtro mantém o resumo na tela (ele é o mesmo em todos os filtros da mesma cliente); a lista espera a nova
    placeholderData: (prev, q) => (q?.queryKey[2] === (customerFilter ?? null) ? prev : undefined),
    meta: { ownError: true },
  });

  const [receiving, setReceiving] = useState<{ customerId: number; name: string; method: ReceiveMethod; day: Date | undefined } | null>(null);
  // O dinheiro entra nas parcelas marcadas (de uma ou de várias compras), cada uma com o seu valor; nada vem marcado por padrão
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [typedText, setTypedText] = useState<Record<number, string>>({});
  const [history, setHistory] = useState<Receivable | null>(null);
  const [canceling, setCanceling] = useState<Receivable | null>(null);
  const [undoing, setUndoing] = useState<number | null>(null);
  const [editingDue, setEditingDue] = useState<{ receivable: Receivable; day: Date } | null>(null);
  // a parcela que acabou de mudar de data: a linha dela fica marcada e diz "Mudou de ... para ..." (ela pula de lugar na lista)
  const [changedDue, setChangedDue] = useState<{ id: number; before: string; after: string } | null>(null);
  const [opening, setOpening] = useState<{ customer: Customer | null; amount: string; count: number; interval: FiadoInterval; first: Date; description: string } | null>(null);
  const [pickCustomer, setPickCustomer] = useState(false);
  const [sheetError, setSheetError] = useState('');

  const { data: payments, isError: paymentsFailed, refetch: reloadPayments } = useQuery({
    queryKey: ['receivable-payments', history?.id],
    queryFn: () => listReceivablePayments(history!.id),
    enabled: !!history,
    meta: { ownError: true },
  });

  // todas as parcelas em aberto da cliente (a lista da tela pode estar filtrada em "Vencidas"), para escolher em quais ela pagou
  // chave própria: com o painel fechado ela era igual à da lista ('open', null) e a lista parava de recarregar depois de
  // cancelar, desfazer ou lançar
  const { data: customerOpen, isError: customerOpenFailed, refetch: reloadCustomerOpen } = useQuery({
    queryKey: ['receivables', 'customer-open', receiving?.customerId ?? null],
    queryFn: () => listReceivables('open', receiving!.customerId),
    enabled: !!receiving,
    meta: { ownError: true },
  });
  const parcels = useMemo(() => openParcels(customerOpen?.items), [customerOpen]);
  const contracts = useMemo(() => groupByContract(parcels), [parcels]);
  const pickedNow = useMemo(() => keepStillOpen(parcels, picked), [parcels, picked]);
  // valor digitado por parcela marcada (texto inválido ou vazio vira null e trava a confirmação)
  const typed = useMemo(() => Object.fromEntries(Object.entries(typedText).map(([id, t]) => [Number(id), parseMoneyBr(t)])), [typedText]);
  const pickedTotal = pickTotal(parcels, pickedNow, typed);
  const pickedProblem = hasPickProblem(parcels, pickedNow, typed);
  // abre o painel sem nada marcado (ou com a parcela de onde a pessoa tocou em "Receber")
  const startReceiving = (r: NonNullable<typeof receiving>, marked: number[] = []) => {
    setSheetError(''); setChangedDue(null); setPicked(new Set(marked)); setTypedText({}); setReceiving(r);
  };
  const togglePick = (id: number) => {
    setPicked((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    setTypedText((cur) => { const { [id]: _drop, ...rest } = cur; return rest; });
  };
  const toggleAll = (ids: number[]) => {
    setPicked((cur) => toggleContract(cur, ids));
    setTypedText((cur) => { const next = { ...cur }; ids.forEach((id) => { delete next[id]; }); return next; });
  };

  const refresh = () => queryClient.invalidateQueries();
  const doReceive = useMutation({
    mutationFn: () => receiveFiado({
      customer_id: receiving!.customerId,
      amount: pickedTotal, allocations: pickAllocations(parcels, pickedNow, typed),
      payment_method: receiving!.method, received_on: receiving!.day ? dateToIso(receiving!.day) : undefined,
    }),
    onSuccess: async () => {
      // a parcela quitada sai da lista: sem este aviso a pessoa não via nada acontecer
      const method = RECEIVE_METHODS.find((m) => m.value === receiving?.method)?.label ?? '';
      showApiSuccess(receivedNotice({ ids: Array.from(pickedNow), who: receiving?.name, total: pickedTotal, method }, formatCurrency).text, 'Recebimento lançado');
      setReceiving(null); setPicked(new Set()); setTypedText({}); await refresh();
    },
    onError: (e) => {
      setSheetError(parseApiError(e) || 'Não foi possível receber.');
      // alguém pode ter recebido a parcela com o painel aberto: recarrega a lista (a parcela paga sai e a escolha se ajusta)
      queryClient.invalidateQueries({ queryKey: ['receivables'] });
    },
  });
  const doOpening = useMutation({
    mutationFn: () => {
      const total = parseMoneyBr(opening!.amount) ?? 0;
      const values = splitAmount(total, opening!.count);
      const dates = dueDates(opening!.first, opening!.count, opening!.interval);
      return createOpeningFiado({
        customer_id: opening!.customer!.id, description: opening!.description.trim() || undefined,
        installments: values.map((v, k) => ({ amount: v, due_date: dateToIso(dates[k]) })),
      });
    },
    onSuccess: async () => { setOpening(null); await refresh(); },
    onError: (e) => setSheetError(parseApiError(e) || 'Não foi possível lançar.'),
  });
  const doChangeDue = useMutation({
    mutationFn: () => changeReceivableDueDate(editingDue!.receivable.id, dateToIso(editingDue!.day)),
    onSuccess: async (res) => {
      const ed = editingDue!;
      const after = res?.due_date ?? dateToIso(ed.day);
      // a data nova aparece na hora, antes de o servidor responder a lista de novo
      queryClient.setQueriesData({ queryKey: ['receivables'] }, (old: unknown) => {
        const cur = old as { items?: Receivable[] } | undefined;
        return cur && Array.isArray(cur.items) ? { ...cur, items: withNewDueDate(cur.items, ed.receivable.id, after, todayIso()) } : old;
      });
      setChangedDue({ id: ed.receivable.id, before: ed.receivable.due_date, after });
      showApiSuccess(dueChangedNotice({ id: ed.receivable.id, who: ed.receivable.customer_name, label: parcelName(ed.receivable), before: ed.receivable.due_date, after }).text, 'Vencimento mudou');
      setEditingDue(null);
      await refresh();
    },
    onError: (e) => setSheetError(parseApiError(e) || 'Não foi possível mudar o vencimento.'),
  });
  const doCancel = useMutation({
    mutationFn: (id: number) => cancelReceivable(id),
    onSuccess: async () => { setCanceling(null); await refresh(); },
    onError: (e) => { setCanceling(null); showApiError(e, 'Não foi possível cancelar'); },
  });
  const doUndo = useMutation({
    mutationFn: (id: number) => undoReceivablePayment(id),
    onSuccess: async () => { setUndoing(null); setHistory(null); await refresh(); },
    onError: (e) => { setUndoing(null); showApiError(e, 'Não foi possível desfazer'); },
  });

  // por cliente, na ordem do vencimento mais antigo (em "Pagas": quem pagou por último vem primeiro)
  const groups = useMemo(() => {
    const map = new Map<number, { id: number; name: string; items: Receivable[]; owed: number; overdue: boolean }>();
    (data?.items ?? []).forEach((r) => {
      const g = map.get(r.customer_id) ?? { id: r.customer_id, name: r.customer_name || 'Cliente', items: [], owed: 0, overdue: false };
      g.items.push(r);
      g.owed += r.outstanding;
      g.overdue = g.overdue || r.overdue;
      map.set(r.customer_id, g);
    });
    const all = Array.from(map.values());
    // quem vence primeiro aparece primeiro, também logo depois de mudar uma data (a lista nova ainda não voltou do servidor)
    if (filter === 'open' || filter === 'overdue') all.forEach((g) => { g.items = byDueDate(g.items); });
    if (filter === 'paid') all.sort((a, b) => lastPaidDay(b.items).localeCompare(lastPaidDay(a.items)));
    return all;
  }, [data, filter]);

  const s = data?.summary;
  // sem resposta do servidor não existe número para mostrar: zero aqui parecia "ninguém deve nada"
  const loadFailed = isError && !data;
  const today = new Date();
  const todayDay = todayIso(today);
  const overdueTotal = s?.overdue_total ?? 0;
  const split = fiadoSplitText(s, formatCurrency);
  const startOpening = () => {
    setSheetError('');
    setOpening({ customer: null, amount: '', count: 1, interval: 30, first: defaultFirstDue(30), description: '' });
  };

  // Resumo: o que as clientes devem; embaixo, lado a lado, o que já venceu e o que vence nos próximos 7 dias
  const hero = !s ? null : (
    <View style={styles.hero} testID="fiado-resumo">
      <Text style={[styles.eyebrow, styles.center]}>A RECEBER</Text>
      <View style={styles.heroTop}>
        <FitText style={styles.big} minSize={20}>{formatCurrency(s.open_total)}</FitText>
        <Text style={[styles.itemSub, styles.center]}>{plural(s.customers, 'cliente', 'clientes')} · {plural(s.installments, 'parcela em aberto', 'parcelas em aberto')}</Text>
        {!!split && <Text style={[styles.itemSub, styles.center]} testID="fiado-origem">{split}</Text>}
      </View>
      <View style={styles.stats}>
        <StatTile label="Vencido" value={overdueTotal} color={Colors.light.errorDark} />
        <StatTile label="Vence em 7 dias" value={s.due_this_week} color={Colors.light.warningDark} />
      </View>
      {manager && !customerFilter && (
        <LinkButton icon="add" label="Lançar crediário antigo" color={brand.primary} onPress={startOpening} center />
      )}
    </View>
  );

  // "Cobrar agora" só existe quando há parcela vencida e a lista não está só nas vencidas (o valor já está no resumo)
  const todo = overdueTotal > 0 && filter !== 'overdue' ? (
    <View style={styles.todo} testID="fiado-cobrar">
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.todoTitle}>Cobrar agora</Text>
        <Text style={styles.itemSub}>Tem parcela que já passou do vencimento</Text>
      </View>
      <AppButton variant="outlined" size="sm" label="Ver vencidas" onPress={() => setFilter('overdue')} />
    </View>
  ) : null;

  const filters = (
    <View style={styles.filters}>
      {FILTERS.map((f) => (
        <Chip key={f.id} text={f.label} on={filter === f.id} color={brand.primary} role="tab" onPress={() => { setChangedDue(null); setFilter(f.id); }} />
      ))}
    </View>
  );

  // Uma parcela: bolinha do tom, o que é, quando vence (ou como foi paga), o que já entrou e as ações em texto
  const parcel = (r: Receivable) => {
    const due = dueInfo(r, todayDay);
    const tone = TONE[due.tone];
    const pays = r.payments ?? [];
    const open = r.status !== 'paid' && r.status !== 'canceled';
    const canCancel = manager && r.origin === 'opening' && r.received_amount === 0 && r.status !== 'canceled';
    const canChangeDue = manager && open;
    const canReceive = open && r.outstanding > 0;
    const justChanged = changedDue?.id === r.id;
    return (
      <View key={r.id} style={[styles.rowHead, justChanged && styles.rowChanged]} testID={justChanged ? 'fiado-linha-mudou' : undefined}>
        <View style={[styles.dot, { backgroundColor: tone.dot }]} />
        <View style={styles.rowMain}>
          <Text style={styles.rowTitle}>{parcelName(r)}</Text>
          <Text style={[styles.dueText, { color: tone.text }, tone.bold && { fontWeight: theme.fontWeight.bold }]}>{due.text}</Text>
          {justChanged && (
            <View style={styles.changedLine}>
              <Ionicons name="checkmark-circle" size={14} color={Colors.light.success} />
              <Text style={styles.paidText} testID={`fiado-mudou-${r.id}`}>{`Mudou de ${brDay(changedDue!.before)} para ${brDay(changedDue!.after)}`}</Text>
            </View>
          )}
          {pays.length > 0 && (
            <View style={styles.paid}>
              {pays.map((p) => (
                <View key={p.id} style={styles.payItem}>
                  <Ionicons name="checkmark-circle" size={14} color={Colors.light.success} />
                  <Text style={styles.paidText} testID={`fiado-pagto-${r.id}`}>{payLine(p, todayDay, formatCurrency)}</Text>
                </View>
              ))}
              {r.abated_amount > 0 && <Text style={styles.paidText}>{`Abatido por devolução · ${formatCurrency(r.abated_amount)}`}</Text>}
            </View>
          )}
          {(r.received_amount > 0 || canCancel || canChangeDue || canReceive) && (
            <View style={styles.rowLinks}>
              {canReceive && (
                <LinkButton label="Receber esta parcela" color={brand.primary} testID={`fiado-receber-parcela-${r.id}`}
                  onPress={() => startReceiving({ customerId: r.customer_id, name: r.customer_name || 'Cliente', method: 'pix', day: today }, [r.id])} />
              )}
              {canChangeDue && (
                <LinkButton label="Mudar vencimento" color={brand.primary} testID={`fiado-mudar-vencimento-${r.id}`}
                  onPress={() => { setSheetError(''); setEditingDue({ receivable: r, day: isoToDate(r.due_date) }); }} />
              )}
              {r.received_amount > 0 && <LinkButton label="Ver recebimentos" color={brand.primary} onPress={() => setHistory(r)} />}
              {canCancel && <LinkButton label="Cancelar lançamento" color={Colors.light.textSecondary} onPress={() => setCanceling(r)} />}
            </View>
          )}
        </View>
        <View style={styles.amountCol}>
          <Text style={[styles.amount, r.status === 'canceled' && styles.amountCanceled]}>{formatCurrency(r.amount)}</Text>
          {open && (r.received_amount > 0 || r.abated_amount > 0) && <Text style={styles.missing}>{`Falta ${formatCurrency(r.outstanding)}`}</Text>}
        </View>
      </View>
    );
  };

  const EMPTY: Record<ReceivableFilter, { title: string; description: string }> = {
    open: { title: 'Ninguém deve nada agora', description: 'Quando uma venda for no crediário, ela aparece aqui com o vencimento de cada parcela.' },
    overdue: { title: 'Nenhuma parcela vencida', description: 'Todas as parcelas estão em dia.' },
    paid: { title: 'Nada foi pago ainda', description: 'Quando uma cliente pagar uma parcela, ela aparece aqui.' },
    canceled: { title: 'Nada cancelado', description: 'Parcelas canceladas ou abatidas por devolução aparecem aqui.' },
    all: { title: 'Nenhum crediário ainda', description: 'Venda no crediário pelo carrinho ou lance um crediário antigo.' },
  };

  // a lista já estava na tela e a atualização falhou (ex.: internet caiu logo depois de cancelar): avisa que pode estar velha
  const stale = isError && !!data ? (
    <LoadFail text="Não deu para atualizar agora. O que está na tela pode ter mudado." onRetry={() => refetch()} color={brand.primary} testID="fiado-desatualizado" />
  ) : null;

  const list = loadFailed ? (
    <EmptyState type="error" title="Não deu para carregar o crediário" description="Confira a internet e tente de novo. Nada foi apagado."
      actionLabel="Tentar de novo" actionIcon="refresh" onAction={() => refetch()} />
  ) : !data || isPlaceholderData ? <ScreenLoader inline /> : groups.length === 0 ? (
    <EmptyState
      icon="book-outline"
      title={EMPTY[filter].title}
      description={EMPTY[filter].description}
      actionLabel={filter === 'open' && manager && !customerFilter ? 'Lançar crediário antigo' : undefined}
      onAction={startOpening}
    />
  ) : (
    <>
      {groups.map((g) => (
        <View key={g.id} style={[styles.group, g.overdue && styles.itemOverdue]}>
          <View style={styles.groupHead}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text style={styles.itemTitle} numberOfLines={1}>{g.name}</Text>
              <Text style={styles.itemSub}>{groupSummary(g.items, formatCurrency)}</Text>
              {g.overdue && <View style={styles.pills}><Badge label="Tem parcela vencida" variant="error" size="sm" /></View>}
            </View>
            {g.owed > 0 && (
              <AppButton variant="primary" size="sm" label="Receber"
                onPress={() => startReceiving({ customerId: g.id, name: g.name, method: 'pix', day: today })} />
            )}
          </View>
          <View style={styles.groupRows}>{g.items.map(parcel)}</View>
        </View>
      ))}
    </>
  );

  return (
    <View style={styles.container}>
      <PageHeader title="Crediário" subtitle="Quem deve e quando vence" showBackButton backFallback="/(tabs)/more" />
      <ScrollView contentContainerStyle={[styles.content, desktop]} refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} />}>
        {isDesktop ? (
          <View style={styles.columns}>
            <View style={styles.sideCol}>{hero}{todo}{filters}</View>
            <View style={styles.listCol}>{stale}{list}</View>
          </View>
        ) : (
          <>
            {hero}
            {todo}
            {filters}
            {stale}
            {list}
          </>
        )}
      </ScrollView>

      <BottomSheet visible={!!receiving} onDismiss={() => setReceiving(null)} title="Receber crediário"
        subtitle={receiving ? `${receiving.name}${customerOpen ? ` · ${plural(parcels.length, 'parcela em aberto', 'parcelas em aberto')}` : ''}` : undefined} icon="cash-outline"
        actions={[{ label: 'Confirmar recebimento', variant: 'primary', loading: doReceive.isPending,
          disabled: pickedNow.size === 0 || pickedProblem,
          onPress: () => { setSheetError(''); doReceive.mutate(); } }]}>
        {!!receiving && (
          <View style={{ gap: 10 }}>
            {!!sheetError && <Text style={styles.error}>{sheetError}</Text>}
            {!customerOpen && customerOpenFailed ? (
              <LoadFail text="Não deu para carregar as parcelas dela." onRetry={() => reloadCustomerOpen()} color={brand.primary} />
            ) : !customerOpen ? <ScreenLoader inline /> : parcels.length === 0 ? (
              <Text style={styles.itemSub}>Esta cliente não tem parcela em aberto.</Text>
            ) : (
              <View style={{ gap: 10 }} testID="fiado-escolha">
                <View style={{ gap: 2 }}>
                  <Text style={styles.label}>Marque o que ela pagou</Text>
                  <Text style={styles.itemSub}>Toque na parcela, ou em “Marcar todas” para uma compra inteira. Em cada parcela você pode digitar um valor menor.</Text>
                </View>
                {contracts.map((c) => {
                  const ids = c.parcels.map((r) => r.id);
                  const allOn = ids.every((id) => pickedNow.has(id));
                  return (
                    <View key={c.key} style={styles.contract} testID={`fiado-contrato-${c.key}`}>
                      <View style={styles.contractHead}>
                        <View style={styles.rowMain}>
                          <Text style={styles.itemTitle} numberOfLines={1}>{c.title}</Text>
                          <Text style={styles.itemSub}>{`${plural(c.parcels.length, 'parcela', 'parcelas')} em aberto · falta ${formatCurrency(c.outstanding)}`}</Text>
                        </View>
                        {c.parcels.length > 1 && (
                          <LinkButton label={allOn ? 'Desmarcar todas' : 'Marcar todas'} color={brand.primary} testID={`fiado-marcar-todas-${c.key}`}
                            onPress={() => toggleAll(ids)} />
                        )}
                      </View>
                      {c.parcels.map((r) => {
                        const on = pickedNow.has(r.id);
                        const due = dueInfo(r, todayDay);
                        const problem = on ? pickProblem(r, typed[r.id]) : '';
                        const value = pickValue(r, typed[r.id]);
                        const rest = Math.round((r.outstanding - value) * 100) / 100;
                        return (
                          <View key={r.id} style={[styles.pickRow, on && { borderColor: brand.primary }]}>
                            <TouchableOpacity onPress={() => togglePick(r.id)} activeOpacity={0.7} style={styles.pickLine}
                              accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={parcelName(r)} testID={`fiado-escolha-${r.id}`}>
                              <Ionicons name={on ? 'checkbox' : 'square-outline'} size={24} color={on ? brand.primary : Colors.light.textTertiary} />
                              <View style={styles.rowMain}>
                                <Text style={styles.rowTitle}>{partName(r)}</Text>
                                <Text style={[styles.dueText, { color: TONE[due.tone].text }]}>{due.text}</Text>
                              </View>
                              <Text style={styles.missing}>{`Falta ${formatCurrency(r.outstanding)}`}</Text>
                            </TouchableOpacity>
                            {on && (
                              <View style={styles.pickAmount}>
                                <TextInput mode="outlined" dense label="Quanto ela pagou desta parcela" value={typedText[r.id] ?? moneyInput(r.outstanding.toFixed(2))}
                                  keyboardType="decimal-pad" left={<TextInput.Affix text="R$" />} error={!!problem} testID={`fiado-valor-${r.id}`}
                                  onChangeText={(t) => setTypedText((cur) => ({ ...cur, [r.id]: moneyInput(t) }))} activeOutlineColor={brand.primary} />
                                {problem === 'invalid' && <Text style={styles.error}>Digite um valor maior que zero.</Text>}
                                {problem === 'over' && <Text style={styles.error}>{`Passa do que falta nesta parcela (${formatCurrency(r.outstanding)}).`}</Text>}
                                {!problem && rest > 0 && <Text style={styles.itemSub}>{`Vai continuar faltando ${formatCurrency(rest)} desta parcela.`}</Text>}
                              </View>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  );
                })}
                <View style={styles.pickTotal} testID="fiado-escolha-total">
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.label}>Total que ela pagou</Text>
                    <Text style={styles.itemSub}>{pickedNow.size === 0 ? 'Nenhuma parcela marcada' : plural(pickedNow.size, 'parcela marcada', 'parcelas marcadas')}</Text>
                  </View>
                  <FitText style={styles.amount} minSize={12}>{formatCurrency(pickedTotal)}</FitText>
                </View>
              </View>
            )}
            <Text style={styles.label}>Como ela pagou</Text>
            <OptionGrid columns={3} label="Como ela pagou" testIDPrefix="fiado-forma" value={receiving.method} onChange={(m) => setReceiving({ ...receiving, method: m })}
              options={RECEIVE_METHODS.map((m) => ({ value: m.value, label: m.label, icon: methodIcon(m.value) }))} />
            <DateTimeInput label="Dia do recebimento" value={receiving.day} onChange={(d) => setReceiving({ ...receiving, day: d })} mode="date" maximumDate={today} />
          </View>
        )}
      </BottomSheet>

      <BottomSheet visible={!!history} onDismiss={() => setHistory(null)} title="Recebimentos"
        subtitle={history ? `${history.customer_name ?? ''} · ${parcelName(history)}` : undefined} icon="time-outline">
        <View style={{ gap: 12 }}>
          {!!history && (
            // a conta da parcela, com os valores do servidor: recebido + abatido + falta = valor da parcela
            <View style={styles.stats}>
              <StatTile label="Já recebido" value={history.received_amount} color={Colors.light.successDark} />
              {history.abated_amount > 0 && <StatTile label="Abatido" value={history.abated_amount} color={Colors.light.textSecondary} />}
              {history.status !== 'paid' && history.status !== 'canceled' && (
                <StatTile label="Falta receber" value={history.outstanding} color={Colors.light.warningDark} />
              )}
            </View>
          )}
          {payments === undefined && paymentsFailed ? (
            <LoadFail text="Não deu para carregar os recebimentos." onRetry={() => reloadPayments()} color={brand.primary} />
          ) : payments === undefined ? <ScreenLoader inline /> : (
            <View style={{ gap: 8 }}>
              {payments.map((p) => (
                <View key={p.id} style={styles.payCard} testID={`fiado-recebimento-${p.id}`}>
                  <View style={styles.payIcon}>
                    <Ionicons name={methodIcon(p.payment_method)} size={20} color={Colors.light.successDark} />
                  </View>
                  <View style={styles.payInfo}>
                    <FitText style={styles.amount} minSize={12}>{formatCurrency(p.amount)}</FitText>
                    <Text style={styles.itemSub}>{p.method_label} · {formatDate(p.received_on)}</Text>
                    {!!p.created_by_name && <Text style={styles.itemSub} numberOfLines={1}>{`Lançado por ${p.created_by_name}`}</Text>}
                  </View>
                  {manager && <AppButton variant="danger-outline" size="sm" label="Desfazer" onPress={() => setUndoing(p.id)} />}
                </View>
              ))}
            </View>
          )}
        </View>
      </BottomSheet>

      <BottomSheet visible={!!editingDue} onDismiss={() => setEditingDue(null)} title="Mudar vencimento"
        subtitle={editingDue ? `${editingDue.receivable.customer_name ?? ''} · ${parcelName(editingDue.receivable)}` : undefined} icon="calendar-outline"
        actions={[{ label: 'Salvar vencimento', variant: 'primary', loading: doChangeDue.isPending,
          disabled: !editingDue || dateToIso(editingDue.day) === editingDue.receivable.due_date,
          onPress: () => { setSheetError(''); doChangeDue.mutate(); } }]}>
        {!!editingDue && (
          <View style={{ gap: 10 }}>
            {!!sheetError && <Text style={styles.error}>{sheetError}</Text>}
            <Text style={styles.itemSub}>{`Vencimento atual: ${formatDate(editingDue.receivable.due_date)}. O valor e o que já foi recebido continuam iguais.`}</Text>
            <DateTimeInput label="Novo vencimento" value={editingDue.day} mode="date"
              onChange={(d) => d && setEditingDue({ ...editingDue, day: d })} />
            {dateToIso(editingDue.day) !== editingDue.receivable.due_date
              ? <Text style={styles.dueNew} testID="fiado-vencimento-novo">{`Vai passar de ${brDay(editingDue.receivable.due_date)} para ${brDay(dateToIso(editingDue.day))}.`}</Text>
              : <Text style={styles.itemSub}>Escolha a nova data para poder salvar.</Text>}
          </View>
        )}
      </BottomSheet>

      <BottomSheet visible={!!opening && !pickCustomer} onDismiss={() => setOpening(null)} title="Lançar crediário antigo"
        subtitle="O que a cliente já devia antes de a loja usar o app" icon="book-outline"
        actions={[{ label: 'Lançar', variant: 'primary', loading: doOpening.isPending,
          disabled: !opening?.customer || !(parseMoneyBr(opening?.amount ?? '') ?? 0),
          onPress: () => { setSheetError(''); doOpening.mutate(); } }]}>
        {!!opening && (() => {
          const total = parseMoneyBr(opening.amount) ?? 0;
          const values = total > 0 ? splitAmount(total, opening.count) : [];
          const dates = dueDates(opening.first, opening.count, opening.interval);
          return (
            <View style={{ gap: 10 }}>
              {!!sheetError && <Text style={styles.error}>{sheetError}</Text>}
              <TouchableOpacity onPress={() => setPickCustomer(true)} style={[styles.chip, styles.pick]} accessibilityRole="button">
                <Ionicons name="person-outline" size={16} color={brand.primary} />
                <Text style={styles.chipText}>{opening.customer ? opening.customer.full_name : 'Escolher a cliente'}</Text>
              </TouchableOpacity>
              <TextInput mode="outlined" label="Quanto ela deve" value={opening.amount} keyboardType="decimal-pad" left={<TextInput.Affix text="R$" />}
                onChangeText={(t) => setOpening({ ...opening, amount: moneyInput(t) })} activeOutlineColor={brand.primary} />
              <Text style={styles.label}>Em quantas vezes</Text>
              <OptionGrid columns={3} label="Em quantas vezes" testIDPrefix="fiado-vezes" value={String(opening.count)} onChange={(n) => setOpening({ ...opening, count: Number(n) })}
                options={[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: plural(n, 'vez', 'vezes') }))} />
              {opening.count > 1 && (
                <>
                  <Text style={styles.label}>De quanto em quanto tempo</Text>
                  <OptionGrid columns={3} label="De quanto em quanto tempo" testIDPrefix="fiado-intervalo" value={String(opening.interval)} onChange={(v) => setOpening({ ...opening, interval: Number(v) as FiadoInterval })}
                    options={FIADO_INTERVALS.map((iv) => ({ value: String(iv.value), label: iv.label }))} />
                </>
              )}
              <DateTimeInput label={opening.count > 1 ? 'Primeiro vencimento' : 'Vencimento'} value={opening.first}
                onChange={(d) => d && setOpening({ ...opening, first: d })} mode="date" />
              {values.length > 0 && (
                <Text style={styles.itemSub}>
                  {values.map((v, k) => `${dates[k].toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}: ${formatCurrency(v)}`).join('  ·  ')}
                </Text>
              )}
              <TextInput mode="outlined" label="Observação (opcional)" value={opening.description} placeholder="Ex.: planilha de outubro"
                onChangeText={(t) => setOpening({ ...opening, description: t })} activeOutlineColor={brand.primary} />
            </View>
          );
        })()}
      </BottomSheet>

      <CustomerSelectionModal visible={pickCustomer} onDismiss={() => setPickCustomer(false)} title="Quem deve?" subtitle="A cliente que ficou devendo" dismissLabel="Voltar"
        onSelectCustomer={(c) => { setPickCustomer(false); setOpening((o) => (o ? { ...o, customer: c } : o)); }} />

      <ConfirmDialog visible={!!canceling} title="Cancelar este lançamento?" type="warning" confirmText="Cancelar lançamento" cancelText="Voltar"
        message={canceling ? `${canceling.customer_name}: ${formatCurrency(canceling.amount)} sai do crediário. Use quando foi lançado errado.` : ''}
        loading={doCancel.isPending} onConfirm={() => canceling && doCancel.mutate(canceling.id)} onCancel={() => setCanceling(null)} />

      <ConfirmDialog visible={undoing != null} title="Desfazer o recebimento?" type="warning" confirmText="Desfazer" cancelText="Voltar"
        message="O valor volta a ficar em aberto e sai da conta onde tinha entrado."
        loading={doUndo.isPending} onConfirm={() => undoing != null && doUndo.mutate(undoing)} onCancel={() => setUndoing(null)} />
    </View>
  );
}

// Cor de cada tom de vencimento: bolinha e texto (o vencido e o que vence logo chamam atenção, o resto fica calmo)
const TONE: Record<DueTone, { dot: string; text: string; bold: boolean }> = {
  late: { dot: Colors.light.error, text: Colors.light.errorDark, bold: true },
  soon: { dot: Colors.light.warning, text: Colors.light.warningDark, bold: true },
  later: { dot: Colors.light.textTertiary, text: Colors.light.textSecondary, bold: false },
  paid: { dot: Colors.light.success, text: Colors.light.successDark, bold: false },
  muted: { dot: Colors.light.textTertiary, text: Colors.light.textSecondary, bold: false },
};

/** Ação em texto, alinhada à esquerda do conteúdo (o AppButton de texto tem folga interna e desalinhava). */
function LinkButton({ label, icon, color, onPress, center, testID }: { label: string; icon?: React.ComponentProps<typeof Ionicons>['name']; color: string; onPress: () => void; center?: boolean; testID?: string }) {
  return (
    <TouchableOpacity onPress={onPress} accessibilityRole="button" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={[styles.link, center && styles.linkCenter]} testID={testID}>
      {!!icon && <Ionicons name={icon} size={15} color={color} />}
      <Text style={[styles.linkText, { color }]}>{label}</Text>
    </TouchableOpacity>
  );
}

/** Falha ao buscar no servidor: diz o que não carregou e deixa tentar de novo (nunca um zero no lugar). */
function LoadFail({ text, onRetry, color, testID }: { text: string; onRetry: () => void; color: string; testID?: string }) {
  return (
    <View style={styles.loadFail} testID={testID}>
      <Ionicons name="alert-circle-outline" size={20} color={Colors.light.warningDark} />
      <Text style={styles.loadFailText}>{text}</Text>
      <LinkButton label="Tentar de novo" color={color} onPress={onRetry} />
    </View>
  );
}

/** Ícone da forma como a cliente pagou (só enfeite: o texto da forma está sempre escrito ao lado). */
function methodIcon(method: string): React.ComponentProps<typeof Ionicons>['name'] {
  if (method === 'cash') return 'cash-outline';
  if (method === 'pix') return 'flash-outline';
  if (method === 'debit_card' || method === 'credit_card') return 'card-outline';
  if (method === 'bank_transfer') return 'swap-horizontal-outline';
  return 'wallet-outline';
}

/** Um número do resumo com a palavra que diz o que é; zero fica cinza (nada vencido não é alerta). */
function StatTile({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <FitText style={[styles.statValue, { color: value > 0 ? color : Colors.light.textSecondary }]} minSize={12}>{formatCurrency(value)}</FitText>
    </View>
  );
}

function Chip({ text, on, color, onPress, role = 'radio' }: { text: string; on: boolean; color: string; onPress: () => void; role?: 'radio' | 'tab' }) {
  return (
    <TouchableOpacity onPress={onPress} style={[styles.chip, on && { borderColor: color, backgroundColor: color + '14' }]}
      accessibilityRole={role} accessibilityState={{ selected: on }}>
      <Text style={[styles.chipText, on && { color }]}>{text}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },
  content: { padding: 16, paddingBottom: 48, gap: 12 },
  columns: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  sideCol: { width: 360, gap: 12 },
  listCol: { flex: 1, gap: 12, minWidth: 0 },
  hero: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: Colors.light.border, gap: 8 },
  eyebrow: { fontSize: 12, fontWeight: theme.fontWeight.extrabold, letterSpacing: 1, color: Colors.light.textSecondary },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  todo: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: Colors.light.warningLight, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: Colors.light.warning },
  loadFail: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, backgroundColor: Colors.light.warningLight, borderRadius: 12, padding: 12 },
  loadFailText: { flexGrow: 1, flexShrink: 1, flexBasis: 180, fontSize: 13, color: Colors.light.text },
  todoTitle: { fontSize: 14, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  label: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.textSecondary },
  big: { fontSize: 28, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1.5, borderColor: Colors.light.border, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, backgroundColor: Colors.light.card },
  chipText: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' },
  group: { backgroundColor: Colors.light.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: Colors.light.border, gap: 10 },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  row: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  payCard: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, padding: 12, borderWidth: 1, borderColor: Colors.light.border, borderRadius: 14, backgroundColor: Colors.light.card },
  payIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.light.success + '1F' },
  payInfo: { flex: 1, minWidth: 0, gap: 2 },
  itemOverdue: { borderColor: Colors.light.error + '66' },
  itemTitle: { fontSize: 15, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  rowTitle: { fontSize: 13, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  itemSub: { fontSize: 12, color: Colors.light.textSecondary },
  amount: { fontSize: 15, fontWeight: theme.fontWeight.extrabold, color: Colors.light.text },
  caption: { fontSize: 12, color: Colors.light.textSecondary },
  amountCanceled: { color: Colors.light.textTertiary, textDecorationLine: 'line-through' },
  itemActions: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  error: { color: Colors.light.error, fontWeight: theme.fontWeight.semibold },
  center: { textAlign: 'center' },
  heroTop: { alignItems: 'center', gap: 4 },
  stats: { flexDirection: 'row', gap: 8, marginTop: 4 },
  stat: { flex: 1, minWidth: 0, gap: 2, alignItems: 'center', backgroundColor: Colors.light.background, borderRadius: 12, borderWidth: 1, borderColor: Colors.light.border, paddingVertical: 10, paddingHorizontal: 8 },
  statLabel: { fontSize: 12, color: Colors.light.textSecondary },
  statValue: { fontSize: 16, fontWeight: theme.fontWeight.extrabold, textAlign: 'center' },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', paddingVertical: 4 },
  linkCenter: { alignSelf: 'center' },
  linkText: { fontSize: 13, fontWeight: theme.fontWeight.bold },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  rowMain: { flex: 1, minWidth: 0, gap: 3 },
  rowHead: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  // parcela que acabou de mudar de data: fundo verde claro com um respiro, para o olho achar a linha depois que ela pula de lugar
  rowChanged: { backgroundColor: Colors.light.successLight, borderRadius: 10, padding: 8, margin: -8 },
  changedLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dueText: { fontSize: 12 },
  dueNew: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  paid: { gap: 3, marginTop: 2 },
  payItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  paidText: { fontSize: 12, color: Colors.light.textSecondary, flexShrink: 1 },
  amountCol: { alignItems: 'flex-end', gap: 2, flexShrink: 0 },
  missing: { fontSize: 12, fontWeight: theme.fontWeight.bold, color: Colors.light.warningDark },
  rowLinks: { flexDirection: 'row', alignItems: 'center', gap: 16, flexWrap: 'wrap' },
  groupRows: { gap: 14 },
  contract: { gap: 8 },
  contractHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pickRow: { gap: 8, padding: 10, borderWidth: 1.5, borderColor: Colors.light.border, borderRadius: 12, backgroundColor: Colors.light.card },
  pickLine: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  pickAmount: { gap: 4 },
  pickTotal: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, backgroundColor: Colors.light.background, borderWidth: 1, borderColor: Colors.light.border },
});
