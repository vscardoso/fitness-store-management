// node scripts/test-payable-cancel.mts
import assert from 'node:assert/strict';
import { cancelInfo, cancelWhenText } from '../utils/payableCancel.ts';

const SP = 'America/Sao_Paulo';
let ok = 0;
const t = (nome: string, fn: () => void) => { fn(); ok++; console.log('ok', nome); };

t('caso real da Internet: 11:20 UTC vira 08:20 no Brasil, com o nome e o motivo', () => {
  assert.deepEqual(
    cancelInfo({ canceled_at: '2026-12-05T11:20:10.970863+00:00', canceled_by: 'victorscardoso@outlook.com', cancel_reason: 'Lancei errado' }, SP),
    { who: 'Por victorscardoso@outlook.com em 05/12 às 08:20', reason: 'Motivo: Lancei errado' },
  );
});
t('madrugada do Brasil não vira 24:12 nem muda o dia errado (03:12 UTC = 00:12 do mesmo dia)', () => {
  assert.equal(cancelWhenText('2026-11-19T03:12:02.668164+00:00', SP), '19/11 às 00:12');
});
t('instante do servidor sem fuso (banco de teste) vale como UTC', () => {
  assert.equal(cancelWhenText('2026-12-05T11:20:10', SP), '05/12 às 08:20');
  assert.equal(cancelWhenText('2026-12-05T11:20:10Z', SP), '05/12 às 08:20');
});
t('cancelada antes do registro de motivo: diz que o motivo não foi registrado (não inventa)', () => {
  assert.equal(cancelInfo({ canceled_at: '2026-11-19T03:12:02+00:00', canceled_by: 'modafitnesswa@gmail.com', cancel_reason: null }, SP).reason, 'Motivo não registrado');
  assert.equal(cancelInfo({ canceled_by: 'Maria', cancel_reason: '   ' }, SP).reason, 'Motivo não registrado');
});
t('só o nome, só o horário e nada: cada falta aparece como falta', () => {
  assert.equal(cancelInfo({ canceled_by: 'Maria' }, SP).who, 'Por Maria');
  assert.equal(cancelInfo({ canceled_at: '2026-12-05T11:20:10+00:00' }, SP).who, 'Em 05/12 às 08:20, sem registro de quem cancelou');
  assert.equal(cancelInfo({}, SP).who, 'Sem registro de quem cancelou');
  assert.equal(cancelInfo({ canceled_at: null, canceled_by: null, cancel_reason: null }, SP).who, 'Sem registro de quem cancelou');
});
t('horário ilegível não quebra a tela', () => {
  assert.equal(cancelWhenText('isso não é data', SP), '');
  assert.equal(cancelInfo({ canceled_at: 'lixo', canceled_by: 'Maria' }, SP).who, 'Por Maria');
});
t('motivo com espaços nas pontas aparece limpo', () => {
  assert.equal(cancelInfo({ canceled_by: 'Maria', cancel_reason: '  Não vou mais pagar ' }, SP).reason, 'Motivo: Não vou mais pagar');
});

console.log(`\n${ok} testes ok`);
