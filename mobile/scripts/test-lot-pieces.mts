import assert from 'node:assert/strict';
import { lotOtherPiecesText as t } from '../utils/lotPieces.ts';

assert.equal(t(0, 0, 0), null);
assert.equal(t(), null);
assert.equal(t(1, 0, 0), 'As outras peças: 1 com a cliente.');
assert.equal(t(0, 2, 0), 'As outras peças: 2 de brinde.');
assert.equal(t(0, 0, 1), 'As outras peças: 1 saiu sem venda.');
assert.equal(t(0, 0, 3), 'As outras peças: 3 saíram sem venda.');
assert.equal(t(1, 1, 0), 'As outras peças: 1 com a cliente e 1 de brinde.');
assert.equal(t(2, 1, 3), 'As outras peças: 2 com a cliente, 1 de brinde e 3 saíram sem venda.');
console.log('test-lot-pieces: OK');
