/** Tamanhos que a loja já usa (vêm das variações cadastradas): aparecem como opção no cadastro, em qualquer aparelho. */
import api from './api';

export const getStoreSizes = async (): Promise<string[]> =>
  (await api.get<string[]>('/product-variants/sizes', { headers: { 'X-Skip-Loading': 'true' } })).data;
