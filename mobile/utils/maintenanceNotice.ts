/**
 * Aviso de manutenção programada, para TODOS os usuários (qualquer loja, qualquer papel, logado ou não).
 * Sem React: testado em scripts/test-aviso-manutencao.mts.
 *
 * O servidor (`GET /system/notice`) manda a hora marcada em UTC; a frase sai na hora do aparelho. O aviso tem 3 fases e
 * cada uma pode ser dispensada separada, para quem tocou em "Entendi" de manhã voltar a ver quando faltar pouco:
 *   antes  → falta mais de 30 minutos ("Manutenção hoje às 21:00")
 *   perto  → faltam 30 minutos ou menos ("Manutenção em 12 minutos")
 *   agora  → passou da hora marcada e o sistema ainda está no ar ("Manutenção começando")
 * Quando o sistema cai de fato, quem fala é a tela "Estamos atualizando o sistema" (SystemUpdateOverlay).
 */
export interface MaintenanceNotice {
  id: number;
  kind: string;
  message: string | null;
  scheduled_at: string;
  expected_minutes: number;
  ends_at: string;
}

export type NoticePhase = 'antes' | 'perto' | 'agora';

export const NEAR_MINUTES = 30;

const two = (n: number) => String(n).padStart(2, '0');
// mesma regra do plural() do app (utils/plural.ts), repetida aqui porque este arquivo roda sozinho nos testes do node
const minutos = (n: number) => `${n} ${n === 1 ? 'minuto' : 'minutos'}`;

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Valida o que veio do servidor; qualquer coisa fora do formato vira "sem aviso" (nunca derruba a tela). */
export function parseNotice(raw: unknown): MaintenanceNotice | null {
  const n = (raw as { notice?: unknown } | null)?.notice as Partial<MaintenanceNotice> | null | undefined;
  if (!n || typeof n !== 'object') return null;
  if (typeof n.id !== 'number' || typeof n.scheduled_at !== 'string' || typeof n.ends_at !== 'string') return null;
  if (Number.isNaN(new Date(n.scheduled_at).getTime()) || Number.isNaN(new Date(n.ends_at).getTime())) return null;
  return {
    id: n.id,
    kind: typeof n.kind === 'string' ? n.kind : 'maintenance',
    message: typeof n.message === 'string' && n.message.trim() ? n.message.trim() : null,
    scheduled_at: n.scheduled_at,
    expected_minutes: typeof n.expected_minutes === 'number' && n.expected_minutes > 0 ? Math.round(n.expected_minutes) : 2,
    ends_at: n.ends_at,
  };
}

/** Fase do aviso agora, ou null quando ele já acabou. */
export function noticePhase(n: MaintenanceNotice, now: Date): NoticePhase | null {
  if (now.getTime() >= new Date(n.ends_at).getTime()) return null;
  const left = new Date(n.scheduled_at).getTime() - now.getTime();
  if (left <= 0) return 'agora';
  return left <= NEAR_MINUTES * 60_000 ? 'perto' : 'antes';
}

/** "hoje às 21:00", "amanhã às 03:00" ou "em 23/12 às 21:00" (fuso do aparelho). */
export function whenText(scheduledAt: string, now: Date): string {
  const d = new Date(scheduledAt);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (sameDay(d, now)) return `hoje às ${hm}`;
  const amanha = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (sameDay(d, amanha)) return `amanhã às ${hm}`;
  const ano = d.getFullYear() !== now.getFullYear() ? `/${d.getFullYear()}` : '';
  return `em ${two(d.getDate())}/${two(d.getMonth() + 1)}${ano} às ${hm}`;
}

/** Título e texto da faixa. O texto próprio do servidor (`message`) vale no lugar do texto padrão, em qualquer fase. */
export function noticeCopy(n: MaintenanceNotice, now: Date): { phase: NoticePhase; title: string; text: string } | null {
  const phase = noticePhase(n, now);
  if (!phase) return null;
  const duracao = `cerca de ${minutos(Math.max(1, n.expected_minutes))}`;
  const d = new Date(n.scheduled_at);
  if (phase === 'agora') {
    return {
      phase,
      title: 'Manutenção começando',
      text: n.message ?? 'Salve o que estiver fazendo. O sistema fica fora do ar por alguns minutos e o app volta sozinho.',
    };
  }
  if (phase === 'perto') {
    const faltam = Math.max(1, Math.ceil((d.getTime() - now.getTime()) / 60_000));
    const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
    return {
      phase,
      title: `Manutenção em ${minutos(faltam)}`,
      text: n.message ?? `Às ${hm} o sistema fica fora do ar por ${duracao}. Termine e salve o que estiver fazendo.`,
    };
  }
  return {
    phase,
    title: `Manutenção ${whenText(n.scheduled_at, now)}`,
    text: n.message ?? `O sistema fica fora do ar por ${duracao}. O que você salvou fica guardado e o app volta sozinho.`,
  };
}

/** Chave de "Entendi": aviso + fase. Mudou a fase ou o aviso, a faixa volta. */
export const dismissKey = (n: MaintenanceNotice, phase: NoticePhase) => `${n.id}:${phase}`;
