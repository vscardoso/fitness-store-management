import assert from 'node:assert/strict';
import { customerMatches as m, byCustomerNewest } from '../utils/customerMatch.ts';
const ana = { full_name: 'Ana Júlia Guarani', phone: '(34) 99876-5432', email: 'ana@exemplo.com', document_number: '123.456.789-00' };
assert.ok(m(ana, 'Ana julia guarani'));
assert.ok(m(ana, 'ana guarani'));
assert.ok(m(ana, 'JÚLIA'));
assert.ok(m(ana, '99876'));
assert.ok(m(ana, '34998765432'));
assert.ok(m(ana, '12345678900'));
assert.ok(m(ana, 'ana@exe'));
assert.ok(!m(ana, 'maria'));
assert.ok(m(ana, ''));
// do cadastro mais novo para o mais antigo (e não de A a Z); mesmo instante: id maior primeiro; sem data: pelo id
const l = [
  { id: 1, full_name: 'Ágata', created_at: '2026-11-01T10:00:00' },
  { id: 3, full_name: 'Zélia', created_at: '2026-12-01T10:00:00' },
  { id: 2, full_name: 'Bruna', created_at: '2026-11-15T10:00:00' },
  { id: 5, full_name: 'Carla', created_at: '2026-12-01T10:00:00' },
].sort(byCustomerNewest);
assert.deepEqual(l.map((x) => x.full_name), ['Carla', 'Zélia', 'Bruna', 'Ágata']);
assert.deepEqual([{ id: 1, full_name: 'A' }, { id: 9, full_name: 'B' }, { id: 4, full_name: 'C' }].sort(byCustomerNewest).map((x) => x.id), [9, 4, 1]);
console.log('test-customer-match: OK');
