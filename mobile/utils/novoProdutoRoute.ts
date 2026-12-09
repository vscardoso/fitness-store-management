/**
 * Para onde vai quem pede o assistente antigo de "Novo produto" (/products/wizard).
 * Com a chave `receberCompra` ligada, tudo vai para a tela Receber compra. Só segue no assistente quem CONTINUA um cadastro
 * que já começou nele: volta de uma entrada criada pelo assistente, restauração de passo e dados pré-preenchidos.
 * Trava: scripts/test-novo-produto-so-na-receber.mts.
 */
export const CONTINUA_NO_ASSISTENTE = ['returnFromEntry', 'createdEntryId', 'restoreStep', 'restoreProductData', 'prefillData'];

/** Rota da Receber compra, ou null quando o assistente antigo deve abrir. */
export function destinoDoNovoProduto(params: Record<string, unknown>, receberCompra: boolean): string | null {
  if (!receberCompra) return null;
  if (Object.keys(params).some((k) => CONTINUA_NO_ASSISTENTE.includes(k))) return null;
  return params.method === 'scanner' ? '/receber?scan=1' : '/receber';
}
