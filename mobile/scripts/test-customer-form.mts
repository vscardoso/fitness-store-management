// Ficha da cliente: só vai o que mudou e campo apagado vai como null. Rodar: node scripts/test-customer-form.mts
// Caso real (24/12/2026): apagar o e-mail, o CPF ou o endereço dizia "salvo" e o dado continuava no cadastro.
import assert from 'node:assert/strict';
import { customerChanges } from '../utils/customerForm.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };

const old = {
  fullName: 'Cliente Teste', phone: '(34) 99999-0001', email: 'teste@exemplo.com', cpf: '529.982.247-25', birthDate: '07/03/1990',
  address: 'Rua A', addressNumber: '10', neighborhood: 'Centro', city: 'Uberlândia', state: 'MG', zipCode: '38400-000',
};

t('nada mudou: não manda nada', () => {
  assert.deepEqual(customerChanges(old, { ...old }), {});
  assert.deepEqual(customerChanges(old, { ...old, city: 'Uberlândia ' }), {}, 'espaço no fim não é mudança');
});

t('campo apagado vai como null, e só ele', () => {
  assert.deepEqual(customerChanges(old, { ...old, email: '' }), { email: null });
  assert.deepEqual(customerChanges(old, { ...old, cpf: '', birthDate: '' }), { document_number: null, birth_date: null });
  assert.deepEqual(
    customerChanges(old, { ...old, address: ' ', addressNumber: '', neighborhood: '', city: '', state: '', zipCode: '' }),
    { address: null, address_number: null, neighborhood: null, city: null, state: null, zip_code: null });
});

t('campo mudado vai no formato do servidor', () => {
  assert.deepEqual(
    customerChanges(old, { ...old, phone: '(34) 98888-7777', cpf: '111.444.777-35', birthDate: '25/12/1991', zipCode: '38400-123', fullName: ' Nova ' }),
    { full_name: 'Nova', phone: '34988887777', document_number: '11144477735', birth_date: '1991-12-25', zip_code: '38400123' });
});

t('campo que já era vazio continua fora; preenchido agora, vai', () => {
  const vazio = { ...old, email: '', cpf: '' };
  assert.deepEqual(customerChanges(vazio, { ...vazio }), {});
  assert.deepEqual(customerChanges(vazio, { ...vazio, email: 'a@b.com' }), { email: 'a@b.com' });
});

console.log(`${n} testes ok`);
