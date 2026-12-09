# 09/12/2026 (PC): etiqueta em um toque, ordem da Receber compra, tamanhos por cor e botões

- Etiqueta: "Gerar" já entrega o PDF no mesmo toque (modo `auto` em `services/pdfDelivery.ts`, `utils/pdfAutoDeliver.ts`). Onde há compartilhar do aparelho ele abre; sem compartilhar abre o PDF, menos no iPhone (lá fica o botão). Não verificado em iPhone real.
- Receber compra: o card "Nesta compra" vem ANTES de "Já comprou de {fornecedor}" (trava em `test-novo-produto-so-na-receber.mts`).
- Folha da peça já cadastrada: só vêm marcados os tamanhos que a peça TEM (`sizesOfProduct`) e cada cor mostra os dela ("Preto · M", `sizesOfColor`); ao tocar numa cor, a grade abre com os tamanhos dela. Peça nova mantém o padrão da categoria. Erro que me custou: a fonte de 11 px do rótulo falhou o teste de fonte mínima (12).
- Botões: `BottomSheet` com 3 ou mais ações vira coluna, texto centralizado; `AppButton` ganhou `detail` (segunda linha) e rótulo centralizado; "Concluir compra" usa `detail`; categorias da peça nova em 2 colunas iguais; foto com "Tirar foto" e "Galeria" do mesmo tamanho.
- Lição: testar no navegador real do painel, sem simular `navigator.share`; dizer o que a simulação não prova.
