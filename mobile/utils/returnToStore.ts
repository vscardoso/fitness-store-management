/**
 * Guarda no aparelho a tela em que a sessão caiu, para voltar a ela depois do login (regras em utils/returnTo.ts).
 * Nada vai ao servidor. Falha de armazenamento nunca atrapalha o login: só volta ao início, como antes.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { makeReturnEntry, pickReturnPath } from '@/utils/returnTo';

const KEY = '@provador:voltar-para';

export async function rememberReturnTo(path: string, userId?: string | number | null): Promise<void> {
  try {
    const previous = await AsyncStorage.getItem(KEY).then((r) => (r ? JSON.parse(r) : null)).catch(() => null);
    const entry = makeReturnEntry(path, userId, Date.now(), previous);
    if (entry) await AsyncStorage.setItem(KEY, JSON.stringify(entry));
  } catch {
    /* sem espaço ou bloqueado: depois do login a pessoa começa no início */
  }
}

/** Lê e apaga: o destino vale uma vez só. */
export async function takeReturnTo(userId?: string | number | null): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    await AsyncStorage.removeItem(KEY);
    return pickReturnPath(JSON.parse(raw), userId, Date.now());
  } catch {
    return null;
  }
}

/** Saída por vontade da pessoa (botão Sair) não guarda nem mantém destino. */
export async function clearReturnTo(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    /* ignora */
  }
}
