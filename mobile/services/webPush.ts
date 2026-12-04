/**
 * Notificações do app instalado (Web Push). No iPhone só existe com o app na tela de início (iOS 16.4+),
 * e a permissão só pode ser pedida a partir de um toque.
 */
import { Platform } from 'react-native';
import api from './api';

export type WebPushState = 'unsupported' | 'needs-install' | 'server-off' | 'denied' | 'off' | 'on';

const w = (): any => (Platform.OS === 'web' && typeof window !== 'undefined' ? window : null);

function isIos(): boolean {
  const n = w()?.navigator;
  return !!n && /iphone|ipad|ipod/i.test(n.userAgent || '');
}

function installed(): boolean {
  const win = w();
  return !!win && ((win.navigator as any).standalone === true || !!win.matchMedia?.('(display-mode: standalone)').matches);
}

function keyToBytes(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration(): Promise<any | null> {
  const sw = w()?.navigator?.serviceWorker;
  if (!sw) return null;
  return (await sw.getRegistration()) || (await sw.register('/sw.js'));
}

export async function getWebPushState(): Promise<WebPushState> {
  const win = w();
  if (!win) return 'unsupported';
  if (!('serviceWorker' in win.navigator) || !('PushManager' in win) || !('Notification' in win)) {
    return isIos() && !installed() ? 'needs-install' : 'unsupported';
  }
  const { data } = await api.get('/notifications/web-push/key', { headers: { 'X-Skip-Loading': 'true' } });
  if (!data?.enabled) return 'server-off';
  if (win.Notification.permission === 'denied') return 'denied';
  const reg = await registration();
  const sub = await reg?.pushManager?.getSubscription();
  return sub && win.Notification.permission === 'granted' ? 'on' : 'off';
}

/** Chamar a partir de um toque (exigência do iPhone). */
export async function enableWebPush(): Promise<WebPushState> {
  const win = w();
  if (!win) return 'unsupported';
  const { data } = await api.get('/notifications/web-push/key', { headers: { 'X-Skip-Loading': 'true' } });
  if (!data?.enabled || !data.public_key) return 'server-off';
  try { store()?.removeItem(OFF_KEY); } catch { /* ignore */ }
  const perm = await win.Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const reg = await registration();
  const sub = (await reg.pushManager.getSubscription())
    || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(data.public_key) }));
  const json = sub.toJSON();
  await api.post('/notifications/web-push/subscribe', { endpoint: json.endpoint, keys: json.keys });
  return 'on';
}

// Quem tocou em "desligar" não é religado sozinho na próxima abertura do app.
const OFF_KEY = '@provador:webpush_off';
const ASKED_KEY = '@provador:webpush_offer_dismissed_at';
function store(): Storage | null { try { return w()?.localStorage ?? null; } catch { return null; } }

function supported(): boolean {
  const win = w();
  return !!win && 'serviceWorker' in win.navigator && 'PushManager' in win && 'Notification' in win;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return true;                              // navegador que não informa a chave: mantém a inscrição
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/**
 * Ao abrir o app: com a permissão JÁ dada, garante que o servidor tem este aparelho (não precisa de toque).
 * Antes a tela dizia "Ligadas" só porque o celular tinha a inscrição, mesmo quando o servidor já tinha apagado o
 * aparelho (aviso recusado uma vez, app reinstalado): nenhum aviso chegava e nada indicava o problema.
 */
export async function syncWebPush(): Promise<WebPushState> {
  const win = w();
  if (!win || !supported()) return 'unsupported';
  if (win.Notification.permission !== 'granted') return win.Notification.permission === 'denied' ? 'denied' : 'off';
  if (store()?.getItem(OFF_KEY) === '1') return 'off';
  const { data } = await api.get('/notifications/web-push/key', { headers: { 'X-Skip-Loading': 'true' } });
  if (!data?.enabled || !data.public_key) return 'server-off';
  const reg = await registration();
  if (!reg?.pushManager) return 'unsupported';
  const key = keyToBytes(data.public_key);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }   // chave do servidor mudou
  sub = sub || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const json = sub.toJSON();
  await api.post('/notifications/web-push/subscribe', { endpoint: json.endpoint, keys: json.keys }, { headers: { 'X-Skip-Loading': 'true' } });
  return 'on';
}

/** Oferecer "Ligar avisos" ao abrir: só quando a permissão nunca foi pedida, o aparelho aceita e não recusou há pouco. */
export function shouldOfferWebPush(): boolean {
  const win = w();
  if (!win || !supported() || win.Notification.permission !== 'default') return false;
  if (isIos() && !installed()) return false;        // no iPhone só funciona com o app na tela de início
  if (store()?.getItem(OFF_KEY) === '1') return false;
  const at = Number(store()?.getItem(ASKED_KEY) || 0);
  return !at || Date.now() - at > 7 * 24 * 3600 * 1000;   // "Agora não" volta a perguntar depois de 7 dias
}

export function dismissWebPushOffer(): void {
  try { store()?.setItem(ASKED_KEY, String(Date.now())); } catch { /* sem armazenamento: pergunta de novo */ }
}

export async function disableWebPush(): Promise<WebPushState> {
  try { store()?.setItem(OFF_KEY, '1'); } catch { /* ignore */ }
  const reg = await registration();
  const sub = await reg?.pushManager?.getSubscription();
  if (sub) {
    await api.post('/notifications/web-push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe();
  }
  return 'off';
}
