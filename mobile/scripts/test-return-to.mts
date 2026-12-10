// Volta para a tela de antes depois de entrar de novo (utils/returnTo.ts). Contexto: aviso tocado com a sessão vencida
// levava ao login e, depois de entrar, ao início; o caminho do aviso se perdia.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RETURN_TTL_MS, freshEntry, isReturnable, makeReturnEntry, pickReturnPath, routeWithParams } from '../utils/returnTo.ts';

const T0 = 1_800_000_000_000;

test('só endereço interno que não seja entrada nem início', () => {
  for (const ok of ['/conditional/12', '/sales/7', '/conditional?filter=overdue', '/more', '/products/3?tab=estoque']) assert.equal(isReturnable(ok), true, ok);
  for (const no of ['/', '', '/index', '/login', '/signup', '/onboarding', '/create-store', '/forgot-password', '/(auth)/login', '/Login',
    '//evil.com', 'https://evil.com', 'javascript:alert(1)', '/a\\b', '/a\nb', null, undefined, 42, '/x'.repeat(300)]) {
    assert.equal(isReturnable(no as any), false, String(no));
  }
});

test('filtros da tela vão junto e o id da rota dinâmica não duplica', () => {
  assert.equal(routeWithParams('/conditional', { filter: 'overdue' }), '/conditional?filter=overdue');
  assert.equal(routeWithParams('/conditional/12', { id: '12' }), '/conditional/12');
  assert.equal(routeWithParams('/conditional/12', { id: '12', tab: 'itens' }), '/conditional/12?tab=itens');
  assert.equal(routeWithParams('/a', { x: ['1', '2'], y: undefined, z: '' }), '/a?x=1&x=2');
  assert.equal(routeWithParams('/busca', { q: 'blusa tule & cia' }), '/busca?q=blusa%20tule%20%26%20cia');
  assert.equal(routeWithParams('/sales', {}), '/sales');
});

test('depois do login volta ao destino guardado, uma vez só pelo uso e dentro do prazo', () => {
  const e = makeReturnEntry('/conditional/12', 5, T0)!;
  assert.equal(pickReturnPath(e, 5, T0 + 60_000), '/conditional/12');
  assert.equal(pickReturnPath(e, '5', T0 + 60_000), '/conditional/12');            // id número ou texto
  assert.equal(pickReturnPath(e, 5, T0 + RETURN_TTL_MS + 1), null);                // passou o prazo: começa no início
  assert.equal(pickReturnPath(e, 6, T0 + 1000), null);                             // outra pessoa entrou: não herda a tela
  assert.equal(pickReturnPath(null, 5, T0), null);
  assert.equal(pickReturnPath('lixo', 5, T0), null);
  assert.equal(pickReturnPath({ path: '/login', userId: '5', savedAt: T0 }, 5, T0), null);     // nunca volta para a entrada
  assert.equal(pickReturnPath({ path: '/x', userId: '5', savedAt: T0 + 10 * 60_000 }, 5, T0), null); // data do futuro: inválido
});

test('sem usuário conhecido (sessão já caída) vale para quem entrar dentro do prazo', () => {
  const e = makeReturnEntry('/sales/7', null, T0)!;
  assert.equal(e.userId, null);
  assert.equal(pickReturnPath(e, 9, T0 + 1000), '/sales/7');
});

test('a segunda confirmação do login não apaga quem era o usuário', () => {
  const primeira = makeReturnEntry('/sales/7', 5, T0)!;                            // callback de logout forçado: sabe quem era
  const segunda = makeReturnEntry('/sales/7', null, T0 + 50, primeira)!;           // callback de sessão encerrada: já sem usuário
  assert.equal(segunda.userId, '5');
  assert.equal(pickReturnPath(segunda, 6, T0 + 100), null);                        // e outra pessoa continua barrada
  // mas um destino novo não herda o usuário do antigo
  const outra = makeReturnEntry('/sales/8', null, T0 + 60, primeira)!;
  assert.equal(outra.userId, null);
});

test('registro vencido ou estragado não vale', () => {
  assert.equal(freshEntry({ path: '/sales/7', userId: null, savedAt: 'ontem' }, T0), null);
  assert.equal(freshEntry({ path: '/sales/7', userId: null, savedAt: Number.NaN }, T0), null);
  assert.equal(makeReturnEntry('/login', 5, T0), null);
});

console.log('testes de voltar-para-a-tela passaram');
