/**
 * Estado do seletor "Selecionar período" (`components/PeriodFilter.tsx`) e as datas que ele vale.
 * Vendas, Início, Despesas e Perdas de estoque usam o mesmo hook: o que a pessoa escolhe (Hoje, 7 dias, Este mês, duas
 * datas do calendário...) vira `start_date`/`end_date` na mesma conta (`utils/periodRange.ts`, testada com node).
 *
 *   const pf = usePeriodFilter();
 *   getSales({ start_date: pf.dates.start_date, end_date: pf.dates.end_date });
 *   <PeriodFilter {...pf.filterProps} compact />
 */
import { useCallback, useMemo, useState } from 'react';

import {
  periodDates, periodLabelFor, type CustomRange, type PeriodKey,
} from '@/utils/periodRange';

export function usePeriodFilter(initial: PeriodKey = 'this_month') {
  const [period, setPeriodState] = useState<PeriodKey>(initial);
  const [custom, setCustom] = useState<CustomRange | null>(null);

  // "hoje" é lido quando a pessoa troca o período (como sempre foi nestas telas)
  const dates = useMemo(() => periodDates(period, custom), [period, custom]);
  const label = periodLabelFor(period, custom);

  const setPeriod = useCallback((value: PeriodKey) => setPeriodState(value), []);
  const applyCustom = useCallback((range: CustomRange) => {
    setCustom(range);
    setPeriodState('custom');
  }, []);

  return {
    period,
    custom,
    dates,
    label,
    /** Parte da chave do React Query: muda quando o período OU as datas escolhidas mudam. */
    key: `${period}:${dates.start_date}:${dates.end_date}`,
    setPeriod,
    filterProps: { value: period, customRange: custom, onChange: setPeriod, onCustomRange: applyCustom },
  };
}

export type PeriodFilterState = ReturnType<typeof usePeriodFilter>;
