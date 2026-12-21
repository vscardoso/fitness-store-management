// Aviso de manutenção para todos os usuários (node scripts/test-aviso-manutencao.mts)
// Datas montadas com partes locais: o teste dá o mesmo resultado em qualquer fuso do computador.
import assert from 'node:assert/strict';
import { dismissKey, noticeCopy, noticePhase, parseNotice, whenText, type MaintenanceNotice } from '../utils/maintenanceNotice.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

const at = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min);
const notice = (over: Partial<MaintenanceNotice> = {}): MaintenanceNotice => ({
  id: 7, kind: 'maintenance', message: null, expected_minutes: 2,
  scheduled_at: at(2026, 12, 21, 21, 0).toISOString(), ends_at: at(2026, 12, 21, 21, 10).toISOString(), ...over,
});

t('fases: antes (mais de 30 min), perto (30 min ou menos), agora (passou da hora) e fim (null)', () => {
  const n = notice();
  assert.equal(noticePhase(n, at(2026, 12, 21, 8, 0)), 'antes');
  assert.equal(noticePhase(n, at(2026, 12, 21, 20, 29)), 'antes');
  assert.equal(noticePhase(n, at(2026, 12, 21, 20, 30)), 'perto');
  assert.equal(noticePhase(n, at(2026, 12, 21, 20, 59)), 'perto');
  assert.equal(noticePhase(n, at(2026, 12, 21, 21, 0)), 'agora');
  assert.equal(noticePhase(n, at(2026, 12, 21, 21, 9)), 'agora');
  assert.equal(noticePhase(n, at(2026, 12, 21, 21, 10)), null);
  assert.equal(noticePhase(n, at(2026, 12, 22, 9, 0)), null);
});

t('whenText: hoje, amanhã, outro dia e outro ano, na hora do aparelho', () => {
  const now = at(2026, 12, 21, 8, 0);
  assert.equal(whenText(at(2026, 12, 21, 21, 0).toISOString(), now), 'hoje às 21:00');
  assert.equal(whenText(at(2026, 12, 22, 3, 5).toISOString(), now), 'amanhã às 03:05');
  assert.equal(whenText(at(2026, 12, 24, 21, 0).toISOString(), now), 'em 24/12 às 21:00');
  assert.equal(whenText(at(2027, 1, 2, 21, 0).toISOString(), now), 'em 02/01/2027 às 21:00');
  // virada de mês e de ano: "amanhã" é o dia seguinte de verdade
  assert.equal(whenText(at(2027, 1, 1, 1, 0).toISOString(), at(2026, 12, 31, 23, 0)), 'amanhã às 01:00');
  assert.equal(whenText(at(2026, 3, 1, 1, 0).toISOString(), at(2026, 2, 28, 23, 0)), 'amanhã às 01:00');
});

t('texto de antes: diz o dia e a hora, quanto tempo fica fora e que nada se perde', () => {
  const c = noticeCopy(notice(), at(2026, 12, 21, 8, 0))!;
  assert.equal(c.phase, 'antes');
  assert.equal(c.title, 'Manutenção hoje às 21:00');
  assert.equal(c.text, 'O sistema fica fora do ar por cerca de 2 minutos. O que você salvou fica guardado e o app volta sozinho.');
});

t('singular e plural: 1 minuto, 2 minutos (nunca "minuto(s)")', () => {
  assert.match(noticeCopy(notice({ expected_minutes: 1 }), at(2026, 12, 21, 8, 0))!.text, /cerca de 1 minuto\./);
  assert.match(noticeCopy(notice({ expected_minutes: 5 }), at(2026, 12, 21, 8, 0))!.text, /cerca de 5 minutos\./);
  assert.equal(noticeCopy(notice(), at(2026, 12, 21, 20, 59))!.title, 'Manutenção em 1 minuto');
  assert.equal(noticeCopy(notice(), at(2026, 12, 21, 20, 45))!.title, 'Manutenção em 15 minutos');
});

