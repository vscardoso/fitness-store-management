/**
 * Contas do Financeiro (gaveta, bancos, maquininha) para telas que gerente também usa, como Despesas e Receber compra.
 * O Financeiro é só do administrador: para os outros papéis nem pede (antes a tela mostrava "Permissão negada").
 */
import { useQuery } from '@tanstack/react-query';
import { getFinanceOverview } from '@/services/financeService';
import { useAuthStore } from '@/store/authStore';
import { isAdminRole } from '@/utils/roles';

export function useFinanceAccounts() {
  const role = useAuthStore((s) => s.user?.role);
  return useQuery({ queryKey: ['finance'], queryFn: getFinanceOverview, enabled: isAdminRole(role) });
}
