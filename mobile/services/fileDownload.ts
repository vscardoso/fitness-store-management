/**
 * Baixa um arquivo do servidor que não é PDF (planilha). PDF tem o caminho dele em services/pdfDelivery.ts.
 *  - Celular no navegador: abre a folha de compartilhar com o arquivo (dali vai para Arquivos, WhatsApp ou e-mail).
 *  - Computador, ou se o celular não deixar compartilhar: baixa o arquivo.
 *  - App instalado pela loja: salva e abre o compartilhar do aparelho.
 */
import { Platform } from 'react-native';
import * as Sharing from 'expo-sharing';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import api from './api';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface ServerFileOptions {
  filename: string;
  mime?: string;
  params?: Record<string, string | number | undefined>;
  /** Texto do carregamento enquanto o servidor monta o arquivo. */
  message?: string;
  /** Nome na folha de compartilhar do aparelho. */
  title?: string;
}

/** O que aconteceu: entregue, ou a pessoa fechou a folha de compartilhar. */
export type FileDelivery = 'done' | 'cancelled';

export async function downloadServerFile(path: string, options: ServerFileOptions): Promise<FileDelivery> {
  const { filename, mime = XLSX_MIME, params, message, title } = options;
  const headers = message ? { 'X-Loading-Message': message } : undefined;

  if (Platform.OS === 'web') {
    const { data } = await api.get(path, { params, headers, responseType: 'blob' });
    const blob = new Blob([data], { type: mime });
    const nav: any = navigator;
    if (typeof nav.canShare === 'function' && /iPhone|iPad|Android/i.test(nav.userAgent || '')) {
      try {
        const file = new File([blob], filename, { type: mime });
        if (nav.canShare({ files: [file] })) {
          await nav.share({ files: [file] });
          return 'done';
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') return 'cancelled';
        // passou o tempo do toque ou o aparelho recusou: baixa o arquivo, abaixo
      }
    }
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
    return 'done';
  }

  const { data } = await api.get<ArrayBuffer>(path, { params, headers, responseType: 'arraybuffer' });
  const bytes = new Uint8Array(data);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const file = `${LegacyFileSystem.cacheDirectory}${filename}`;
  await LegacyFileSystem.writeAsStringAsync(file, btoa(bin), { encoding: 'base64' as any });
  if (!(await Sharing.isAvailableAsync())) throw new Error('Compartilhamento não disponível neste aparelho.');
  await Sharing.shareAsync(file, { mimeType: mime, dialogTitle: title ?? filename });
  return 'done';
}
