// Textos e ordem das telas de condicional (node scripts/test-conditional-view.mts; roda com TZ=America/Sao_Paulo no npm test)
import assert from 'node:assert/strict';
import { finishLabel, heroCopy, itemDecision, listBadge, sortShipments, urgency, whatsappLink } from '../utils/conditionalView.ts';

process.env.TZ = 'America/Sao_Paulo';     // a loja está em Brasília: o teste não depende do fuso da máquina
let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

// 04/12/2026 10:00 em Brasília = 13:00 UTC
const NOW = new Date('2026-12-04T13:00:00Z');
const utc = (iso: string) => iso.replace('Z', '');      // o servidor manda sem fuso

t('com a cliente, vence hoje e atrasado', () => {
  const hoje = { id: 1, status: 'SENT', deadline: utc('2026-12-04T18:00:00Z') };
  assert.equal(urgency(hoje, NOW), 'today');
  assert.equal(heroCopy(hoje, NOW).title, 'Vence hoje às 15:00');
  assert.equal(listBadge(hoje, NOW).text, 'Vence hoje às 15:00');
  const atras = { id: 2, status: 'SENT', deadline: utc('2026-12-01T21:00:00Z') };
  assert.equal(urgency(atras, NOW), 'late');
  assert.equal(heroCopy(atras, NOW).title, 'Atrasado há 3 dias');
  assert.equal(listBadge({ ...atras, status: 'OVERDUE' }, NOW).text, 'Atrasado há 3 dias');
  const venceuAgora = { id: 3, status: 'SENT', deadline: utc('2026-12-04T12:00:00Z') };
  assert.equal(heroCopy(venceuAgora, NOW).title, 'Prazo vencido');
  const fora = { id: 4, status: 'SENT', deadline: utc('2026-12-05T18:00:00Z') };
  assert.equal(heroCopy(fora, NOW).title, 'Com a cliente');
  assert.match(heroCopy(fora, NOW).detail, /amanhã às 15:00/);
});
t('saída marcada para "agora": 30 minutos de folga antes de virar "Não saiu na hora"', () => {
  const s = (min: number) => ({ id: 1, status: 'PENDING', departure_datetime: new Date(NOW.getTime() - min * 60000).toISOString() });
  assert.equal(urgency(s(0), NOW), 'pending');
  assert.equal(urgency(s(29), NOW), 'pending');
  assert.equal(urgency(s(30), NOW), 'notsent');
});
t('pendente: não saiu ainda e não saiu na hora', () => {
  const p = { id: 1, status: 'PENDING', departure_datetime: utc('2026-12-04T17:00:00Z') };
  assert.equal(urgency(p, NOW), 'pending');
  assert.match(heroCopy(p, NOW).detail, /hoje às 14:00/);
  assert.equal(listBadge(p, NOW).text, 'Sai hoje às 14:00');
  const n = { id: 2, status: 'PENDING', departure_datetime: utc('2026-12-03T13:00:00Z') };
  assert.equal(urgency(n, NOW), 'notsent');
  assert.match(heroCopy(n, NOW).detail, /ontem às 10:00/);
  // pendente com prazo vencido não é "atrasado" (o prazo só conta depois de sair)
  assert.equal(urgency({ ...p, deadline: utc('2026-12-01T00:00:00Z') }, NOW), 'pending');
});
t('finalizados: nada de atraso, frase do resultado', () => {
  const c = { id: 1, status: 'CANCELLED', deadline: utc('2026-11-20T00:00:00Z'), is_overdue: true };
  assert.equal(urgency(c, NOW), 'done');
  assert.equal(heroCopy(c, NOW).title, 'Envio cancelado');
  assert.equal(listBadge(c, NOW).text, 'Cancelado');
  const pa = { id: 2, status: 'COMPLETED_PARTIAL_SALE', total_items_sent: 2, total_items_kept: 1, total_value_kept: 1249.9 };
  assert.equal(heroCopy(pa, NOW).detail, 'Ficou com 1 de 2 peças (R$ 1.249,90). O resto voltou ao estoque.');
  assert.equal(listBadge({ id: 3, status: 'RETURNED_NO_SALE' }, NOW).text, 'Voltou tudo');
});
t('lista: o que pede ação primeiro', () => {
  const list = [
    { id: 1, status: 'COMPLETED_FULL_SALE', returned_at: utc('2026-12-02T10:00:00Z') },
    { id: 2, status: 'SENT', deadline: utc('2026-12-08T10:00:00Z') },
    { id: 3, status: 'PENDING', departure_datetime: utc('2026-12-05T10:00:00Z') },
    { id: 4, status: 'SENT', deadline: utc('2026-12-04T20:00:00Z') },
    { id: 5, status: 'OVERDUE', deadline: utc('2026-12-02T10:00:00Z') },
    { id: 6, status: 'PENDING', departure_datetime: utc('2026-12-04T11:00:00Z') },
    { id: 7, status: 'CANCELLED', returned_at: utc('2026-12-03T10:00:00Z') },
    { id: 8, status: 'SENT', deadline: utc('2026-12-06T10:00:00Z') },
  ];
  assert.deepEqual(sortShipments(list, NOW).map((s) => s.id), [5, 4, 6, 8, 2, 3, 7, 1]);
});
t('peça: decisão e texto do botão', () => {
  const z = { quantity_kept: 0, quantity_returned: 0, quantity_damaged: 0, quantity_lost: 0 };
  assert.equal(itemDecision(undefined, 1), 'none');
  assert.equal(itemDecision(z, 1), 'none');
  assert.equal(itemDecision({ ...z, quantity_kept: 1 }, 1), 'kept');
  assert.equal(itemDecision({ ...z, quantity_returned: 2 }, 2), 'returned');
  assert.equal(itemDecision({ ...z, quantity_lost: 1 }, 1), 'loss');
  assert.equal(itemDecision({ ...z, quantity_kept: 1, quantity_returned: 1 }, 2), 'mixed');
  assert.equal(itemDecision({ ...z, quantity_kept: 1 }, 3), 'partial');
  assert.equal(finishLabel(1, 0, 0), 'Falta marcar 1 peça');
  assert.equal(finishLabel(3, 1, 10), 'Falta marcar 3 peças');
  assert.equal(finishLabel(0, 2, 199.8), 'Ir ao pagamento R$ 199,80');
  assert.equal(finishLabel(0, 0, 0), 'Concluir devolução');
});
t('WhatsApp da cliente', () => {
  assert.equal(whatsappLink('(34) 99999-1234'), 'https://wa.me/5534999991234');
  assert.equal(whatsappLink('5534999991234'), 'https://wa.me/5534999991234');
  assert.equal(whatsappLink('123'), null);
  assert.equal(whatsappLink(null), null);
});

console.log(`\n${passed} testes de condicional (tela) passaram`);
