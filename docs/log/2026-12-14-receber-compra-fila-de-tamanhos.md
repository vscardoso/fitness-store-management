# Receber compra: fila de tamanhos com os escolhidos primeiro (14/12/2026)

Pedido do Victor (print da folha "Peça nova" na Receber compra, cor Preto com o 44 escondido no fim da fila): colocar o que foi escolhido no começo da linha; a lista de tamanhos aparece no topo e de novo em cada cor, "é a melhor maneira?". Depois, mais um pedido: "se tiver somente um tamanho não necessita mostrar esse combo" (a linha "Mesma quantidade em todos os tamanhos"). Ele aprovou "A e B juntas".

## O que mudou (só visual; nada do que é gravado)
- **A, escolhidos primeiro (só na Receber compra):** na fila de cima e na fila de cada cor, os tamanhos escolhidos vêm no começo, na ordem natural dos cartões de quantidade (`sortSizes`), depois um risquinho e os que faltam na ordem original. A fila volta ao começo quando a escolha muda (assim quem tocou no 44 lá no fim vê onde ele foi parar). `HScroll` ganhou a prop opcional `resetKey` (só rola ao começo quando o valor muda; quem não passa a prop não muda em nada).
- **B, lista completa só no topo (só na Receber compra):** dentro de cada cor a fila repetida sumiu; o cabeçalho da cor ganha o link "Mudar tamanhos" (vira "Pronto" quando aberto) para a exceção por cor (ex.: o preto não veio em GG). Cor sem nenhum tamanho mostra a fila aberta direto (para ter o que escolher) e esconde o link. Com cor escolhida aparece sob o topo: "Valem para todas as cores. Para mudar uma só, toque em “Mudar tamanhos”."
- **Linha "Mesma quantidade em todos os tamanhos":** só aparece com 2 ou mais tamanhos (com um só, o cartão dele já é o contador). Vale também no cadastro de produto, porque a linha não dependia do modo.
- Cadastro de produto (modo `cadastro`): ordem das filas e filas por cor continuam como eram.

Arquivos: `mobile/utils/sizeChips.ts` (novo, puro), `mobile/scripts/test-size-chips.mts` (novo, 9 testes, entrou no `npm test` em `package.json`), `mobile/components/products/VariantBuilderInline.tsx`, `mobile/components/ui/HScroll.tsx`.

## Erro meu achado na prova e corrigido
Primeira versão trocava o rótulo para "TAMANHOS (TODAS AS CORES)" quando havia cor. Em 390 px isso empurrou o "Limpar" 33 px para fora da folha (container de 391 px com conteúdo de 424 px). Voltei o rótulo para "TAMANHOS" e passei o aviso para uma linha abaixo; medi de novo: nada além da borda.

## Prova
- `npx tsc --noEmit`: 0 erros. `npm test` (cópia com node_modules própria): EXIT=0, `ℹ fail 0`, "9 testes ok" do `test-size-chips.mts`.
- App real no navegador do painel (ambiente de teste, build de teste na 8081), Receber compra, peça nova, categoria Conjuntos, tamanho 44 digitado em "Outro tamanho", cor Preto:
  - fila de cima: `P M G GG 44 | PP XG XGG ...` (antes o 44 ficava no fim); lido do DOM;
  - Preto sem fila repetida, só "Mudar tamanhos" e os cartões; ao abrir, "Pronto" e fila `P M G GG 44 | PP ...`; "Pronto" fecha;
  - Limpar tudo: fila de cima volta à ordem original (44 no fim); Preto sem tamanho abre a fila sozinho e esconde "Mesma quantidade" e o link;
  - só o 44 escolhido: Preto mostra só o cartão do 44, sem "Mesma quantidade" (print em 390 px); "Mudar tamanhos" + GG só no Preto: Preto fica com GG e 44, "Mesma quantidade" volta, topo continua só com o 44;
  - fila rolada até o fim (969 de 1320 px), toque real no 44: fila volta a 0 e o 44 aparece primeiro, marcado;
  - 1280 px: folha completa, "Pronto", escolhidos primeiro, sem rolagem lateral da página (scrollWidth = innerWidth).
- Nenhuma peça foi gravada no banco de teste (a folha foi fechada sem "Adicionar à compra").

## NÃO conferido
- Aparelho real, iPhone, toque de verdade (só clique do navegador); a rolagem animada da fila no celular.
- Dois campos de texto do Paper ("Nome" e "Preço de venda") medem além da borda da folha por causa do rótulo oculto do campo; não vêm do que mexi, mas não comparei com a versão anterior.
- Fluxo completo até "Concluir compra" com cores e tamanhos escolhidos desta forma; a gravação não mudou, mas não foi refeita nesta rodada.
- Cadastro de produto (modo `cadastro`) só conferido pelo `tsc` e pelo `npm test`, não aberto na tela.
- Código ainda NÃO publicado (aguarda o OK do Victor).
