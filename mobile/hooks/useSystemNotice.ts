/**
 * Aviso de manutenção vigente + relógio para a faixa se atualizar sozinha.
 * Confere o servidor ao abrir, a cada minuto e ao voltar para o app. O relógio (15 s) só roda enquanto há aviso.
 * Depois que o sistema caiu e voltou da hora marcada em diante, o aviso para de aparecer: a manutenção já aconteceu.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { fetchSystemNotice } from '@/services/systemNotice';
import { onSystemRecovered } from '@/services/systemStatus';
import type { MaintenanceNotice } from '@/utils/maintenanceNotice';

const POLL_MS = 60_000;
const CLOCK_MS = 15_000;

export function useSystemNotice() {
  const [notice, setNotice] = useState<MaintenanceNotice | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [recoveredAt, setRecoveredAt] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const next = await fetchSystemNotice();
      if (!alive || next === undefined) return;
      // mesmo aviso: não troca o objeto (evita refazer a tela e reiniciar o relógio à toa)
      setNotice((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    load();
    const poll = setInterval(load, POLL_MS);
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') load();
    });
    const onVisible = () => {
      if (typeof document !== 'undefined' && !document.hidden) load();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    const offRecovered = onSystemRecovered(() => {
      setRecoveredAt(Date.now());
      load();
    });
    return () => {
      alive = false;
      clearInterval(poll);
      app.remove();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      offRecovered();
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    setNow(new Date());
    const clock = setInterval(() => setNow(new Date()), CLOCK_MS);
    return () => clearInterval(clock);
  }, [notice]);

  const finished = !!notice && recoveredAt !== null && recoveredAt >= new Date(notice.scheduled_at).getTime();
  return { notice, now, finished };
}
