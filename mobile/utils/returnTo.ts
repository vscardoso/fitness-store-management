/**
 * Voltar para a tela em que a pessoa estava depois de entrar de novo (puro, sem armazenamento: testado em scripts/test-return-to.mts).
 *
 * Contexto (10/12/2026): tocar num aviso com a sessão vencida levava ao login e, depois de entrar, à tela inicial; o caminho do
 * aviso (ex.: /conditional/12) se perdia. Agora quem derruba a sessão guarda a tela de destino, e o login volta para ela.
 */

/** Passou disto, o destino guardado vale menos que começar do início (a pessoa foi tomar um café e entrou depois). */
export const RETURN_TTL_MS = 15 * 60 * 1000;

/** Telas de entrada: usePathname não mostra o grupo (auth), então aparecem como /login, /signup... */
const AUTH_PATHS = ['/login', '/signup', '/onboarding', '/create-store', '/forgot-password'];

/** Só endereço interno do app, nunca outra origem, e nunca as telas de entrada nem o início (que já é o padrão). */
export const isReturnable = (path: unknown): path is string => {
  if (typeof path !== 'string' || path.length === 0 || path.length > 400) return false;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || /[\x00-\x1f]/.test(path)) return false;
  const only = (path.split('?')[0].split('#')[0].replace(/\/+$/, '') || '/').toLowerCase();
  if (only === '/' || only === '/index' || only.includes('(auth)')) return false;
  return !AUTH_PATHS.some((p) => only === p || only.startsWith(`${p}/`));
};

type Params = Record<string, string | string[] | undefined | null>;

/**
 * Caminho + filtros da tela (ex.: /conditional?filter=overdue). Parâmetro que já é parte do caminho (id de rota dinâmica:
 * /conditional/12 traz id=12) não vai de novo na pergunta.
 */
export const routeWithParams = (pathname: string, params?: Params): string => {
  const segments = pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return s; }
  });
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params ?? {})) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one === undefined || one === null || one === '') continue;
      if (segments.includes(String(one))) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(one))}`);
    }
  }
  return parts.length ? `${pathname}?${parts.join('&')}` : pathname;
};

export type ReturnEntry = { path: string; userId: string | null; savedAt: number };

/** O registro guardado, se ainda for válido (formato certo, endereço permitido, dentro do prazo). */
export const freshEntry = (raw: unknown, now: number, ttlMs: number = RETURN_TTL_MS): ReturnEntry | null => {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Partial<ReturnEntry>;
  if (!isReturnable(e.path)) return null;
  if (typeof e.savedAt !== 'number' || !Number.isFinite(e.savedAt)) return null;
  if (now - e.savedAt > ttlMs || e.savedAt > now + 60_000) return null;
  return { path: e.path, userId: e.userId == null ? null : String(e.userId), savedAt: e.savedAt };
};

/**
 * O que gravar. Sem usuário conhecido (a sessão já tinha caído), mantém o usuário do registro anterior para o mesmo caminho:
 * o primeiro aviso de sessão caída sabe quem era, o segundo (que só confirma o login) não.
 */
export const makeReturnEntry = (
  path: unknown,
  userId: string | number | null | undefined,
  now: number,
  previousRaw?: unknown,
): ReturnEntry | null => {
  if (!isReturnable(path)) return null;
  const prev = freshEntry(previousRaw, now);
  const uid = userId == null ? (prev && prev.path === path ? prev.userId : null) : String(userId);
  return { path, userId: uid, savedAt: now };
};

/**
 * Para onde ir depois do login, ou null (vai para o início). Se o registro é de outra pessoa (outro usuário entrou), descarta:
 * a tela dela pode nem existir na loja de quem entrou.
 */
export const pickReturnPath = (raw: unknown, userId: string | number | null | undefined, now: number): string | null => {
  const e = freshEntry(raw, now);
  if (!e) return null;
  if (e.userId !== null && e.userId !== String(userId)) return null;
  return e.path;
};
