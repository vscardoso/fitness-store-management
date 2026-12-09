// Trava: com a chave receberCompra ligada, "Novo produto" e "Produto já cadastrado" abrem a tela Receber compra, venha o toque de onde vier.
// O Victor achou em 09/12/2026 que "Produto novo" dentro de uma entrada abria o assistente antigo. Rodar: node scripts/test-novo-produto-so-na-receber.mts
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { destinoDoNovoProduto } from '../utils/novoProdutoRoute.ts';

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n += 1; console.log('ok', name); };
const raiz = join(import.meta.dirname, '..');

t('cadastro "puro" vai para a Receber compra (sem parâmetro, com from, com method qualquer)', () => {
  assert.equal(destinoDoNovoProduto({}, true), '/receber');
  assert.equal(destinoDoNovoProduto({ from: '/(tabs)/products' }, true), '/receber');
  assert.equal(destinoDoNovoProduto({ method: 'manual' }, true), '/receber');
});
t('Scanner IA abre a Receber compra já na foto', () => {
  assert.equal(destinoDoNovoProduto({ method: 'scanner' }, true), '/receber?scan=1');
  assert.equal(destinoDoNovoProduto({ method: 'scanner', from: 'x' }, true), '/receber?scan=1');
});
t('quem continua um cadastro do assistente antigo segue nele', () => {
  for (const k of ['returnFromEntry', 'createdEntryId', 'restoreStep', 'restoreProductData', 'prefillData']) assert.equal(destinoDoNovoProduto({ [k]: '1' }, true), null, k);
});
t('com a chave desligada nada muda: assistente antigo', () => {
  assert.equal(destinoDoNovoProduto({}, false), null);
  assert.equal(destinoDoNovoProduto({ method: 'scanner' }, false), null);
});

