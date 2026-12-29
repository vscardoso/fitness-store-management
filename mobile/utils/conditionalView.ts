/**
 * Textos e ordem das telas de condicional (lista e detalhe), sem React: testado em scripts/test-conditional-view.mts.
 *
 * Regra de tela (revisão de 04/12/2026): o topo do envio diz em UMA frase como ele está e qual é o próximo passo;
 * a lista mostra primeiro o que pede ação (atrasado, vence hoje, não saiu na hora).
 * Datas do servidor vêm em UTC sem fuso; a conta de "hoje" é no horário do aparelho (Brasília).
 */

export type Tone = 'danger' | 'warn' | 'info' | 'ok' | 'muted';

export interface ShipmentLike {
  id: number;
  status: string;
  deadline?: string | null;
  departure_datetime?: string | null;
  sent_at?: string | null;
  returned_at?: string | null;
  created_at?: string | null;
  is_overdue?: boolean;
  total_items_sent?: number;
  total_items_kept?: number;
  total_value_sent?: number;
  total_value_kept?: number;
}

const FINAL = new Set(['RETURNED_NO_SALE', 'COMPLETED_PARTIAL_SALE', 'COMPLETED_FULL_SALE', 'CANCELLED']);
const DAY = 86_400_000;

export function parseUtc(v?: string | null): Date | null {
  if (!v) return null;
  const s = /[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** dias de calendário de `a` até `b` (b - a), no fuso do aparelho */
export function calendarDays(a: Date, b: Date): number {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
}

const pad = (n: number) => String(n).padStart(2, '0');
export const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const ddmm = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;

/** "hoje às 15:00", "amanhã às 15:00", "ontem às 15:00" ou "12/12 às 15:00" */
export function whenText(d: Date, now: Date): string {
  const days = calendarDays(now, d);
  const day = days === 0 ? 'hoje' : days === 1 ? 'amanhã' : days === -1 ? 'ontem' : ddmm(d);
  return `${day} às ${hhmm(d)}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const money = (v: number) => `R$ ${(Math.round((v || 0) * 100) / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

export const isFinal = (status: string) => FINAL.has(status);

export function isLate(s: ShipmentLike, now: Date): boolean {
  if (isFinal(s.status) || s.status === 'PENDING') return false;
  if (s.status === 'OVERDUE') return true;
  const dl = parseUtc(s.deadline);
  return !!dl && dl.getTime() <= now.getTime();
}

/** situação que pede ação agora (para ordenar a lista e pintar o selo) */
export type Urgency = 'late' | 'today' | 'notsent' | 'out' | 'pending' | 'done';

export function urgency(s: ShipmentLike, now: Date): Urgency {
  if (isFinal(s.status)) return 'done';
  if (s.status === 'PENDING') {
    const dep = parseUtc(s.departure_datetime);
    // 30 minutos de folga: quem escolhe "agora" via "Não saiu na hora" no instante em que criava o envio
    return dep && dep.getTime() + 30 * 60000 <= now.getTime() ? 'notsent' : 'pending';
  }
  if (isLate(s, now)) return 'late';
  const dl = parseUtc(s.deadline);
  if (dl && calendarDays(now, dl) === 0) return 'today';
  return 'out';
}

const ORDER: Record<Urgency, number> = { late: 0, today: 1, notsent: 2, out: 3, pending: 4, done: 5 };

/** lista: o que pede ação primeiro; dentro do mesmo grupo, o prazo mais próximo (finalizados: o mais recente) */
export function sortShipments<T extends ShipmentLike>(list: T[], now: Date): T[] {
  const key = (s: T) => {
    const u = urgency(s, now);
    if (u === 'done') return -(parseUtc(s.returned_at || s.created_at)?.getTime() ?? 0);
    const d = parseUtc(u === 'pending' || u === 'notsent' ? s.departure_datetime : s.deadline);
    return d ? d.getTime() : Number.MAX_SAFE_INTEGER;
  };
  return [...list].sort((a, b) => ORDER[urgency(a, now)] - ORDER[urgency(b, now)] || key(a) - key(b) || b.id - a.id);
}

/** selo curto da lista */
export function listBadge(s: ShipmentLike, now: Date): { text: string; tone: Tone } {
  const u = urgency(s, now);
  const dl = parseUtc(s.deadline);
  const dep = parseUtc(s.departure_datetime);
  switch (u) {
    case 'late': {
      const days = dl ? calendarDays(dl, now) : 0;
      return { text: days >= 1 ? `Atrasado há ${plural(days, 'dia', 'dias')}` : 'Atrasado', tone: 'danger' };
    }
    case 'today': return { text: `Vence hoje às ${hhmm(dl!)}`, tone: 'warn' };
    case 'notsent': return { text: 'Não saiu na hora', tone: 'warn' };
    case 'pending': return { text: dep ? `Sai ${whenText(dep, now)}` : 'Ainda não saiu', tone: 'info' };
    case 'out': return { text: dl ? `Volta ${whenText(dl, now)}` : 'Com a cliente', tone: 'info' };
    default: {
      if (s.status === 'CANCELLED') return { text: 'Cancelado', tone: 'muted' };
      if (s.status === 'RETURNED_NO_SALE') return { text: 'Voltou tudo', tone: 'muted' };
      if (s.status === 'COMPLETED_FULL_SALE') return { text: 'Ficou com tudo', tone: 'ok' };
      return { text: 'Venda parcial', tone: 'ok' };
    }
  }
}

/** topo do detalhe: como está e o que fazer agora */
export function heroCopy(s: ShipmentLike, now: Date): { tone: Tone; icon: string; title: string; detail: string } {
  const dl = parseUtc(s.deadline);
  const dep = parseUtc(s.departure_datetime);
  const sent = s.total_items_sent ?? 0;
  const kept = s.total_items_kept ?? 0;
  switch (urgency(s, now)) {
    case 'pending':
      return { tone: 'info', icon: 'time-outline', title: 'Ainda não saiu',
        detail: `${dep ? `Saída marcada para ${whenText(dep, now)}. ` : ''}Toque em "Marcar como enviado" quando o pacote sair.` };
    case 'notsent':
      return { tone: 'warn', icon: 'alert-circle-outline', title: 'Não saiu na hora marcada',
        detail: `Era para sair ${whenText(dep!, now)}. Marque como enviado quando sair, ou cancele o envio.` };
    case 'late': {
      const days = dl ? calendarDays(dl, now) : 0;
      return { tone: 'danger', icon: 'alert-circle-outline',
        title: days >= 1 ? `Atrasado há ${plural(days, 'dia', 'dias')}` : 'Prazo vencido',
        detail: `${dl ? `O prazo era ${whenText(dl, now)}. ` : ''}Combine a devolução e, quando as peças voltarem, marque o que ficou.` };
    }
    case 'today':
      return { tone: 'warn', icon: 'time-outline', title: `Vence hoje às ${hhmm(dl!)}`,
        detail: 'Quando as peças voltarem, bipe ou marque o que ficou com a cliente.' };
    case 'out':
      return { tone: 'info', icon: 'bag-handle-outline', title: 'Com a cliente',
        detail: `${dl ? `Devolver até ${whenText(dl, now)}. ` : ''}Quando as peças voltarem, bipe ou marque o que ficou.` };
    default:
      if (s.status === 'CANCELLED') return { tone: 'muted', icon: 'close-circle-outline', title: 'Envio cancelado', detail: 'As peças voltaram ao estoque.' };
      if (s.status === 'RETURNED_NO_SALE') return { tone: 'muted', icon: 'return-up-back-outline', title: 'Voltou tudo', detail: 'A cliente não ficou com nenhuma peça. Tudo voltou ao estoque.' };
      if (s.status === 'COMPLETED_FULL_SALE') return { tone: 'ok', icon: 'checkmark-circle-outline', title: 'Ficou com tudo', detail: `Venda de ${money(s.total_value_kept ?? 0)} registrada.` };
      return { tone: 'ok', icon: 'checkmark-circle-outline', title: 'Venda parcial',
        detail: `Ficou com ${kept} de ${plural(sent, 'peça', 'peças')} (${money(s.total_value_kept ?? 0)}). O resto voltou ao estoque.` };
  }
}

export interface ItemDraft { quantity_kept: number; quantity_returned: number; quantity_damaged: number; quantity_lost: number }

/** o que foi decidido para a peça na devolução */
export function itemDecision(p: ItemDraft | undefined, sent: number): 'none' | 'kept' | 'returned' | 'loss' | 'mixed' | 'partial' {
  if (!p) return 'none';
  const total = p.quantity_kept + p.quantity_returned + p.quantity_damaged + p.quantity_lost;
  if (total === 0) return 'none';
  if (total < sent) return 'partial';
  if (p.quantity_kept === sent) return 'kept';
  if (p.quantity_returned === sent) return 'returned';
  if (p.quantity_damaged + p.quantity_lost === sent) return 'loss';
  return 'mixed';
}

/** texto do botão principal da devolução */
export function finishLabel(missingPieces: number, keptCount: number, keptValue: number): string {
  if (missingPieces > 0) return `Falta marcar ${plural(missingPieces, 'peça', 'peças')}`;
  // ficou peça: o botão leva ao pagamento (checkout do PDV); não grava nada ainda
  return keptCount > 0 ? `Ir ao pagamento ${money(keptValue)}` : 'Concluir devolução';
}

/** link do WhatsApp da cliente (Brasil: põe o 55 quando falta); null se o telefone não serve */
export function whatsappLink(phone?: string | null): string | null {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return null;
  const full = d.length <= 11 ? `55${d}` : d;
  return `https://wa.me/${full}`;
}
