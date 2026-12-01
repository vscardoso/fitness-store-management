/**
 * Scanner IA dentro da Receber compra: transforma a resposta da IA (foto da peça) no que a folha da peça nova pré-preenche.
 * Puro (sem tela nem rede), testado em scripts/test-scan-preset.mts.
 *
 * Regra: a IA SUGERE, a pessoa confirma. Nada daqui grava; só pré-preenche nome, categoria, cor, custo e preço. A quantidade
 * de cada tamanho continua sendo digitada por quem conferiu a mercadoria.
 */
// Sem import de outros arquivos: o tsc do app não aceita ".ts" no caminho e o teste em node exige. A paleta chega por parâmetro.
const norm = (s: string | null | undefined): string =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export interface ScanLike {
  name?: string | null;
  color?: string | null;
  size?: string | null;
  brand?: string | null;
  suggested_category_id?: number | null;
  suggested_cost_price?: number | null;
  suggested_sale_price?: number | null;
  possible_duplicates?: { product_id: number; product_name: string; similarity_score: number }[] | null;
}

export interface ScanPreset {
  name: string;
  categoryId?: number;
  /** cor da paleta do app (nome exato), ou nada se a IA falou uma cor que não está na paleta */
  color?: string;
  cost?: number;
  price?: number;
  /** volume lido na embalagem (perfume): "300ml" vira "300 ML"; tamanho de roupa a IA erra muito, então só volume entra */
  size?: string;
  /** a foto que a pessoa tirou: vira a foto do produto depois de lançar */
  photoUri?: string;
}

/** Acha a cor da paleta: nome igual (sem acento nem caixa), ou a palavra inteira dentro do texto da IA ("azul marinho escuro"). */
export function matchColor(text: string | null | undefined, palette: string[]): string | undefined {
  const t = norm(text);
  if (!t) return undefined;
  const exact = palette.find((c) => norm(c) === t);
  if (exact) return exact;
  // do nome mais comprido para o mais curto: "Azul Marinho" ganha de "Azul"
  const byLen = [...palette].sort((a, b) => b.length - a.length);
  return byLen.find((c) => new RegExp(`(^| )${norm(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(t));
}

const money = (n: unknown): number | undefined => {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined;
};

/** "300ml", "50 ML", "1,5 l" -> "300 ML" / "50 ML" / "1,5 L"; qualquer outra coisa (P, M, 38) não é volume. */
export function volumeOf(text: string | null | undefined): string | undefined {
  const m = /^(\d+(?:[.,]\d+)?)\s*(ml|l)$/i.exec(String(text ?? '').trim());
  return m ? `${m[1]} ${m[2].toUpperCase()}` : undefined;
}

export function presetFromScan(r: ScanLike, palette: string[], photoUri?: string): ScanPreset {
  return {
    name: String(r.name ?? '').replace(/\s+/g, ' ').trim(),
    categoryId: r.suggested_category_id ? Number(r.suggested_category_id) : undefined,
    color: matchColor(r.color, palette),
    cost: money(r.suggested_cost_price),
    price: money(r.suggested_sale_price),
    size: volumeOf(r.size),
    photoUri,
  };
}

/** Peça parecida já cadastrada que a IA apontou com confiança (mesmo limite do assistente antigo: 0,65). */
export function confidentDuplicate(r: ScanLike): { product_id: number; product_name: string; similarity_score: number } | null {
  const best = [...(r.possible_duplicates ?? [])].sort((a, b) => b.similarity_score - a.similarity_score)[0];
  return best && best.similarity_score >= 0.65 ? best : null;
}
