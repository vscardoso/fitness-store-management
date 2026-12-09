/**
 * Gerar e já entregar, num toque só: depois que o servidor devolve o PDF, tenta abrir o compartilhar na hora.
 * Modo 'auto' do pdfDelivery: compartilha o arquivo onde o aparelho deixa; sem compartilhar (computador, navegador do app) abre o PDF, como o botão faria.
 * Onde o aparelho recusa (o iPhone só deixa dentro do toque e a geração demora), devolve 'blocked' ou null e a tela cai no botão
 * "Compartilhar o arquivo PDF", como era antes. Nunca lança: entregar é um bônus, o PDF já está gerado e salvo.
 */
import type { PdfDelivery } from '@/services/pdfDelivery';

export async function tryDeliverNow(pdf: { deliver: (mode?: 'auto') => Promise<PdfDelivery> }): Promise<PdfDelivery | null> {
  try {
    return await pdf.deliver('auto');   // compartilha onde dá; sem compartilhar, abre o PDF (menos no iPhone, onde aba sem toque vem preta)
  } catch {
    return null;
  }
}
