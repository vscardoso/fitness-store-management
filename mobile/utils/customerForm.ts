/**
 * Ficha da cliente: o que a tela mostra e o que vai para o servidor ao salvar.
 * Só vai o campo que a pessoa mudou. Campo apagado vai como `null`: o servidor ignora campo ausente, por isso apagar o e-mail,
 * o CPF ou o endereço dizia "salvo" e o dado antigo continuava lá.
 */
import type { CustomerUpdate } from '@/types';

export interface CustomerForm {
  fullName: string;
  phone: string;
  email: string;
  cpf: string;
  birthDate: string;      // DD/MM/AAAA
  address: string;
  addressNumber: string;
  neighborhood: string;
  city: string;
  state: string;
  zipCode: string;
}

const digits = (v: string) => v.replace(/\D/g, '');
const dayToIso = (v: string) => v.split('/').reverse().join('-');

const FIELDS: { key: keyof CustomerForm; field: keyof CustomerUpdate; toServer?: (v: string) => string }[] = [
  { key: 'fullName', field: 'full_name' },
  { key: 'phone', field: 'phone', toServer: digits },
  { key: 'email', field: 'email' },
  { key: 'cpf', field: 'document_number', toServer: digits },
  { key: 'birthDate', field: 'birth_date', toServer: dayToIso },
  { key: 'address', field: 'address' },
  { key: 'addressNumber', field: 'address_number' },
  { key: 'neighborhood', field: 'neighborhood' },
  { key: 'city', field: 'city' },
  { key: 'state', field: 'state' },
  { key: 'zipCode', field: 'zip_code', toServer: digits },
];

/** Só o que mudou entre o cadastro carregado e a tela. Compara o texto da tela: dado antigo fora do padrão não é regravado sozinho. */
export function customerChanges(old: CustomerForm, now: CustomerForm): CustomerUpdate {
  const out: Record<string, string | null> = {};
  for (const { key, field, toServer } of FIELDS) {
    const value = now[key].trim();
    if (value === old[key].trim()) continue;
    out[field] = value ? (toServer ? toServer(value) : value) : null;
  }
  return out as CustomerUpdate;
}
