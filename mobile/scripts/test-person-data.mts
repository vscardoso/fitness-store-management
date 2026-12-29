/** Ficha da cliente: CPF com dígito certo e nascimento que existe e não é no futuro. */
import assert from 'node:assert/strict';

import { parseMoneyBr } from '../utils/cashMoney.ts';
import { isValidBirthDate, isValidCpf } from '../utils/personData.ts';

for (const bom of ['529.982.247-25', '52998224725', '111.444.777-35']) assert.equal(isValidCpf(bom), true, bom);
for (const ruim of ['111.111.111-11', '000.000.000-00', '529.982.247-24', '529.982.247', '', '123.456.789-00']) assert.equal(isValidCpf(ruim), false, ruim);

const hoje = new Date(2026, 11, 24, 15);
for (const bom of ['07/03/1990', '29/02/2024', '24/12/2026', '01/01/1900']) assert.equal(isValidBirthDate(bom, hoje), true, bom);
for (const ruim of ['25/12/2026', '01/01/2090', '31/02/1990', '29/02/2023', '1/1/1990', '07/13/1990', '']) assert.equal(isValidBirthDate(ruim, hoje), false, ruim);

// custo da perda: "1.234,56" virava "R$ NaN"
assert.equal(parseMoneyBr('1.234,56'), 1234.56);
assert.equal(parseMoneyBr('41,37'), 41.37);

console.log('test-person-data ok');
