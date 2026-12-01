/**
 * Foto menor antes de mandar para a IA (só no app web/iPhone instalado): a câmera entrega 3 a 6 MB e, em 4G, só o envio levava
 * vários segundos. 1280 px no lado maior bastam para a IA ler a peça, e o arquivo cai para algo como 150 a 300 KB.
 * Qualquer falha devolve a foto original (a IA continua funcionando, só mais devagar). No celular nativo o ImagePicker já
 * comprime pela opção `quality`.
 */
import { Platform } from 'react-native';

import { SCAN_MAX_SIDE, fitSize } from './imageFit';

export async function shrinkImageForScan(uri: string, maxSide: number = SCAN_MAX_SIDE, quality = 0.8): Promise<string> {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return uri;
  try {
    const blob = await (await fetch(uri)).blob();
    const bmp = await createImageBitmap(blob);
    const size = fitSize(bmp.width, bmp.height, maxSide);
    if (!size.scaled && blob.size < 600_000) return uri;
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return uri;
    ctx.drawImage(bmp, 0, 0, size.width, size.height);
    const out: Blob | null = await new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
    if (!out || out.size >= blob.size) return uri;
    return URL.createObjectURL(out);
  } catch {
    return uri;
  }
}
