# 2026-12-09 (PC): cor e tamanho em lista, despesas gaveta + banco, lista de entradas

Tudo no ambiente de teste, nada publicado ainda.

## O que mudou
- **Outra variação / Nova variação** (`AddVariantModal`, `entries/add.tsx`): cor e tamanho deixam de ser campo de texto e viram escolha em lista. `ColorPicker` (novo) mostra primeiro as cores do produto, depois a paleta do sistema (`DEFAULT_COLORS`) com a bolinha, com busca sem acento. Cor que não existe na lista só entra pela linha "Usar “X” como cor nova"; a grafia da lista vence ("preto" vira "Preto"). `SizePicker` ganhou "Deste produto" (ordenado do menor ao maior) e a frase de que tamanho fora da lista vira tamanho novo. Lógica pura em `utils/colorChoice.ts`.
- **Despesas da compra com gaveta + banco**: `freight_with_cash` no `POST /stock-entries/receive`. A gaveta paga o que tiver e o banco o resto; vira duas despesas que somam o valor digitado, cada uma com a conta no nome ("Despesas da compra (Gaveta)"). Só vale com banco; "Não saiu das contas do app" ganha. Sem conta, a despesa fica em "Despesas lançadas sem conta" e a conta se escolhe depois.
- **Dois blocos de pagamento** da Receber compra são cartões irmãos: "De onde saiu o dinheiro da mercadoria" e "De onde saiu o dinheiro das despesas".
- **Janela "De onde saiu o dinheiro?"** da entrada: sem o título repetido e sem a nota que repetia o valor da mercadoria.
- **Lista "Em qual entrada?"**: da mais nova para a mais antiga (data, depois id). "Mesmo fornecedor" virou uma linha própria, não sobe mais na lista. A lista geral do servidor também desempata por id.
- "1 peças" corrigido para "1 peça" na Receber compra (`plural()`).
- Ficha de ajuda da Receber compra atualizada (despesas, gaveta + banco, sem conta).

## Provas
- `npx tsc --noEmit` em 0; `npm test` verde (novo `test-escolha-cor.mts`, 8 testes; teste da ordem da lista de entradas).
- Backend: `test_receber_compra_financeiro.py` 21 passaram (caso B confere os dois nomes); 90 passaram nas suítes de recebimento, finanças e entradas.
- No navegador interno (app renderizado): lista de cores com "Deste produto"; cor nova ("Turquesa Glacial") criou a variação "Turquesa Glacial · M" (SKU P42-TUR-M-001) e o total da entrada subiu de R$ 419,00 para R$ 464,00; "preto" achou "Preto" sem oferecer cor nova; despesa de R$ 1.500,00 com gaveta + Nubank gravou R$ 993,61 + R$ 506,39; lista de entradas na ordem certa.

## Não visto no navegador
- O nome "(Gaveta)" / "(Nubank)" nas duas despesas (provado só pelo teste do servidor; a gaveta do banco de teste zerou no teste anterior).
- iPhone / aparelho real.

## Armadilha do ambiente de teste
- O `spa-server.py` não achava a fonte MaterialCommunityIcons (caminho de 260 caracteres, limite do Windows) e os ícones do Paper apareciam como quadradinhos. Servir o build por um atalho curto (`%TEMP%\fa`) resolve. Não é bug do app.
