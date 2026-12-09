# Inventário do SIT: o que só existe nele e precisa chegar à main (09/12/2026, PC)

Contexto: em 09/12/2026 o SIT (`dev/receber-compra`) estava 116 commits atrás da `main` e 102 à frente do que existe no GitHub. Em vez de um merge de 69 arquivos e ~190 trechos em conflito, partimos da `main` e trazemos o que é exclusivo do SIT em lotes pequenos, cada um atrás de chave quando for trabalho pela metade, cada um testado antes de publicar.

## Como foi medido (e o limite da medição)

Para cada um dos 70 commits só do SIT (sem merges) contei quantas linhas adicionadas por ele já existem, no mesmo arquivo, na `main`. Resultado: 16 já estão (gêmeos com outro SHA), 4 só mexem em documento, 14 estão pela metade e 36 não estão.

Limite: "ausente" quer dizer que as linhas não existem na `main`, não que o recurso falta. Onde a nuvem remodelou a mesma tela (Vender, Vendas, Condicional, Receber compra, Home), a versão do SIT pode estar obsoleta. Por isso cada lote abaixo tem uma decisão a confirmar antes de portar.

## Lotes, na ordem proposta

| Lote | O que traz | Commits do SIT | Como entra | Risco | Decisão que falta |
|---|---|---|---|---|---|
| 1. Segurança | SSE de pagamento só da própria loja, push só para navegador, miniatura com temporário, `db_init` que falha fechado, `Retry-After` no CORS, varredura de isolamento e de custo por papel | a422a522, 1a290bbb, a0d73723 | a422a522 e a0d73723 aplicam limpo na `main`; 1a290bbb diverge e vai à mão | baixo | nenhuma: é correção |
| 2. Modo de desconto | desconto "venda toda" ou "por peça" por loja, coluna `stores.discount_mode`, hook `useDiscountSettings`, campo de R$ com máscara, correção do `ReturnModal` (ignora o modo) | 81414302, a53e7679, 1bf57fc7, 30155fd5, 56165465, partes de 958d2107 e 2006d13d | atrás de chave; migração nova encadeada depois de `20261212_payable_cancel_info` (cabeça atual da `main`) | alto (dinheiro) | convive com o "desconto geral dividido" da `main` (17e36290, `price_floor`)? padrão da loja nova? |
| 3. Cliente na hora e auditoria da venda | cadastrar cliente dentro do seletor, trocar cliente no checkout, botão Finalizar fixo, troco com digitação normalizada | f601bcea, c728d1df, 2ff1f59f, 63143046, 8e0c2758, b26e1121 | por tela, atrás de chave se o checkout da `main` mudou muito | médio | b26e1121 (pontos descontam de PIX/cartão/crediário) pode estar obsoleto pelo cashback de pontos que a `main` já tem |
| 4. Condicional | o que a `main` não tem: bipar na volta, "O que não voltou", peças extras no envio, devolução parcial segura (`register-returned`), fechamento atômico (`close`), `cond_close_events` | 96ad671d, 54482878, ac64a25d, 9b89e549, 870b4700, b8dd5238, 23012fcc, 9c22f0c4, c9c10438, 2a165804 (desenho) | atrás da chave `condicionalNovo`, só o que falta; o fluxo da `main` fica | alto | comparar função por função com a lista, detalhe e criação que a nuvem remodelou em 04 e 08/12 |
| 5. Troca e devolução | aba "Outro tamanho ou cor", peça mais barata, loja sem reembolso, nova tela de troca | 7adc27c9, 5d2ea424, 49ce1276, ffe52a53, 7193a1db | por tela | médio | confirmar que a `main` ainda não tem |
| 5b. Linguagem neutra | trocar termos femininos para cliente e vendedor em 145 arquivos | 8eb67649 | por script que só mexe em texto de tela (como foi o rename para Crediário), nunca por patch | médio | o Victor ainda quer essa troca? |
| 6. UX por setor | Estoque (totais da loja inteira, rótulos, vendedor sem telas de gerente, fila de etiquetas), Relacionamento e WhatsApp (sem painel de diagnóstico, janela fechada com saída, ficha da cliente), Financeiro (plural, avisos), Vendas (plural, subtotal, soma da lista), Home, filtros em uma fileira que rola (21 telas), ui-kit | 892a22dd, a39fa707, e322992c, c52b115b, ba975f66, 8ba0d202, e83abb76, 3a677579, 1996e7cf, 6bdcb5be, e6919839, 71f79eb5, e58d9cae, 4c3fb8d1, 4c4edefe, 83625b03, 08ab53d3, bc3cda7c, 65debb2b, 0a3b52b8 | um sub-lote por setor, cada um conferido no navegador em 390 e 1280 px | médio | os setores que a nuvem tocou (Vendas, Receber compra) podem já ter o equivalente |
| 7. Documentos e ambiente | inventários de UX, `PUBLIC_API_URL` do ambiente de teste | 55308538, f8762e18, fb53edd8, f85a65a6 | direto | nenhum | nenhuma |

## Já estão na `main` (não portar)

16 commits com gêmeo (mesmo assunto, outro SHA) e 5 que o patch inverso confirma presentes. Exemplo: a base do Receber compra, o rename para Crediário e boa parte da lista de Vendas.

## Mais um item que não é do SIT

O conserto do CSS dos filtros do Resultado do Mês (4 botões que não cabiam em 320 px e esticavam no notebook) existe só como edição sem commit no clone do SIT. A `main` tem o mesmo defeito (`resultado.tsx`, barra de chips). Entra como um lote próprio em cima da `main`, testado em 320, 375 e 1280 px.

## Estado em 09/12/2026

Nada disto foi aplicado. A branch `local/fluxo-dois-devs` só tem as regras e as travas (documento de coordenação, trava no `ambiente-teste.ps1`, teste de cabeça única do Alembic, script de status e workflow de branches defasadas).
