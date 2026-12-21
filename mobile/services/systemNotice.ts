/**
 * Lê o aviso de manutenção do servidor (`GET /system/notice`, rota pública: vale antes e depois do login, para qualquer papel).
 *
 * Usa `fetch` direto, como a sonda do /health (systemStatus.ts), e não o axios do app: sem token, sem tela de carregando,
 * sem aviso de erro e sem tentar renovar sessão. Falha de rede nunca aparece para ninguém.
 */
import { API_CONFIG } from '@/constants/Config';
import { parseNotice, type MaintenanceNotice } from '@/utils/maintenanceNotice';

const TIMEOUT_MS = 5000;

const noticeUrl = () => API_CONFIG.BASE_URL.replace(/\/+$/, '') + '/system/notice';

/** `null` = sem aviso; `undefined` = não deu para consultar agora (quem chama mantém o que já mostra). */
export async function fetchSystemNotice(): Promise<MaintenanceNotice | null | undefined> {
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), TIMEOUT_MS);
    const res = await fetch(`${noticeUrl()}?t=${Date.now()}`, { cache: 'no-store', signal: ctrl?.signal });
    clearTimeout(timer);
    if (!res.ok) return undefined;
    return parseNotice(await res.json());
  } catch {
    return undefined;
  }
}
