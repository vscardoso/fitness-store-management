// Quem abre cada tela (node scripts/test-route-access.mts)
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { canOpen, cleanRoute, minRoleFor, whoCanOpen } from '../utils/routeAccess.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }
const quem = (route: string) => ['cashier', 'seller', 'manager', 'admin'].filter((r) => canOpen(r, route)).length;

t('o mesmo caminho para nome de tela, atalho com grupo e endereço', () => {
  assert.equal(cleanRoute('/(tabs)/inventory'), '/inventory');
  assert.equal(cleanRoute('reports/stock-counts/index'), '/reports/stock-counts');
  assert.equal(cleanRoute('/reports/lots?x=1'), '/reports/lots');
  assert.equal(cleanRoute('(tabs)'), '/');
  assert.equal(cleanRoute('index'), '/');
});
t('todo mundo abre o balcão: início, venda, produtos, clientes, caixa, crediário e ajuda', () => {
  for (const r of ['/', '(tabs)', '/(tabs)/sale', 'checkout', 'products', 'products/[id]', 'products/consult', 'customers', 'customers/[id]', 'customers/add',
    'cash/index', 'finance/receivables', 'sales/[id]', 'categories', 'help', 'more', 'aceite-termos', 'notifications']) assert.equal(quem(r), 4, r);
});
t('vendedor para cima: condicional, etiquetas, conversas e conferir a entrada', () => {
  for (const r of ['conditional', '/(tabs)/conditional', 'products/label/index', '/products/label', 'etiquetas/fila', 'labels', 'whatsapp/index', 'entries/check/[id]'])
    assert.equal(quem(r), 3, r);
  // etiquetas de UMA entrada e leitura de produto novo por foto leem o custo: o servidor só responde ao gerente
  for (const r of ['entries/labels/[id]', 'products/scan']) assert.equal(quem(r), 2, r);
});
t('gerente para cima: compras, inventário, relatórios, despesas e cadastro', () => {
  for (const r of ['receber/index', 'entries/index', 'entries', 'entries/[id]', 'inventory', 'expenses', 'reports/lots', 'reports/monthly', 'suppliers', 'products/add',
    'products/edit/[id]', 'categories/add', 'cash/history', 'stock-losses', 'stock/removals', 'team']) assert.equal(quem(r), 2, r);
});
t('só administrador: financeiro, brindes, equipe e configurações da loja', () => {
  for (const r of ['finance/index', 'finance/accounts', 'gifts/new', 'team/add', 'settings/branding', 'settings/audit', 'settings/whatsapp-connect']) assert.equal(quem(r), 1, r);
});
t('papel em maiúsculas vale; papel desconhecido não abre tela restrita', () => {
  assert.equal(canOpen('ADMIN', '/finance'), true);
  assert.equal(canOpen(undefined, '/finance'), false);
  assert.equal(canOpen(undefined, '/products'), true);
  assert.equal(whoCanOpen('manager'), 'gerente e administrador');
});
t('toda regra aponta para uma tela que existe, e os navegadores usam o guarda', () => {
  const telas: string[] = [];
  const anda = (dir: string, base = '') => readdirSync(dir).forEach((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) anda(p, `${base}/${f}`); else if (/\.tsx$/.test(f) && f !== '_layout.tsx') telas.push(cleanRoute(`${base}/${f.replace('.tsx', '')}`));
  });
  anda('app');
  const fonte = readFileSync('utils/routeAccess.ts', 'utf8');
  const regras = [...fonte.matchAll(/^ {2}\[\/(.+)\/, '(cashier|seller|manager|admin)'\],/gm)].map((m) => new RegExp(m[1]));
  assert.ok(regras.length > 20);
  for (const re of regras) assert.ok(telas.some((p) => re.test(p)), `regra sem tela: ${re}`);
  for (const f of ['app/_layout.tsx', 'app/(tabs)/_layout.tsx']) assert.ok(readFileSync(f, 'utf8').includes('screenLayout={roleScreenLayout}'), f);
  // tela restrita nova dentro de /finance, /reports ou /settings não pode nascer aberta
  for (const p of telas.filter((x) => /^\/(finance|reports|settings|suppliers|entries)(\/|$)/.test(x))) assert.ok(minRoleFor(p), `tela sem papel: ${p}`);
});
t('botão para tela fechada: toda tela aberta a caixa, vendedor ou gerente que leva a uma tela de papel maior confere o papel antes', () => {
  const sem: string[] = [];
  const anda = (dir: string) => readdirSync(dir).forEach((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return anda(p);
    if (!/\.tsx$/.test(f) || f === '_layout.tsx') return;
    const tela = cleanRoute(p.replace(/\\/g, '/').replace(/^app\//, '').replace('.tsx', '').replace(/\[\w+\]/g, '1'));
    const src = readFileSync(p, 'utf8');
    // também vale: contas que só o administrador lê (useFinanceAccounts) e o aviso admin_only que o servidor manda ao gerente
    if (/canOpen\(|isManagerRole\(|isAdminRole\(|useFinanceAccounts\(|\.admin_only/.test(src)) return;
    for (const m of src.matchAll(/(?:push|replace|navigate)\(\s*(?:\{\s*pathname:\s*)?[`'"](\/[^`'"]*)/g)) {
      const alvo = m[1].replace(/\$\{[^}]*\}?/g, '1');
      for (const r of ['cashier', 'seller', 'manager'] as const) if (canOpen(r, tela) && !canOpen(r, alvo)) sem.push(`${r}: ${p} leva a ${alvo}`);
    }
  });
  anda('app');
  assert.deepEqual(sem, []);
});
t('nenhum estilo usa flex: 0 (na web a base vira 0% e o botão some: aconteceu com o "Cancelar" da despesa)', () => {
  const achados: string[] = [];
  const anda = (dir: string) => readdirSync(dir).forEach((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return anda(p);
    if (/\.tsx?$/.test(f)) readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/\bflex: 0\s*[,}]/.test(l)) achados.push(`${p}:${i + 1}`); });
  });
  ['app', 'components', 'constants', 'hooks'].forEach(anda);
  assert.deepEqual(achados, []);
});
console.log(`\n${passed} testes de acesso passaram`);
