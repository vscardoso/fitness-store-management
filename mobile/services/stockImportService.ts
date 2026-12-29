/**
 * Importação de estoque por planilha: modelo, conferência (sem gravar) e importação (tudo ou nada).
 * No navegador o arquivo (Excel ou CSV) vai como está; no celular o texto copiado da planilha vai colado.
 */
import api from './api';
import { downloadServerFile } from './fileDownload';

export type ImportRowStatus = 'novo_produto' | 'nova_variacao' | 'soma' | 'ignorada' | 'erro';

export interface ImportRow {
  line: number;
  product: string;
  category: string;
  color: string | null;
  size: string | null;
  quantity: number;
  cost: number | null;
  price: number | null;
  brand: string | null;
  status: ImportRowStatus;
  message: string;
}

export interface ImportSummary {
  lines: number;
  pieces: number;
  variants: number;
  products_new: number;
  products_existing: number;
  variants_added_to_existing: number;
  categories_new: string[];
  ignored: number;
  errors: number;
  total_cost: number;
  total_sale: number;
  digest: string;
}

export interface ImportPreview {
  can_import: boolean;
  /** Motivo que impede tudo (planilha vazia, sem coluna, já importada...). */
  fatal: string | null;
  summary: ImportSummary | null;
  rows: ImportRow[];
}

export interface ImportResult {
  entry_id: number;
  entry_code: string;
  pieces: number;
  products_created: number;
  variants_created: number;
  products_touched: number;
  total_cost: number;
  categories_created: string[];
}

/** O que a pessoa enviou: um arquivo (só no navegador) ou o texto colado. */
export interface ImportSource {
  file?: File | null;
  text?: string;
}

function body(source: ImportSource, extra?: Record<string, string>): FormData {
  const form = new FormData();
  if (source.file) form.append('file', source.file as any, source.file.name);
  else form.append('text', source.text ?? '');
  Object.entries(extra ?? {}).forEach(([k, v]) => form.append(k, v));
  return form;
}

const multipart = (message: string) => ({
  headers: { 'Content-Type': 'multipart/form-data', 'X-Loading-Message': message },
  timeout: 180_000, // planilha grande leva alguns segundos para gravar
});

export async function previewStockImport(source: ImportSource): Promise<ImportPreview> {
  const { data } = await api.post<ImportPreview>('/stock-import/preview', body(source), multipart('Conferindo a planilha...'));
  return data;
}

export async function commitStockImport(source: ImportSource, entryDate?: string): Promise<ImportResult> {
  const { data } = await api.post<ImportResult>(
    '/stock-import/commit',
    body(source, entryDate ? { entry_date: entryDate } : undefined),
    multipart('Importando o estoque...'),
  );
  return data;
}

/** Baixa o modelo em Excel. */
export async function downloadImportTemplate(): Promise<void> {
  await downloadServerFile('/stock-import/template', { filename: 'modelo-estoque-provador.xlsx', title: 'Modelo de estoque' });
}
