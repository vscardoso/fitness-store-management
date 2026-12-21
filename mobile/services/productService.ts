/**
 * Serviço de produtos
 * CRUD completo + busca por SKU/barcode + estoque baixo
 */

import api from './api';
import type {
  Product,
  ProductGrouped,
  ProductCreate,
  ProductUpdate,
  PaginationParams,
  ProductQuantityAdjustRequest,
  ProductQuantityAdjustResponse,
  FIFOCostInfo,
} from '@/types';

/**
 * Listar produtos ATIVOS da loja (não inclui catálogo)
 * Produtos que o lojista já ativou ou criou manualmente
 */
export const getActiveProducts = async (params?: PaginationParams): Promise<Product[]> => {
  try {
    const { data } = await api.get<any>('/products/active', { params });
    // Normaliza: API pode retornar array direto ou objeto paginado { items: [...] }
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.items)) return data.items;
    return [];
  } catch (error) {
    throw error;
  }
};

/**
 * Listar produtos agrupados por variantes (NOVO)
 * Agrupa produtos com mesmo nome, retornando array de variantes
 */
export const getGroupedProducts = async (params?: PaginationParams & {
  category_id?: number;
  search?: string;
  has_stock?: boolean;
  /** 'stock' = com estoque primeiro, depois esgotados, depois só catálogo (cada grupo de A a Z); padrão A a Z */
  sort?: 'recent' | 'name' | 'stock';
}, config?: { headers?: Record<string, string> }): Promise<ProductGrouped[]> => {
  try {
    const { data } = await api.get<ProductGrouped[]>('/products/grouped', { params, ...(config ?? {}) });
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * TODOS os produtos agrupados da loja (o servidor entrega até 500 por vez). Fonte única dos totais de produto e de
 * estoque nas telas Produtos (notebook) e Inventário: contar só a primeira página dava números diferentes em loja grande.
 */
export const getAllGroupedProducts = async (): Promise<ProductGrouped[]> => {
  const batch = 500;
  const all: ProductGrouped[] = [];
  for (let skip = 0; skip < 20000; skip += batch) {
    const page = await getGroupedProducts({ limit: batch, skip });
    all.push(...page);
    if (page.length < batch) break;
  }
  return all;
};

/**
 * Listar produtos (endpoint antigo - use getActiveProducts)
 * @deprecated Use getActiveProducts para listar apenas produtos da loja
 */
export const getProducts = async (params?: PaginationParams & {
  category_id?: number;
  search?: string;
  has_stock?: boolean;
}): Promise<Product[]> => {
  try {
    const { data } = await api.get<Product[]>('/products/', { params });
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Obter produto por ID
 */
export const getProductById = async (id: number, config?: object): Promise<Product> => {
  try {
    const { data } = await api.get<Product>(`/products/${id}`, config);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Buscar produtos
 */
export const searchProducts = async (query: string): Promise<Product[]> => {
  try {
    const { data } = await api.get<Product[]>('/products/', {
      params: { search: query },
    });
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Obter produto por SKU
 */
export const getProductBySku = async (sku: string): Promise<Product> => {
  try {
    const { data } = await api.get<Product>(`/products/sku/${sku}`);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Obter produto por código de barras
 */
export const getProductByBarcode = async (barcode: string): Promise<Product> => {
  try {
    const { data } = await api.get<Product>(`/products/barcode/${barcode}`);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Criar produto
 */
export const createProduct = async (productData: ProductCreate): Promise<Product> => {
  try {
    const { data } = await api.post<Product>('/products/', productData);
    return data;
  } catch (error) {
    throw error;
  }
};

/** Produto ativo da loja com o mesmo nome: o cadastro pergunta se quer usar o que já existe. */
export const checkProductName = async (
  name: string,
): Promise<{ exists: boolean; product?: { id: number; name: string; code: string | null } }> => {
  const { data } = await api.get('/products/name-check', { params: { name } });
  return data;
};

/**
 * Atualizar produto
 */
export const updateProduct = async (id: number, productData: ProductUpdate, config?: import('axios').AxiosRequestConfig): Promise<Product> => {
  try {
    const { data } = await api.put<Product>(`/products/${id}`, productData, config);
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Deletar produto
 */
export const deleteProduct = async (id: number): Promise<void> => {
  try {
    await api.delete(`/products/${id}`);
  } catch (error) {
    throw error;
  }
};

/**
 * Obter produtos com estoque baixo
 */
export const getLowStockProducts = async (): Promise<any[]> => {
  try {
    const { data } = await api.get('/products/low-stock');
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Ajustar quantidade do produto (FIFO)
 */
export const adjustProductQuantity = async (
  productId: number,
  payload: ProductQuantityAdjustRequest,
): Promise<ProductQuantityAdjustResponse> => {
  try {
    const { data } = await api.post<ProductQuantityAdjustResponse>(
      `/products/${productId}/adjust-quantity`,
      payload,
    );
    return data;
  } catch (error) {
    throw error;
  }
};

/**
 * Buscar custos FIFO para lista de produtos (usado pelo carrinho)
 */
export const getFIFOCosts = async (
  productIds: number[],
): Promise<Record<string, FIFOCostInfo>> => {
  const { data } = await api.post<Record<string, FIFOCostInfo>>(
    '/products/fifo-costs',
    productIds,
  );
  return data;
};

// ============================================
// CÓDIGO DE BARRAS
// ============================================

export interface GenerateBarcodeResponse {
  barcode: string;
  product_id?: number;
  valid?: boolean;
  format?: string;
  message: string;
}

/**
 * Gerar código de barras para um produto existente
 */
export const generateProductBarcode = async (
  productId: number,
): Promise<GenerateBarcodeResponse> => {
  const { data } = await api.post<GenerateBarcodeResponse>(
    `/products/${productId}/generate-barcode`,
  );
  return data;
};

/**
 * Gerar código de barras standalone (sem associar a produto)
 * Útil para pré-gerar durante criação de produto
 */
export const generateStandaloneBarcode = async (): Promise<GenerateBarcodeResponse> => {
  const { data } = await api.post<GenerateBarcodeResponse>(
    '/products/generate-barcode',
  );
  return data;
};