// ── varredura do código: quem abre o assistente antigo precisa estar nesta lista, cada um com o motivo.
const PASTAS = ['app', 'components', 'hooks', 'utils', 'services'];
const PERMITIDOS: Record<string, string> = {
  'app/(tabs)/products.tsx': 'cadastro puro e Scanner IA: a rota redireciona para a Receber compra',
  'components/products/DesktopProductsTable.tsx': 'cadastro puro e Scanner IA: a rota redireciona',
  'components/FAB.tsx': 'rótulo do botão +; o destino passa pela rota',
  'utils/quickActions.ts': 'atalhos do +; o destino passa pela rota',
  'app/products/add.tsx': 'link antigo: só com dados pré-preenchidos fica no assistente',
  'app/entries/add.tsx': 'volta ao assistente com restoreStep ou returnFromEntry (continuação)',
  'app/entries/index.tsx': 'volta ao assistente com returnFromEntry (continuação)',
  'hooks/useAIScanner.ts': 'dados da IA pré-preenchidos (continuação); a rota /products/scan já redireciona',
  'app/entries/[id].tsx': 'só no ramo com a chave desligada; com ela ligada vai para /receber (conferido abaixo)',
};
const arquivos: string[] = [];
const anda = (dir: string) => {
  for (const nome of readdirSync(dir)) {
    const p = join(dir, nome);
    if (statSync(p).isDirectory()) { if (nome !== 'node_modules') anda(p); } else if (/\.(ts|tsx)$/.test(nome)) arquivos.push(p);
  }
};
for (const d of PASTAS) anda(join(raiz, d));
const chamadores = arquivos
  .filter((f) => /['"`]\/products\/wizard/.test(readFileSync(f, 'utf8')))
  .map((f) => relative(raiz, f).replaceAll('\\', '/'));

t('só os arquivos da lista abrem o assistente antigo', () => {
  const novos = chamadores.filter((f) => !(f in PERMITIDOS));
  assert.deepEqual(novos, [], `novo caminho para o assistente antigo: ${novos.join(', ')}. Use /receber (ou acrescente aqui, com o motivo).`);
});
t('a lista não guarda arquivo que deixou de chamar o assistente', () => {
  const sobra = Object.keys(PERMITIDOS).filter((f) => !chamadores.includes(f));
  assert.deepEqual(sobra, [], `tire da lista: ${sobra.join(', ')}`);
});
t('detalhe da entrada: "Produto novo" abre a Receber compra com a entrada; o seletor antigo só existe com a chave desligada', () => {
  const src = readFileSync(join(raiz, 'app/entries/[id].tsx'), 'utf8');
  assert.equal((src.match(/pathname: '\/receber', params: \{ entry: String\(entryId\) \}/g) ?? []).length, 1);
  assert.match(src, /label="Produto novo"/);
  assert.match(src, /\{!FEATURES\.receberCompra && \(\s*<View style=\{styles\.entryActionCell\}>\s*<AppButton label="Produto já cadastrado"/);
  // entrada que a Receber compra não recebe (ajuste, estoque inicial, devolução) não mostra botão de lançar peça com a chave ligada
  assert.match(src, /isManagerRole\(user\?\.role\) && \(!FEATURES\.receberCompra \|\| receberNaTelaNova\)/);
  assert.match(src, /receberNaTelaNova = FEATURES\.receberCompra && \(entry\.entry_type === 'local' \|\| entry\.entry_type === 'online'\)/);
});
t('detalhe do produto: "Nova cor ou tamanho" e "Dar entrada" abrem a Receber compra com a peça, sem o seletor antigo', () => {
  const src = readFileSync(join(raiz, 'app/products/[id].tsx'), 'utf8');
  assert.match(src, /FEATURES\.receberCompra \? router\.push\(\{ pathname: '\/receber', params: \{ product: String\(productId\) \} \} as any\)/);
  assert.match(src, /openNewVariant = \(\) => \(FEATURES\.receberCompra \|\| !lastEntry \? goToEntry\(\) : setNewVariantOpen\(true\)\)/);
  assert.match(src, /\{!FEATURES\.receberCompra && !!lastEntry && \(\s*<AddProductToEntryModal/);
});
t('o seletor antigo (AddProductToEntryModal) só é desenhado com a chave desligada', () => {
  const donos = arquivos.filter((f) => /<AddProductToEntryModal/.test(readFileSync(f, 'utf8'))).map((f) => relative(raiz, f).replaceAll('\\', '/')).filter((f) => f !== 'components/entries/AddProductToEntryModal.tsx');
  assert.deepEqual(donos.sort(), ['app/entries/[id].tsx', 'app/products/[id].tsx']);
});
t('a Receber compra lê a entrada e a peça da rota', () => {
  const src = readFileSync(join(raiz, 'app/receber/index.tsx'), 'utf8');
  assert.match(src, /params\.entry/);
  assert.match(src, /getStockEntryById\(entryParam\)/);
  assert.match(src, /params\.product/);
  assert.match(src, /getProductById\(productParam, SKIP\)/);
});
t('Receber compra: "Nesta compra" vem ANTES do histórico do fornecedor (o que a pessoa lança primeiro fica no topo)', () => {
  const src = readFileSync(join(raiz, 'app/receber/index.tsx'), 'utf8');
  const cartao = src.indexOf('{!showResults && thisPurchase}');
  const historico = src.indexOf('Já comprou de {draft.supplier.name}');
  assert.ok(cartao > 0 && historico > 0, 'cartões não encontrados');
  assert.ok(cartao < historico, '"Nesta compra" tem que ser desenhado antes de "Já comprou de"');
  // durante a busca o resultado fica sob o campo e o cartão desce para depois dele
  assert.match(src, /\)\) : \(showResults \? thisPurchase : null\)\}/);
  // o cartão só existe com peça lançada
  assert.match(src, /const thisPurchase = draft\.items\.length > 0 \? \(/);
});
t('Receber compra: lista de entradas existentes da mais nova para a mais antiga (mesmo fornecedor só ganha a marca, não sobe)', () => {
  const src = readFileSync(join(raiz, 'app/receber/index.tsx'), 'utf8');
  const bloco = src.slice(src.indexOf('const entryChoices = useMemo'), src.indexOf('}, [recentEntries, draft?.supplier.name]);'));
  assert.ok(bloco.length > 50, 'bloco entryChoices não encontrado');
  assert.match(bloco, /\.sort\(\(a, b\) => String\(b\.e\.entry_date\)\.localeCompare\(String\(a\.e\.entry_date\)\) \|\| b\.e\.id - a\.e\.id\)/);
  assert.doesNotMatch(bloco, /Number\(b\.same\)/, 'o mesmo fornecedor não pode subir na lista');
  // o auto-escolher de hoje continua preferindo a entrada do mesmo fornecedor
  assert.match(src, /setTarget\(\(todays\.find\(\(c\) => c\.same\) \?\? todays\[0\]\)\.e\)/);
});
console.log(`${n} testes de Novo produto só na Receber compra passaram`);
