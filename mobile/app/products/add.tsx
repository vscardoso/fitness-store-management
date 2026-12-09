/**
 * Redirecionamento de compatibilidade → Wizard unificado de produtos.
 *
 * Esta rota foi consolidada em /products/wizard.
 * Mantida aqui apenas para evitar erros em links antigos ou deep links externos.
 * Redirect declarativo: com router.replace dentro de useEffect, abrir o link direto (aba nova) dava "Ops! Algo deu errado"
 * porque o redirecionamento rodava antes do layout raiz montar. A rota do assistente decide se segue nele ou na Receber compra.
 */
import { Redirect, useLocalSearchParams } from 'expo-router';

export default function AddProductRedirect() {
  const { prefillData } = useLocalSearchParams<{ prefillData?: string }>();
  return <Redirect href={{ pathname: '/products/wizard', params: prefillData ? { prefillData } : {} }} />;
}
