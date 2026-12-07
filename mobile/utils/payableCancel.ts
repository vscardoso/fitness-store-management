/**
 * Texto de "quem cancelou, quando e por quê" no cartão de uma despesa a pagar cancelada.
 * O servidor manda `canceled_at` (instante), `canceled_by` (nome ou e-mail) e `cancel_reason`; contas canceladas antes do
 * registro de motivo vêm sem motivo, e o texto diz isso em vez de esconder. Nada é inventado: o que falta aparece como falta.
 */
export interface PayableCancelLike {
  canceled_at?: string | null;
  canceled_by?: string | null;
  cancel_reason?: string | null;
}

export interface CancelInfo {
  /** Primeira linha: "Por Maria em 05/12 às 08:20" */
  who: string;
  /** Segunda linha: "Motivo: Lancei errado" ou "Motivo não registrado" */
  reason: string;
}

/** Instante do servidor ("2026-12-05T11:20:10+00:00", ou sem fuso = UTC) em "05/12 às 08:20" no fuso do aparelho. */
export function cancelWhenText(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '';
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(iso);
  const d = new Date(hasZone ? iso : `${iso}Z`);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone });
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  return `${day} às ${time}`;
}

export function cancelInfo(p: PayableCancelLike, timeZone?: string): CancelInfo {
  const by = (p.canceled_by ?? '').trim();
  const when = cancelWhenText(p.canceled_at, timeZone);
  const reason = (p.cancel_reason ?? '').trim();
  const who = by && when ? `Por ${by} em ${when}`
    : by ? `Por ${by}`
    : when ? `Em ${when}, sem registro de quem cancelou`
    : 'Sem registro de quem cancelou';
  return { who, reason: reason ? `Motivo: ${reason}` : 'Motivo não registrado' };
}
