/**
 * Rota mantida por compatibilidade — redireciona para a lista de produtos.
 * O conceito de "produtos incompletos" foi removido: produtos sem estoque
 * agora aparecem normalmente na lista com is_catalog=true (sem estoque).
 *
 * <Redirect> em vez de router.replace no useEffect: aberta direto pelo endereço, a tela
 * navegava antes de o layout montar e quebrava ("Attempted to navigate before mounting").
 */
import { Redirect } from 'expo-router';

export default function IncompleteProductsRedirect() {
  return <Redirect href="/(tabs)/products" />;
}
