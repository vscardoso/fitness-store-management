/**
 * Resultado do mês. Pergunta do lojista: "Quanto sobrou das vendas este mês?"
 * Topo: UM número (lucro do mês = vendeu - custo das peças - gastos - brindes) e de quê é.
 * Abaixo, a conta que fecha nele (soma das linhas = o número do topo), na ordem em que o dinheiro anda.
 * É resultado das vendas, NÃO o dinheiro em mão (crediário e cartão a receber entram): o dinheiro das contas está no Financeiro.
 * Todo valor vem do servidor (ExpenseService._build_period_result). Mês em andamento diz "até hoje".
 * Em 7 dias, 30 dias ou datas escolhidas só entram os gastos com data dentro do período: por isso o lucro final de poucos dias
 * pode sair maior que o do mês. A tela mostra o "Lucro das vendas" (antes dos gastos) e compara com o mês inteiro lado a lado.
 */
import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useAuthStore } from '@/store/authStore';
import { canOpen } from '@/utils/routeAccess';
import PageHeader from '@/components/layout/PageHeader';
import AppButton from '@/components/ui/AppButton';
import AppCard from '@/components/ui/AppCard';
import { Money } from '@/components/ui/PriceDisplay';
import DateRangeFields from '@/components/ui/DateRangeFields';
import { useBrandingColors } from '@/store/brandingStore';
import { getMonthlyResult, getResultByRange } from '@/services/expenseService';
import { isoToBr, rangeFor } from '@/utils/periodRange';
import { formatCurrency, formatPercent } from '@/utils/format';
import { plural } from '@/utils/plural';
import { compareWithMonth, grossProfit, resultLines, sameMonth, type MonthCompare, type ResultLine } from '@/utils/resultMonth';
import { Colors, theme } from '@/constants/Colors';
import type { MonthlyResult, ExpenseByCategoryItem } from '@/types/expense';
import { useDesktopContentStyle, useIsDesktop } from '@/hooks/useLayout';
import ProductMonthList from '@/components/expenses/ProductMonthList';
import ScreenLoader from '@/components/ui/ScreenLoader';

type Mode = 'month' | 'last_7_days' | 'last_30_days' | 'custom';

const MONTHS = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

/** Cores de texto com contraste mínimo de 4,5:1 sobre branco (as cores "claras" do tema não passam). */
const POS = Colors.light.successDark;
const NEG = Colors.light.errorDark;
const COST = Colors.light.warningDarker;
const ZERO = Colors.light.textSecondary;

