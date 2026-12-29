/**
 * Quem pode abrir cada tela: um mapa só, usado pela própria tela (`RoleGate`), pelo menu e pela barra lateral.
 * Acompanha a matriz do servidor (`backend/app/core/permissions.py`): sem isto o menu oferecia telas que só respondiam
 * "Permissão negada", ou pior, mostravam "nenhuma entrada", "R$ 0,00" e "carregando" para quem só não tinha acesso.
 * Sem imports: testado em scripts/test-route-access.mts. A primeira regra que casa vale (as específicas vêm antes).
 */
export type Role = 'cashier' | 'seller' | 'manager' | 'admin';

const RANK: Record<Role, number> = { cashier: 1, seller: 2, manager: 3, admin: 4 };

const RULES: [RegExp, Role][] = [
  // dinheiro
  [/^\/finance\/receivables(\/|$)/, 'cashier'],
  [/^\/finance(\/|$)/, 'admin'],
  [/^\/cash\/history$/, 'manager'],
  [/^\/gifts(\/|$)/, 'admin'],
  [/^\/expenses(\/|$)/, 'manager'],
  [/^\/stock-losses(\/|$)/, 'manager'],
  [/^\/reports(\/|$)/, 'manager'],
  // compras e estoque
  [/^\/entries\/check\//, 'seller'],   // a equipe confere junto o que chegou; as etiquetas da entrada leem o custo (gerente), o vendedor imprime pela fila
  [/^\/(entries|receber|suppliers|stock)(\/|$)/, 'manager'],
  [/^\/inventory$/, 'manager'],
  [/^\/products\/(label|qrcode)(\/|$)/, 'seller'],   // o endereço antigo do QR leva para a etiqueta
  [/^\/(etiquetas|labels)(\/|$)/, 'seller'],
  [/^\/products\/(add|wizard|incomplete|scan)$/, 'manager'],
  [/^\/products\/(edit|photos)\//, 'manager'],
  [/^\/categories\/(add$|edit\/)/, 'manager'],
  [/^\/looks\/builder$/, 'manager'],
  [/^\/demand$/, 'manager'],
  // clientes e conversas
  [/^\/customers\/edit\//, 'seller'],
  [/^\/(conditional|whatsapp|wishlist)(\/|$)/, 'seller'],
  // loja
  [/^\/team\/(add$|\[id\]|\d+)/, 'admin'],
  [/^\/team$/, 'manager'],
  [/^\/settings\/(branding|payment-discounts|pix-key|returns|loyalty|audit)$/, 'admin'],
  [/^\/settings\/whatsapp-(connect|profile|hours|greeting|catalog)$/, 'admin'],
  [/^\/test-notification$/, 'admin'],   // tela de desenvolvimento: ninguém da loja precisa dela
  [/^\/settings\/printers\/new$/, 'manager'],   // vendedor imprime; cadastrar impressora é do gerente
  [/^\/settings\/(printers|whatsapp-quick-replies|whatsapp-labels)(\/|$)/, 'seller'],
];

/** "/(tabs)/inventory", "inventory", "reports/stock-counts/index", "/reports/lots?x=1" viram o mesmo caminho da barra de endereço. */
export function cleanRoute(route: string): string {
  const path = String(route ?? '').split(/[?#]/)[0].split('/').filter((p) => p && !/^\(.*\)$/.test(p));
  if (path[path.length - 1] === 'index') path.pop();
  return `/${path.join('/')}`;
}

/** Papel mínimo da tela; nulo = qualquer pessoa da loja. */
export function minRoleFor(route: string): Role | null {
  const path = cleanRoute(route);
  return RULES.find(([re]) => re.test(path))?.[1] ?? null;
}

export function canOpen(role: unknown, route: string): boolean {
  const need = minRoleFor(route);
  if (!need) return true;
  const rank = RANK[String(role ?? '').trim().toLowerCase() as Role];
  return rank !== undefined && rank >= RANK[need];
}

/** "vendedor, gerente ou administrador": quem abre a tela. */
export function whoCanOpen(need: Role): string {
  if (need === 'admin') return 'o administrador da loja';
  if (need === 'manager') return 'gerente e administrador';
  return 'vendedor, gerente e administrador';
}

export const ROLE_NAME: Record<Role, string> = { cashier: 'Caixa', seller: 'Vendedor', manager: 'Gerente', admin: 'Administrador' };
