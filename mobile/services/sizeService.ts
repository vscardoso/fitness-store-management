/** Tamanhos que a loja já usa (vêm das variações cadastradas): aparecem como opção no cadastro, em qualquer aparelho. */
import api from './api';

/** Guarda o tamanho novo no banco AGORA (antes de lançar a compra). Devolve como ficou: "300ml" vira "300 ML". */
export const addStoreSize = async (name: string): Promise<string> =>
  (await api.post<string>('/product-variants/sizes', { name }, { headers: { 'X-Skip-Loading': 'true' } })).data;

export const getStoreSizes = async (): Promise<string[]> =>
  (await api.get<string[]>('/product-variants/sizes', { headers: { 'X-Skip-Loading': 'true' } })).data;