t('texto de perto: conta regressiva arredondada para cima e a hora marcada', () => {
  const c = noticeCopy(notice(), at(2026, 12, 21, 20, 40))!;
  assert.equal(c.phase, 'perto');
  assert.equal(c.title, 'Manutenção em 20 minutos');
  assert.equal(c.text, 'Às 21:00 o sistema fica fora do ar por cerca de 2 minutos. Termine e salve o que estiver fazendo.');
  // faltando 30 s ainda diz 1 minuto, nunca "0 minutos"
  assert.equal(noticeCopy(notice(), new Date(at(2026, 12, 21, 21, 0).getTime() - 30_000))!.title, 'Manutenção em 1 minuto');
});

t('texto de agora: manda salvar e diz que o app volta sozinho', () => {
  const c = noticeCopy(notice(), at(2026, 12, 21, 21, 3))!;
  assert.equal(c.phase, 'agora');
  assert.equal(c.title, 'Manutenção começando');
  assert.match(c.text, /Salve o que estiver fazendo/);
});

t('texto próprio do servidor vale no lugar do padrão em todas as fases, o título continua o mesmo', () => {
  const n = notice({ message: 'Troca do servidor. Volte em 5 minutos.' });
  for (const [hora, min] of [[8, 0], [20, 45], [21, 2]] as const) {
    assert.equal(noticeCopy(n, at(2026, 12, 21, hora, min))!.text, 'Troca do servidor. Volte em 5 minutos.');
  }
  assert.equal(noticeCopy(n, at(2026, 12, 21, 8, 0))!.title, 'Manutenção hoje às 21:00');
});

t('aviso que já acabou não gera texto', () => {
  assert.equal(noticeCopy(notice(), at(2026, 12, 21, 21, 30)), null);
});

t('"Entendi" vale por aviso e fase: a faixa volta quando muda a fase ou o aviso', () => {
  const n = notice();
  assert.equal(dismissKey(n, 'antes'), '7:antes');
  assert.notEqual(dismissKey(n, 'antes'), dismissKey(n, 'perto'));
  assert.notEqual(dismissKey(n, 'perto'), dismissKey(notice({ id: 8 }), 'perto'));
});

t('parseNotice: aceita o formato do servidor e descarta o resto sem derrubar', () => {
  const ok = parseNotice({ notice: { id: 3, kind: 'maintenance', message: '  ', scheduled_at: '2026-12-22T00:00:00Z', expected_minutes: 3, ends_at: '2026-12-22T00:10:00Z' } });
  assert.equal(ok?.id, 3);
  assert.equal(ok?.message, null); // texto só com espaços não conta
  assert.equal(ok?.expected_minutes, 3);
  assert.equal(parseNotice({ notice: null }), null);
  assert.equal(parseNotice(null), null);
  assert.equal(parseNotice(undefined), null);
  assert.equal(parseNotice('erro'), null);
  assert.equal(parseNotice({}), null);
  assert.equal(parseNotice({ notice: { id: 'x', scheduled_at: '2026-12-22T00:00:00Z', ends_at: '2026-12-22T00:10:00Z' } }), null);
  assert.equal(parseNotice({ notice: { id: 1, scheduled_at: 'lixo', ends_at: '2026-12-22T00:10:00Z' } }), null);
  // duração ausente ou absurda volta para 2 minutos
  assert.equal(parseNotice({ notice: { id: 1, scheduled_at: '2026-12-22T00:00:00Z', ends_at: '2026-12-22T00:10:00Z', expected_minutes: 0 } })?.expected_minutes, 2);
});

t('nenhum texto do aviso tem travessão nem "(s)"', () => {
  const n = notice();
  for (const [h, m] of [[8, 0], [20, 40], [21, 3]] as const) {
    const c = noticeCopy(n, at(2026, 12, 21, h, m))!;
    assert.ok(!/[\u2014\u2013]|\(s\)|--/.test(c.title + c.text), c.title + c.text);
  }
});

console.log(`\n${passed} testes passaram`);