export default function MonthlyResultScreen() {
  const desktopContent = useDesktopContentStyle();
  const isDesktop = useIsDesktop();
  const router = useRouter();
  const now = new Date();
  const brand = useBrandingColors();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  // Período: o mês (com setas) ou os últimos 7 / 30 dias ou duas datas escolhidas
  const [mode, setMode] = useState<Mode>('month');
  const [customRange, setCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [editingDates, setEditingDates] = useState(true);   // o formulário some depois de aplicar, para o resultado subir
  const isMonth = mode === 'month';
  const range = isMonth ? null : mode === 'custom' ? customRange : rangeFor(mode);
  const waitingDates = mode === 'custom' && !customRange;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: isMonth ? ['monthly-result', year, month] : ['result-range', range?.start, range?.end],
    queryFn: () => (isMonth ? getMonthlyResult(year, month) : getResultByRange(range!.start, range!.end)),
    enabled: isMonth || !!range,
  });

  // Período que cabe dentro de UM mês: busca o mês inteiro (mesma consulta e cache da aba Mês) para mostrar os dois lado a lado
  const cmpMonth = !isMonth && range ? sameMonth(range.start, range.end) : null;
  const monthQ = useQuery({
    queryKey: ['monthly-result', cmpMonth?.year, cmpMonth?.month],
    queryFn: () => getMonthlyResult(cmpMonth!.year, cmpMonth!.month),
    enabled: !!cmpMonth,
  });
  const compare = data && monthQ.data && cmpMonth ? compareWithMonth(data, monthQ.data) : null;

  const prevMonth = () => {
    if (month === 1) { setMonth(12); setYear(y => y - 1); }
    else setMonth(m => m - 1);
  };
  const nextMonth = () => {
    const ny = month === 12 ? year + 1 : year;
    const nm = month === 12 ? 1 : month + 1;
    if (ny > now.getFullYear() || (ny === now.getFullYear() && nm > now.getMonth() + 1)) return;
    setYear(ny); setMonth(nm);
  };

  const isCurrent = isMonth && year === now.getFullYear() && month === now.getMonth() + 1;
  const canGoNext = !isCurrent;
  const isEmpty = !!data && data.sales_count === 0 && Number(data.total_expenses) === 0 && Number(data.gifts_total ?? 0) === 0 && Number(data.vouchers_total ?? 0) === 0;
  const role = useAuthStore((s) => s.user?.role);
  const goFinance = canOpen(role, '/finance') ? () => router.push('/finance') : undefined;   // o Financeiro é só do administrador
  const goAddExpense = () => router.push('/(tabs)/expenses/create');

  return (
    <View style={styles.container}>
      <PageHeader title={isMonth ? 'Resultado do Mês' : 'Resultado do Período'} showBackButton backFallback="/(tabs)/expenses" />

      {/* Período: Mês | 7 dias | 30 dias | Escolher datas. Só o mês tem setas; os outros mostram as datas */}
      <View style={[styles.chipsBar, desktopContent]}>
        <PeriodChip text="Mês" on={mode === 'month'} color={brand.primary} onPress={() => setMode('month')} />
        <PeriodChip text="7 dias" on={mode === 'last_7_days'} color={brand.primary} onPress={() => setMode('last_7_days')} />
        <PeriodChip text="30 dias" on={mode === 'last_30_days'} color={brand.primary} onPress={() => setMode('last_30_days')} />
        <PeriodChip text="Escolher datas" on={mode === 'custom'} color={brand.primary} icon="calendar-outline" onPress={() => setMode('custom')} />
      </View>

      {isMonth ? (
        <View style={styles.monthNav}>
          <AppButton variant="ghost" size="md" icon="chevron-back" iconOnly label="Mês anterior" onPress={prevMonth} />
          <View style={styles.monthCenter}>
            <Text style={styles.monthLabel}>{MONTHS[month - 1]} {year}</Text>
            {isCurrent && <Text style={styles.monthSub}>Mês em andamento: valores até hoje, dia {now.getDate()}</Text>}
          </View>
          <AppButton variant="ghost" size="md" icon="chevron-forward" iconOnly label="Próximo mês" onPress={nextMonth} disabled={!canGoNext} />
        </View>
      ) : (
        <View style={styles.monthNav}>
          <View style={styles.monthCenter}>
            {range ? (
              <>
                <Text style={styles.monthLabel}>{isoToBr(range.start)} a {isoToBr(range.end)}</Text>
                <Text style={styles.monthSub}>{mode === 'custom' ? 'Período escolhido' : 'Até hoje, contando o dia de hoje'}</Text>
                {mode === 'custom' && !editingDates && (
                  <AppButton variant="text" size="sm" icon="create-outline" label="Mudar datas" onPress={() => setEditingDates(true)} />
                )}
              </>
            ) : (
              <Text style={styles.monthSub}>Escolha as duas datas para ver o resultado</Text>
            )}
          </View>
        </View>
      )}
      {mode === 'custom' && (editingDates || !customRange) && (
        <View style={[styles.rangeBox, desktopContent]}>
          <DateRangeFields start={customRange?.start} end={customRange?.end} applyLabel="Ver resultado"
            onApply={(start, end) => { setCustomRange({ start, end }); setEditingDates(false); }} />
        </View>
      )}

      {waitingDates ? null : isLoading ? (
        <ScreenLoader message="Carregando o resultado..." />
      ) : isError || !data ? (
        <View style={[styles.content, desktopContent]}>
          <AppCard tone="error" title="Não consegui carregar o resultado">
            <Text style={styles.stateText}>Confira a conexão e tente de novo. Nenhum número foi alterado.</Text>
            <AppButton variant="primary" label="Tentar de novo" onPress={() => refetch()} />
          </AppCard>
        </View>
      ) : isEmpty ? (
        <View style={[styles.content, desktopContent]}>
          <AppCard title={isMonth ? `Nenhuma venda em ${MONTHS[month - 1]}` : 'Nenhuma venda neste período'}>
            <Text style={styles.stateText}>
              {!isMonth
                ? 'Neste período não houve venda nem gasto lançado. Tente outras datas.'
                : isCurrent
                  ? 'Quando você registrar a primeira venda do mês, o lucro aparece aqui.'
                  : 'Neste mês não houve venda nem gasto lançado.'}
            </Text>
            {isCurrent && <AppButton variant="outlined" label="Ver o mês anterior" onPress={prevMonth} />}
          </AppCard>
        </View>
      ) : (
        <ScrollView contentContainerStyle={[styles.content, desktopContent]}>
          {isDesktop ? (
            <View style={styles.columns}>
              <View style={styles.leftCol}>
                <Answer data={data} onFinance={goFinance} isMonth={isMonth} />
                {!isMonth && range && <PeriodExplain data={data} range={range} compare={compare} monthName={cmpMonth ? MONTHS[cmpMonth.month - 1] : ''} />}
                <Account data={data} isMonth={isMonth} />
                <Attention data={data} onAddExpense={goAddExpense} isCurrent={isCurrent} isMonth={isMonth} />
              </View>
              <View style={styles.rightCol}>
                <ExpenseBreakdown items={data.expenses_by_category} total={data.total_expenses} />
                <ProductMonthList year={year} month={month} range={range} />
              </View>
            </View>
          ) : (
            <View style={styles.stack}>
              <Answer data={data} onFinance={goFinance} isMonth={isMonth} />
              {!isMonth && range && <PeriodExplain data={data} range={range} compare={compare} monthName={cmpMonth ? MONTHS[cmpMonth.month - 1] : ''} />}
              <Account data={data} isMonth={isMonth} />
              <Attention data={data} onAddExpense={goAddExpense} isCurrent={isCurrent} isMonth={isMonth} />
              <ExpenseBreakdown items={data.expenses_by_category} total={data.total_expenses} />
              <ProductMonthList year={year} month={month} range={range} />
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}

/** A resposta da tela: o lucro do mês, com de quê ele é. Não promete dinheiro em mão. */
function Answer({ data, onFinance, isMonth }: { data: MonthlyResult; onFinance?: () => void; isMonth: boolean }) {
  const net = Number(data.net_profit);
  const positive = net >= 0;
  const tone = positive ? POS : NEG;
  return (
    <AppCard tone={positive ? 'success' : 'error'}>
      <View style={styles.answerHead}>
        <Ionicons name={positive ? 'checkmark-circle' : 'warning'} size={22} color={tone} />
        <Text style={[styles.answerTitle, { color: tone }]}>{isMonth ? 'Lucro do mês' : 'Lucro do período'}</Text>
      </View>
      <Money value={net} size={38} minSize={22} color={tone} style={styles.answerValue} testID="resultado-lucro" />
      {positive ? (
        Number(data.revenue) > 0 && (
          <Text style={[styles.answerNote, { color: tone }]}>{formatPercent(Number(data.net_margin_pct))} do que você vendeu</Text>
        )
      ) : (
        <Text style={[styles.answerNote, { color: tone }]}>{`Você gastou mais do que vendeu ${isMonth ? 'neste mês' : 'neste período'}.`}</Text>
      )}
      <Text style={styles.answerWhat}>
        {isMonth
          ? 'Vendas menos o custo das peças e os gastos. É o resultado das vendas, não o dinheiro que está na conta.'
          : 'Vendas menos o custo das peças e os gastos lançados nestas datas. É o resultado das vendas, não o dinheiro que está na conta.'}
      </Text>
      {!!onFinance && <AppButton variant="ghost" size="sm" label="Ver o dinheiro das contas" icon="wallet-outline" onPress={onFinance} />}
    </AppCard>
  );
}

/** A conta que chega no lucro: vendeu, - custo das peças, - gastos, - brindes e - vales (só admin). Soma das linhas = o número do topo. */
function Account({ data, isMonth }: { data: MonthlyResult; isMonth: boolean }) {
  const here = isMonth ? 'neste mês' : 'neste período';
  const n = (v: number) => v.toLocaleString('pt-BR');
  const salesLine = `${n(data.sales_count)} ${data.sales_count === 1 ? 'venda' : 'vendas'} · ${n(data.units_sold)} ${data.units_sold === 1 ? 'peça' : 'peças'}`;
  const TEXT: Record<ResultLine['key'], { label: string; hint: string; sub?: string }> = {
    revenue: { label: 'Quanto você vendeu', sub: salesLine, hint: `Tudo que as clientes pagaram ${here}, já sem as devoluções. Inclui o que ainda vai receber (crediário e cartão) e a parte paga com Vale-compras.` },
    cmv: { label: 'Custo das peças vendidas', hint: 'O que você pagou pelas peças que saíram, com a parte das despesas de cada compra (frete, embalagem, taxa...).' },
    expenses: { label: 'Gastos da loja', hint: `Aluguel, luz, salários, peças perdidas e outros gastos ${isMonth ? 'do mês' : 'do período'}. As despesas de uma compra já estão no custo das peças.` },
    gifts: { label: 'Brindes dados', hint: 'O que você pagou pelas peças que deu sem cobrar.' },
    vouchers: { label: 'Vales-compras usados', sub: data.vouchers_count ? plural(data.vouchers_count, 'venda', 'vendas') : undefined, hint: 'O que você deixou de cobrar nas vendas pagas com Vale-compras. A venda entra pelo preço cheio e não sai dinheiro de nenhuma conta.' },
  };
  const gross = grossProfit(data);
  const revenue = Number(data.revenue);
  return (
    <AppCard title="Como chegamos nesse lucro">
      {resultLines(data).map((l) => (
        <React.Fragment key={l.key}>
          <PLRow label={TEXT[l.key].label} sub={TEXT[l.key].sub} hint={TEXT[l.key].hint} value={l.value} sign={l.sign} />
          {l.key === 'cmv' && (
            <PLRow
              subtotal
              label="Lucro das vendas"
              sub={revenue > 0 ? `${formatPercent((gross / revenue) * 100, 0)} do que você vendeu` : undefined}
              hint={`Vendeu menos o custo das peças, antes dos gastos da loja. É o número certo para comparar períodos diferentes: os gastos entram na conta no dia em que foram lançados, então mudam de um período para outro.`}
              value={gross}
              sign="+"
            />
          )}
        </React.Fragment>
      ))}
    </AppCard>
  );
}

/**
 * Só em 7 dias, 30 dias ou datas escolhidas. Responde a dúvida "por que o lucro de poucos dias saiu maior que o do mês?":
 * o gasto entra no dia em que foi lançado, então o que foi lançado fora das datas não está nesta conta.
 * Quando o período cabe num mês, mostra os dois lado a lado (mesmos números das duas abas).
 */
function PeriodExplain({ data, range, compare, monthName }: { data: MonthlyResult; range: { start: string; end: string }; compare: MonthCompare | null; monthName: string }) {
  const dates = `${isoToBr(range.start)} a ${isoToBr(range.end)}`;
  if (!compare) {
    // período que passa de um mês para o outro: não há "o mês" para comparar, só avisar o que entra
    return (
      <AppCard tone="info" title="O que entra nesta conta">
        <Text style={styles.stateText}>
          {`Entram só os gastos e brindes lançados de ${dates}. O que foi lançado em outras datas fica de fora, por isso o lucro final de períodos diferentes não deve ser comparado. Para comparar, use o “Lucro das vendas”.`}
        </Text>
      </AppCard>
    );
  }
  const LABEL: Record<MonthCompare['rows'][number]['key'], string> = {
    revenue: 'Quanto você vendeu', gross: 'Lucro das vendas', expenses: 'Gastos da loja', gifts: 'Brindes dados', vouchers: 'Vales-compras usados', net: 'Lucro final',
  };
  const rows = compare.rows.filter((r) => (r.key !== 'gifts' && r.key !== 'vouchers') || r.period !== 0 || r.month !== 0);
  const net = compare.rows.find((r) => r.key === 'net')!;
  return (
    <AppCard tone="info" title={`Comparado com ${monthName} inteiro`}>
      <View style={styles.cmpHead}>
        <Text style={styles.cmpHeadLabel} />
        <Text style={styles.cmpHeadCol} numberOfLines={1}>Estas datas</Text>
        <Text style={styles.cmpHeadCol} numberOfLines={1}>{monthName}</Text>
      </View>
      {rows.map((r) => {
        const strong = r.key === 'net' || r.key === 'gross';
        return (
          <View key={r.key} style={styles.cmpRow} testID={`comparar-${r.key}`}>
            <Text style={[styles.cmpLabel, strong && styles.cmpStrong]} numberOfLines={2}>{LABEL[r.key]}</Text>
            <Text style={[styles.cmpVal, strong && styles.cmpStrong]} numberOfLines={1}>{formatCurrency(r.period)}</Text>
            <Text style={[styles.cmpVal, strong && styles.cmpStrong]} numberOfLines={1}>{formatCurrency(r.month)}</Text>
          </View>
        );
      })}
      {compare.outside > 0.005 ? (
        <Text style={styles.stateText} testID="comparar-explica">
          {`Entram só os gastos e brindes lançados de ${dates}. ${formatCurrency(compare.outside)} de gastos e brindes de ${monthName} foram lançados em outras datas e ficam de fora${compare.periodHigher ? `: por isso o lucro final destas datas (${formatCurrency(net.period)}) saiu maior que o do mês (${formatCurrency(net.month)}), mesmo com menos vendas` : ''}. Para comparar períodos, olhe o “Lucro das vendas”.`}
        </Text>
      ) : (
        <Text style={styles.stateText} testID="comparar-explica">
          {`Todos os gastos e brindes de ${monthName} foram lançados dentro destas datas. A diferença entre as duas colunas é só de vendas.`}
        </Text>
      )}
    </AppCard>
  );
}

/** Só aparece quando há problema real: mês com venda e nenhum gasto lançado deixa o lucro maior do que é. */
function Attention({ data, onAddExpense, isCurrent, isMonth }: { data: MonthlyResult; onAddExpense: () => void; isCurrent: boolean; isMonth: boolean }) {
  // Gasto da loja é lançado por mês: em 7 ou 30 dias a falta dele não quer dizer esquecimento
  if (!isMonth) return null;
  // Os gastos da loja são lançados sempre no primeiro dia do mês: o aviso só vale a partir do dia 2 (mês fechado sempre vale).
  if (isCurrent && new Date().getDate() < 2) return null;
  if (!(data.sales_count > 0 && Number(data.total_expenses) === 0)) return null;
  return (
    <AppCard tone="warning" title="Nenhum gasto lançado neste mês">
      <Text style={styles.stateText}>Sem os gastos da loja (aluguel, luz, salários), o lucro fica maior do que é de verdade.</Text>
      <AppButton variant="outlined" size="sm" label="Lançar gasto" icon="add" onPress={onAddExpense} />
    </AppCard>
  );
}

function PeriodChip({ text, on, color, icon, onPress }: { text: string; on: boolean; color: string; icon?: string; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.7}
      style={[styles.chip, on && { borderColor: color, backgroundColor: color + '14' }]}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
    >
      {!!icon && <Ionicons name={icon as any} size={14} color={on ? color : Colors.light.textSecondary} />}
      <Text style={[styles.chipText, on && { color }]}>{text}</Text>
    </TouchableOpacity>
  );
}

function PLRow({
  label, value, sign, hint, sub, subtotal,
}: {
  label: string;
  hint?: string;
  sub?: string;
  value: number;
  /** "+" entra no lucro, "-" sai dele. Zero é neutro e sem sinal. */
  sign: '+' | '-';
  /** Linha de soma parcial ("=" em vez de "+" ou "−"), com fundo próprio no lugar de um traço divisor. */
  subtotal?: boolean;
}) {
  // a explicação fica recolhida: quem já leu não precisa lê-la de novo toda vez
  const [open, setOpen] = useState(false);
  const zero = Math.abs(value) < 0.005;
  const color = zero ? ZERO : subtotal ? (value >= 0 ? POS : NEG) : sign === '+' ? POS : COST;
  return (
    <View style={subtotal ? styles.subtotalBox : undefined}>
      <TouchableOpacity
        style={styles.plRow}
        onPress={hint ? () => setOpen((v) => !v) : undefined}
        activeOpacity={hint ? 0.7 : 1}
        accessibilityRole={hint ? 'button' : undefined}
        accessibilityState={hint ? { expanded: open } : undefined}
        accessibilityLabel={`${label}, ${zero ? '' : sign === '-' ? 'menos ' : ''}${formatCurrency(Math.abs(value))}`}
      >
        <View style={styles.plTexts}>
          <Text style={[styles.plRowLabel, subtotal && styles.plRowLabelBold]}>{label}</Text>
          {!!sub && <Text style={styles.plRowSub}>{sub}</Text>}
        </View>
        <View style={styles.plValue}>
          {!zero && <Text style={[styles.plSign, { color }]}>{subtotal ? '=' : sign === '-' ? '−' : '+'}</Text>}
          <Money value={Math.abs(value)} size={16} minSize={11} color={color} style={styles.plMoney} />
        </View>
        {!!hint && <Ionicons name={open ? 'chevron-up' : 'information-circle-outline'} size={20} color={Colors.light.textSecondary} />}
      </TouchableOpacity>
      {!!hint && open && <Text style={styles.hint}>{hint}</Text>}
    </View>
  );
}

function ExpenseBreakdown({ items, total }: { items: ExpenseByCategoryItem[]; total: number }) {
  if (items.length === 0) return null;
  return (
    <AppCard title="Para onde foram os gastos da loja">
      {items.map((item) => {
        const pct = total > 0 ? (item.total / total) * 100 : 0;
        return (
          <View key={item.category_id} style={styles.catRow}>
            <View style={[styles.catDot, { backgroundColor: item.color }]}>
              <Ionicons name={item.icon as any} size={14} color={Colors.light.white} />
            </View>
            <Text style={styles.catName}>{item.category}</Text>
            <View style={styles.catRight}>
              <Text style={styles.catValue}>{formatCurrency(item.total)}</Text>
              <Text style={styles.catPct}>{`${formatPercent(pct, 0)} dos gastos`}</Text>
            </View>
          </View>
        );
      })}
    </AppCard>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.backgroundSecondary },
  chipsBar: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.sm, paddingHorizontal: theme.spacing.md, paddingTop: theme.spacing.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 36, borderWidth: 1.5, borderColor: Colors.light.border, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6, backgroundColor: Colors.light.background },
  chipText: { fontSize: 13, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  rangeBox: { paddingHorizontal: theme.spacing.md, paddingBottom: theme.spacing.sm },
  monthNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: theme.spacing.xs, gap: theme.spacing.sm },
  monthCenter: { alignItems: 'center', minWidth: 200, flexShrink: 1 },
  monthLabel: { fontWeight: theme.fontWeight.bold, color: Colors.light.text, textAlign: 'center', fontSize: theme.fontSize.xl },
  monthSub: { fontSize: 12, color: Colors.light.textSecondary, textAlign: 'center' },
  // folga embaixo: a barra de navegação fixa (e a área segura do iPhone) não pode cobrir o último item
  content: { padding: theme.spacing.md, paddingBottom: 120 },
  stack: { gap: theme.spacing.md },
  columns: { flexDirection: 'row', gap: theme.spacing.lg, alignItems: 'flex-start' },
  leftCol: { width: 420, gap: theme.spacing.md },
  rightCol: { flex: 1, minWidth: 0, gap: theme.spacing.md },
  stateText: { fontSize: 14, lineHeight: 20, color: Colors.light.text },
  answerHead: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm },
  answerTitle: { fontWeight: theme.fontWeight.bold, fontSize: theme.fontSize.md, flex: 1 },
  answerValue: { fontWeight: theme.fontWeight.extrabold, letterSpacing: -0.5 },
  answerNote: { fontSize: theme.fontSize.sm, fontWeight: theme.fontWeight.semibold },
  answerWhat: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary },
  plRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, minHeight: 44 },
  plTexts: { flex: 1, minWidth: 0 },
  plRowLabel: { fontSize: 14, color: Colors.light.text },
  plRowLabelBold: { fontWeight: theme.fontWeight.bold },
  subtotalBox: { backgroundColor: Colors.light.backgroundSecondary, borderRadius: theme.borderRadius.md, paddingHorizontal: theme.spacing.sm },
  cmpHead: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.spacing.sm },
  cmpHeadLabel: { flex: 1.3 },
  cmpHeadCol: { flex: 1, fontSize: 12, fontWeight: theme.fontWeight.bold, color: Colors.light.textSecondary, textAlign: 'right' },
  cmpRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm, minHeight: 32 },
  cmpLabel: { flex: 1.3, fontSize: 13, color: Colors.light.text },
  cmpVal: { flex: 1, fontSize: 13, color: Colors.light.text, textAlign: 'right' },
  cmpStrong: { fontWeight: theme.fontWeight.bold },
  plRowSub: { fontSize: 12, color: Colors.light.textSecondary },
  plValue: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  plSign: { fontSize: 16, fontWeight: theme.fontWeight.bold },
  plMoney: { fontWeight: theme.fontWeight.semibold },
  hint: { fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary, marginTop: 2 },
  catRow: { flexDirection: 'row', alignItems: 'center', gap: theme.spacing.md, paddingVertical: theme.spacing.xs },
  catDot: { width: 30, height: 30, borderRadius: 15, justifyContent: 'center', alignItems: 'center' },
  catName: { flex: 1, fontSize: 13, color: Colors.light.text },
  catRight: { alignItems: 'flex-end' },
  catPct: { fontSize: 12, color: Colors.light.textSecondary },
  catValue: { fontSize: 13, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
});
