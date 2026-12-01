/**
 * Ações do botão + da tela Início. Puro (testado em scripts/test-quick-actions.mts).
 *
 * Regra: só o que a loja usa hoje, apontando para os serviços novos.
 *  - "Novo produto" e "Nova entrada" viraram UMA tela, a Receber compra (produto novo, produto já cadastrado, fornecedores,
 *    frete, foto, categoria nova e Scanner IA), então aparecem juntos como "Receber compra";
 *  - o Scanner IA abre a Receber compra já na leitura da foto;
 *  - etiquetas das compras ficam na fila de impressão;
 *  - "Consultar peça" (bipar a etiqueta) está aberto a todos.
 * Quem não é gerente (vendedora, caixa) não tem permissão para cadastrar nem dar entrada: vê só o que pode usar.
 */
export type QuickTone = 'success' | 'brand' | 'info' | 'warning';

export interface QuickActionDef {
  id: string;
  title: string;
  subtitle: string;
  /** nome do ícone Ionicons */
  icon: string;
  route: string;
  tone: QuickTone;
}

const SELL: QuickActionDef = { id: 'new-sale', title: 'Nova venda', subtitle: 'Registrar no PDV', icon: 'cart', route: '/(tabs)/sale', tone: 'success' };
const CONSULT: QuickActionDef = { id: 'consult', title: 'Consultar peça', subtitle: 'Preço e estoque', icon: 'qr-code', route: '/products/consult', tone: 'info' };
const CUSTOMER: QuickActionDef = { id: 'new-customer', title: 'Novo cliente', subtitle: 'Cadastrar cliente', icon: 'person-add', route: '/customers/add', tone: 'warning' };

export function quickActionsFor(opts: { manager: boolean; receberCompra: boolean }): QuickActionDef[] {
  if (!opts.manager) return [SELL, CONSULT];
  if (!opts.receberCompra) {
    // sem a tela nova (chave desligada): os caminhos antigos
    return [
      SELL,
      { id: 'ai-scanner', title: 'Scanner IA', subtitle: 'Escanear produto com IA', icon: 'scan', route: '/products/wizard?method=scanner', tone: 'brand' },
      { id: 'new-product', title: 'Novo produto', subtitle: 'Cadastrar com assistente', icon: 'cube', route: '/products/wizard', tone: 'brand' },
      { id: 'new-entry', title: 'Nova entrada', subtitle: 'Registrar compra', icon: 'layers', route: '/entries/add', tone: 'info' },
      CUSTOMER,
      CONSULT,
    ];
  }
  return [
    SELL,
    { id: 'receive', title: 'Receber compra', subtitle: 'Produto e entrada', icon: 'download', route: '/receber', tone: 'brand' },
    { id: 'scan-piece', title: 'Escanear peça', subtitle: 'A IA lê a foto', icon: 'scan', route: '/receber?scan=1', tone: 'brand' },
    { id: 'labels', title: 'Imprimir etiquetas', subtitle: 'Fila de impressão', icon: 'print', route: '/etiquetas/fila', tone: 'info' },
    CONSULT,
    CUSTOMER,
  ];
}
