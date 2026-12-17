/**
 * Períodos de datas do extrato e do relatório de vendas (puras, testáveis com node: `node scripts/test-period-range.mts`).
 * Datas em AAAA-MM-DD do dia LOCAL (toISOString() usa UTC e, depois das 21h no Brasil, vira o dia seguinte).
 */
const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export type RangeKey = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'this_month';

/** De e até (inclusive) de cada atalho. "7 dias" conta hoje mais os 6 anteriores. */
export function rangeFor(key: RangeKey, now: Date = new Date()): { start: string; end: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  switch (key) {
    case 'today': return { start: iso(today), end: iso(today) };
    case 'yesterday': return { start: iso(addDays(today, -1)), end: iso(addDays(today, -1)) };
    case 'last_7_days': return { start: iso(addDays(today, -6)), end: iso(today) };
    case 'last_30_days': return { start: iso(addDays(today, -29)), end: iso(today) };
    case 'this_month': return { start: iso(new Date(today.getFullYear(), today.getMonth(), 1)), end: iso(today) };
  }
}

/**
 * Períodos do seletor "Selecionar período" (`components/PeriodFilter.tsx`), o mesmo em Vendas, Início, Despesas e Perdas de estoque.
 * "custom" = duas datas escolhidas no calendário (`CustomRange`).
 */
export type PeriodKey =
  | 'today' | 'yesterday' | 'last_7_days' | 'last_15_days'
  | 'this_month' | 'last_30_days' | 'last_2_months' | 'last_3_months' | 'last_6_months' | 'this_year'
  | 'custom';

export type CustomRange = { start: string; end: string };   // AAAA-MM-DD

/** Nome de cada período, como aparece no seletor e no título da tela. */
export const PERIOD_LABELS: Record<Exclude<PeriodKey, 'custom'>, string> = {
  today: 'Hoje',
  yesterday: 'Ontem',
  last_7_days: 'Últimos 7 dias',
  last_15_days: 'Últimos 15 dias',
  this_month: 'Este Mês',
  last_30_days: 'Últimos 30 dias',
  last_2_months: 'Últimos 2 meses',
  last_3_months: 'Últimos 3 meses',
  last_6_months: 'Últimos 6 meses',
  this_year: 'Este Ano',
};

/**
 * De e até (AAAA-MM-DD) de cada período do seletor. Mesma conta do servidor do Início (`get_period_dates`):
 * hoje, ontem, "7 dias" e "15 dias" contam hoje; "Últimos 30 dias" é hoje menos 30 (como sempre foi nestas telas: o
 * "30 dias" do Extrato e do Resultado, em `rangeFor`, conta 30 dias com hoje); 2, 3 e 6 meses voltam ao mesmo dia do mês.
 * "custom" sem datas ainda volta ao mês atual. Datas do dia LOCAL (toISOString() vira o dia seguinte depois das 21h).
 */
export function periodDates(
  period: PeriodKey, custom?: CustomRange | null, now: Date = new Date(),
): { start_date: string; end_date: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const span = (start: Date, end: Date = today) => ({ start_date: iso(start), end_date: iso(end) });
  switch (period) {
    case 'today': return span(today);
    case 'yesterday': return span(addDays(today, -1), addDays(today, -1));
    case 'last_7_days': return span(addDays(today, -6));
    case 'last_15_days': return span(addDays(today, -14));
    case 'last_30_days': return span(addDays(today, -30));
    case 'last_2_months': return span(new Date(today.getFullYear(), today.getMonth() - 2, today.getDate()));
    case 'last_3_months': return span(new Date(today.getFullYear(), today.getMonth() - 3, today.getDate()));
    case 'last_6_months': return span(new Date(today.getFullYear(), today.getMonth() - 6, today.getDate()));
    case 'this_year': return span(new Date(today.getFullYear(), 0, 1));
    case 'custom':
      if (custom?.start && custom?.end) return { start_date: custom.start, end_date: custom.end };
      return span(new Date(today.getFullYear(), today.getMonth(), 1));
    case 'this_month':
    default: return span(new Date(today.getFullYear(), today.getMonth(), 1));
  }
}

/** "15/12/2026" (um dia só), "01/12 a 15/12/2026" ou "20/12/2025 a 10/01/2026": o período escolhido em texto curto. */
export function customRangeText(custom?: CustomRange | null): string {
  if (!custom?.start || !custom?.end) return '';
  const s = isoToBr(custom.start);
  const e = isoToBr(custom.end);
  if (custom.start === custom.end) return e;
  return custom.start.slice(0, 4) === custom.end.slice(0, 4) ? `${s.slice(0, 5)} a ${e}` : `${s} a ${e}`;
}

/** Versão curta para o botão do filtro: "15/12", "01/12 a 15/12" ou "20/12/25 a 10/01/26". */
export function customRangeShortText(custom?: CustomRange | null): string {
  if (!custom?.start || !custom?.end) return '';
  const [sy, sm, sd] = custom.start.split('-');
  const [ey, em, ed] = custom.end.split('-');
  if (custom.start === custom.end) return `${ed}/${em}`;
  if (sy === ey) return `${sd}/${sm} a ${ed}/${em}`;
  return `${sd}/${sm}/${sy.slice(2)} a ${ed}/${em}/${ey.slice(2)}`;
}

/** Nome do período para o título: o do seletor, ou as datas escolhidas. */
export function periodLabelFor(period: PeriodKey, custom?: CustomRange | null): string {
  if (period === 'custom') return customRangeText(custom) || 'Escolher datas';
  return PERIOD_LABELS[period] ?? PERIOD_LABELS.this_month;
}

/** O nome do período dentro de uma frase: "este mês", "hoje", "nos últimos 7 dias", "de 01/12 a 15/12/2026". */
export function periodPhrase(label: string): string {
  const l = String(label ?? '').trim();
  if (/^\d/.test(l)) return /^\d{2}\/\d{2}\/\d{4}$/.test(l) ? `em ${l}` : `de ${l}`;
  const lower = l.toLowerCase();
  if (lower.startsWith('últimos') || lower.startsWith('ultimos')) return `nos ${lower}`;
  return lower;
}

/** DD/MM/AAAA -> AAAA-MM-DD; vazio se a data não existe (31/02, mês 13...). */
export function parseBr(value: string): string {
  const m = String(value ?? '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return '';
  const d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  if (d.getFullYear() !== Number(m[3]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[1])) return '';
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export type RangeCheck = { ok: true; start: string; end: string } | { ok: false; error: string };

/** Confere as duas datas digitadas. Data final no futuro vira hoje; no máximo 1 ano por vez. */
export function checkRange(startBr: string, endBr: string, now: Date = new Date()): RangeCheck {
  const s = parseBr(startBr);
  const e = parseBr(endBr);
  if (!s) return { ok: false, error: 'Escreva a data inicial no formato dia/mês/ano, por exemplo 01/11/2026.' };
  if (!e) return { ok: false, error: 'Escreva a data final no formato dia/mês/ano, por exemplo 15/11/2026.' };
  const today = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  if (s > today) return { ok: false, error: 'A data inicial ainda não chegou.' };
  const end = e > today ? today : e;
  if (s > end) return { ok: false, error: 'A data inicial vem depois da data final.' };
  const days = Math.round((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${s}T00:00:00Z`).getTime()) / 86400000);
  if (days > 366) return { ok: false, error: 'Escolha no máximo 1 ano por vez.' };
  return { ok: true, start: s, end };
}

/** AAAA-MM-DD -> DD/MM/AAAA (para mostrar o que foi escolhido). */
export function isoToBr(value: string): string {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}
