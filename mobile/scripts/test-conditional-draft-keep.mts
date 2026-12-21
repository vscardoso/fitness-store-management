// Rascunho da devolução do condicional guardado no aparelho (node scripts/test-conditional-draft-keep.mts)
import assert from 'node:assert/strict';
import { DRAFT_TTL_MS, draftFitsShipment, markedPieces, pruneExpired, type DraftPiece } from '../utils/conditionalDraftKeep.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

const piece = (id: number, kept = 0, returned = 0, damaged = 0, lost = 0): DraftPiece => ({
  id, quantity_kept: kept, quantity_returned: returned, quantity_damaged: damaged, quantity_lost: lost, notes: '',
});
const agora = Date.UTC(2026, 11, 17, 18, 0, 0);
const hAtras = (h: number) => new Date(agora - h * 3600_000).toISOString();

t('rascunho de 3 horas atrás continua valendo (o celular apagou a tela e o app recarregou)', () => {
  const r = pruneExpired({ 16: { 94: piece(94, 1), 95: piece(95, 0, 1) } }, { 16: hAtras(3) }, agora);
  assert.deepEqual(Object.keys(r.drafts), ['16']);
  assert.equal(r.drafts[16][94].quantity_kept, 1);
  assert.equal(r.stamps[16], hAtras(3));
});

t('rascunho de mais de 24 horas é solto, junto com a data', () => {
  const r = pruneExpired({ 16: { 94: piece(94, 1) } }, { 16: hAtras(25) }, agora);
  assert.deepEqual(r, { drafts: {}, stamps: {} });
});

t('o prazo conta da última marcação: 23h59 vale, 24h01 não', () => {
  assert.ok(pruneExpired({ 1: { 1: piece(1) } }, { 1: new Date(agora - DRAFT_TTL_MS + 60_000).toISOString() }, agora).drafts[1]);
  assert.equal(pruneExpired({ 1: { 1: piece(1) } }, { 1: new Date(agora - DRAFT_TTL_MS - 60_000).toISOString() }, agora).drafts[1], undefined);
});

t('rascunho sem data ou com data inválida é solto (não dá para saber a idade)', () => {
  assert.deepEqual(pruneExpired({ 16: { 94: piece(94, 1) } }, {}, agora).drafts, {});
  assert.deepEqual(pruneExpired({ 16: { 94: piece(94, 1) } }, { 16: 'ontem' }, agora).drafts, {});
});

t('data no futuro (relógio do aparelho errado) é solta', () => {
  const futuro = new Date(agora + 3600_000).toISOString();
  assert.deepEqual(pruneExpired({ 16: { 94: piece(94, 1) } }, { 16: futuro }, agora).drafts, {});
});

t('vários envios: some só o vencido', () => {
  const r = pruneExpired(
    { 16: { 94: piece(94, 1) }, 17: { 120: piece(120, 0, 1) } },
    { 16: hAtras(30), 17: hAtras(1) },
    agora,
  );
  assert.deepEqual(Object.keys(r.drafts), ['17']);
  assert.deepEqual(Object.keys(r.stamps), ['17']);
});

t('entrada vazia ou nula não quebra', () => {
  assert.deepEqual(pruneExpired(undefined, undefined, agora), { drafts: {}, stamps: {} });
  assert.deepEqual(pruneExpired(null, null, agora), { drafts: {}, stamps: {} });
});

t('não altera o que recebeu', () => {
  const drafts = { 16: { 94: piece(94, 1) } };
  const stamps = { 16: hAtras(30) };
  pruneExpired(drafts, stamps, agora);
  assert.ok(drafts[16] && stamps[16]);
});

const itens = [{ id: 94, quantity_sent: 1 }, { id: 95, quantity_sent: 2 }];

t('rascunho que bate com o envio serve', () => {
  assert.ok(draftFitsShipment({ 94: piece(94, 1), 95: piece(95, 1, 1) }, itens));
  assert.ok(draftFitsShipment({ 94: piece(94) }, itens));            // só uma peça marcada ainda
});

t('peça que não é do envio: não serve', () => {
  assert.equal(draftFitsShipment({ 94: piece(94, 1), 999: piece(999, 1) }, itens), false);
});

t('conta que passa do enviado: não serve', () => {
  assert.equal(draftFitsShipment({ 94: piece(94, 1, 1) }, itens), false);          // 2 marcadas, 1 enviada
  assert.equal(draftFitsShipment({ 95: piece(95, 1, 1, 1) }, itens), false);       // 3 marcadas, 2 enviadas
});

t('quantidade quebrada ou negativa: não serve', () => {
  assert.equal(draftFitsShipment({ 95: piece(95, -1, 2) }, itens), false);
  assert.equal(draftFitsShipment({ 95: { ...piece(95), quantity_kept: 0.5 } }, itens), false);
});

t('sem rascunho: não serve', () => {
  assert.equal(draftFitsShipment(undefined, itens), false);
  assert.equal(draftFitsShipment(null, itens), false);
});

t('quantas peças já foram marcadas', () => {
  assert.equal(markedPieces({ 94: piece(94, 1), 95: piece(95), 96: piece(96, 0, 0, 0, 1) }), 2);
  assert.equal(markedPieces(undefined), 0);
});

console.log(`\n${passed} testes passaram`);
