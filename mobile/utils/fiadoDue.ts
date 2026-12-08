/**
 * Crediário: o que dizer de cada parcela (quando vence, se está atrasada, se foi paga) e como somar por cliente.
 * Tudo puro, sem tela: o dia de "hoje" entra de fora (`todayIso`), então o teste fixa a data.
 * Datas são dia de calendário (AAAA-MM-DD), lidas pelas partes, nunca por `new Date(string)` (vira o dia anterior no Brasil).
 */
export type DueTone = 'late' | 'soon' | 'later' | 'paid' | 'muted';

export interface DueInput {
  status: 'open' | 'partial' | 'paid' | 'canceled';
  overdue: boolean;
  due_date: string;
  last_received_on?: string | null;
  abated_amount?: number;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** Número do dia (dias desde 1970, calendário puro) ou null se não for AAAA-MM-DD. */
function dayNumber(iso: string): number | null {
  const m = DAY.exec(iso ?? '');
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** Hoje (dia de calendário do aparelho) em AAAA-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Quantos dias faltam para `iso` (negativo = já passou). Null se alguma data for inválida. */
export function daysUntil(iso: string, today: string): number | null {
  const a = dayNumber(iso);
  const b = dayNumber(today);
  return a == null || b == null ? null : a - b;
}

/** "14/12" no ano de hoje; "07/01/2027" em outro ano (sem o ano, janeiro pareceria o que passou). */
export function shortDay(iso: string, today: string): string {
  const m = DAY.exec(iso ?? '');
  if (!m) return iso ?? '';
  const sameYear = m[1] === today.slice(0, 4);
  return sameYear ? `${m[3]}/${m[2]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

const dias = (n: number) => (n === 1 ? '1 dia' : `${n} dias`);

/** Frase de vencimento da parcela e o tom dela (a tela escolhe a cor pelo tom). */
export function dueInfo(r: DueInput, today: string): { text: string; tone: DueTone } {
  if (r.status === 'canceled') return { text: (r.abated_amount ?? 0) > 0 ? 'Abatida por devolução' : 'Cancelada', tone: 'muted' };

  if (r.status === 'paid') {
    const late = r.last_received_on ? daysUntil(r.last_received_on, r.due_date) : null;
    if (late == null) return { text: 'Paga', tone: 'paid' };
    if (late <= 0) return { text: 'Paga no prazo', tone: 'paid' };
    return { text: `Paga com ${dias(late)} de atraso`, tone: 'paid' };
  }

  const diff = daysUntil(r.due_date, today);
  const when = shortDay(r.due_date, today);
  // quem decide se está atrasada é o servidor (dia do Brasil); a conta de dias só escreve a frase
  if (r.overdue) {
    if (diff != null && diff < 0) return { text: `Venceu há ${dias(-diff)} · ${when}`, tone: 'late' };
    return { text: `Venceu em ${when}`, tone: 'late' };
  }
  if (diff == null) return { text: `Vence em ${when}`, tone: 'later' };
  if (diff <= 0) return { text: 'Vence hoje', tone: 'soon' };
  if (diff === 1) return { text: `Vence amanhã · ${when}`, tone: 'soon' };
  return { text: `Vence dia ${when} · em ${dias(diff)}`, tone: diff <= 7 ? 'soon' : 'later' };
}

/** Um recebimento da parcela em uma linha: "05/12 · PIX · R$ 99,90" (dia, forma e valor; a mesma ordem em todo lugar). */
export function payLine(p: { received_on: string; method_label: string; amount: number }, today: string, money: (n: number) => string): string {
  return `${shortDay(p.received_on, today)} · ${p.method_label} · ${money(p.amount)}`;
}

export interface GroupInput {
  outstanding: number;
  received_amount: number;
  status: DueInput['status'];
  last_received_on?: string | null;
}

/** Frase embaixo do nome da cliente: o que ela deve, ou que quitou, ou que não há nada a receber. */
export function groupSummary(items: GroupInput[], money: (n: number) => string): string {
  const owed = items.reduce((s, r) => s + r.outstanding, 0);
  const received = items.reduce((s, r) => s + r.received_amount, 0);
  if (owed > 0.004) {
    const open = items.filter((r) => r.outstanding > 0.004).length;
    return `Deve ${money(owed)} · ${open === 1 ? '1 parcela' : `${open} parcelas`}`;
  }
  return received > 0.004 ? `Quitado · pagou ${money(received)}` : 'Nada a receber';
}

/** Último dia em que a cliente pagou algo (para ordenar "Pagas" do mais recente para o mais antigo). */
export function lastPaidDay(items: GroupInput[]): string {
  return items.reduce((best, r) => (r.last_received_on && r.last_received_on > best ? r.last_received_on : best), '');
}
