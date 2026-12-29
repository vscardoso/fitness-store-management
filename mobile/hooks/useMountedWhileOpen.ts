/**
 * Janela aberta por último fica por cima. No navegador, cada `Modal` do React Native ganha o seu lugar na página quando é MONTADO,
 * não quando abre: uma janela montada na raiz do app (motivo da aprovação, avisos) abria escondida atrás de qualquer folha, e o
 * botão da folha ficava em "Processando" para sempre. Montando só enquanto está aberta, ela nasce por último, em cima das outras.
 */
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

/** Tempo da animação de fechar: a janela só sai da página depois dela. */
const CLOSE_MS = 350;

export function useMountedWhileOpen(visible: boolean): boolean {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  useEffect(() => {
    if (visible || !mounted) return;
    const t = setTimeout(() => setMounted(false), CLOSE_MS);
    return () => clearTimeout(t);
  }, [visible, mounted]);
  return Platform.OS !== 'web' || visible || mounted;
}
