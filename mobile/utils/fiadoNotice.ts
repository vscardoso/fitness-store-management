/**
 * Crediário: o aviso que fica na tela depois de uma ação (mudou o vencimento, recebeu) em palavras de quem usa o app, e a troca
 * da data na lista NA HORA, sem esperar o servidor responder de novo (antes a lista ficava com a data velha por alguns segundos
 * e a parcela, ao mudar de data, pulava de lugar sem ninguém dizer nada). Tudo puro, sem tela.
 * Datas são dia de calendário (AAAA-MM-DD), lidas pelas partes, nunca por `new Date(string)` (vira o dia anterior no Brasil).
 */
// Sem importar outro arquivo: o teste roda direto no node (scripts/test-fiado-notice.mts), que não resolve import sem extensão.

const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

/** "2026-12-25" vira "25/12/2026". Texto que não é data volta como veio. */
export function brDay(iso: string): string {
  const m = DAY.exec(iso ?? '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso ?? '');
}

export interface FiadoNotice {
  /** Frase pronta para a tela. */
  text: string;
  /** Parcelas que a ação mexeu (a lista destaca estas linhas até a pessoa fechar o aviso). */
  ids: number[];
}

/** "Vencimento mudou: Luzia, #91 · Parcela única. Era 25/12/2026, agora é 20/12/2026. O valor continua o mesmo." */
export function dueChangedNotice(p: { id: number; who?: string | null; label: string; before: string; after: string }): FiadoNotice {
  const who = (p.who ?? '').trim();
  const head = who ? `${who}, ${p.label}` : p.label;
  return {
    text: `Vencimento mudou: ${head}. Era ${brDay(p.before)}, agora é ${brDay(p.after)}. O valor continua o mesmo.`,
    ids: [p.id],
  };
}

/** "Recebido R$ 289,90 de Luzia em 2 parcelas (PIX)." */
export function receivedNotice(p: { ids: number[]; who?: string | null; total: number; method: string }, money: (n: number) => string): FiadoNotice {
  const who = (p.who ?? '').trim();
  return {
    text: `Recebido ${money(p.total)}${who ? ` de ${who}` : ''} em ${p.ids.length} ${p.ids.length === 1 ? 'parcela' : 'parcelas'} (${p.method}).`,
    ids: p.ids,
  };
}

interface DueRow { id: number; due_date: string; overdue: boolean; status: string }

/**
 * A mesma lista com a nova data na parcela `id`. "Venceu" só vale para parcela ainda em aberto cuja data já passou
 * (quem decide de verdade é o servidor, que responde logo depois; aqui só evita mostrar a data velha enquanto espera).
 */
export function withNewDueDate<T extends DueRow>(items: T[], id: number, due: string, today: string): T[] {
  return items.map((r) => (r.id === id
    ? { ...r, due_date: due, overdue: (r.status === 'open' || r.status === 'partial') && due < today }
    : r));
}

/** Dentro de cada cliente, da data mais próxima para a mais distante (empate: a ordem que veio). */
export function byDueDate<T extends { due_date: string }>(items: T[]): T[] {
  return items.map((r, i) => ({ r, i })).sort((a, b) => (a.r.due_date < b.r.due_date ? -1 : a.r.due_date > b.r.due_date ? 1 : a.i - b.i)).map((x) => x.r);
}
