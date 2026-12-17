/**
 * O que um gasto de lote faz no custo das peças (servidor: GET /expenses/lot-effect). Espera a pessoa parar de digitar o valor
 * (350 ms) antes de perguntar ao servidor, para não fazer uma chamada por tecla.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getLotEffect } from '@/services/expenseService';

export function useLotEffect(entryId: number | null | undefined, amount: number, enabled = true) {
  const [settled, setSettled] = useState(amount);
  useEffect(() => {
    const t = setTimeout(() => setSettled(amount), 350);
    return () => clearTimeout(t);
  }, [amount]);
  const on = enabled && !!entryId && settled > 0;
  return useQuery({
    queryKey: ['lot-effect', entryId, settled],
    queryFn: () => getLotEffect(entryId as number, settled),
    enabled: on,
    staleTime: 0,
  });
}
