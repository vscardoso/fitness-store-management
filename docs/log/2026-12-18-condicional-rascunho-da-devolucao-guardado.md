# 18/12/2026: devolução do condicional não perde mais as marcações

## O que o Victor relatou
A vendedora bipou as peças do envio condicional da Dayana Goulart (19 peças) no dia 17/12, demorou para finalizar, o
celular apagou a tela, ela atendeu outra cliente e, quando voltou, nada estava guardado. Ela ainda ia vender junto uma
peça que não estava no condicional. Como o condicional não deixa incluir peça de fora, o envio foi devolvido por completo
e depois lançou-se uma venda comum pelo PDV (venda 206, 18/12, 7 peças, Crediário).

## Causa (provada)
- `mobile/store/conditionalProcessingStore.ts` era um `create` simples: as marcações (ficou, voltou, estragou, perdeu,
  inclusive as bipadas) viviam só na memória da página. O carrinho da venda do condicional também só na memória, por desenho.
- Evidência do log do servidor (nginx, 17/12, aparelho que abriu o envio 16): três recarregas completas do app
  (GET / mais o bundle) às 11:52, 12:27 e 12:53 UTC, cada uma seguida de nova abertura do envio 16; nenhum `process-return`
  nesse dia. Nada falhou no servidor: o `error_logs` não tem nenhum erro de condicional em 30 dias. O processamento só
  aconteceu em 18/12, às 10:09 (Brasília), com as 19 peças como devolvidas.
- Os 9 erros 400 de 17/12 em `POST /sales/` são de outra venda (Aline, desconto geral abaixo do custo, caso do Vale-compras
  já publicado). Não têm relação com o condicional.

## O que mudou
- `mobile/utils/conditionalDraftKeep.ts` (novo): regras puras do rascunho guardado. Vale 24 horas depois da última
  marcação; não vale se o envio já foi processado ou cancelado; não vale se tem peça que não é do envio ou conta que passa do
  enviado; data ausente, inválida ou no futuro derruba.
- `mobile/store/conditionalProcessingStore.ts`: `persist` no `AsyncStorage` (chave `conditional-drafts`). Só vai para o
  aparelho o que tem marcação (o rascunho zerado que nasce do envio é refeito sempre). Lê o que estava guardado por cima da
  memória sem apagar outros envios e avisa quando terminou (`hydrated`), para a tela não criar um rascunho novo antes.
- `mobile/app/(tabs)/conditional/[id].tsx`: espera o aparelho ser lido, confere o rascunho guardado contra o envio (status
  final ou peças que não batem: descarta e refaz do servidor) e só então cria um rascunho novo se faltar. A conferência roda
  uma vez por envio aberto, para não ficar em laço com envio já finalizado.
- `mobile/store/authStore.ts`: sair da conta apaga o rascunho (memória e `conditional-drafts`), como o carrinho do PDV.
- `mobile/constants/help/vender.ts`: ficha do envio diz que as marcações ficam guardadas por 24 h neste aparelho.
- `mobile/scripts/test-conditional-draft-keep.mts` (14 testes) registrado no `npm test`.

## Testes
- Unitário: 14 testes novos passam. `npx tsc --noEmit` exit 0. `npm test` exit 0 (534 linhas "ok", eram 520).
- App real (build web de teste, painel do navegador, envio condicional de 5 peças):
  1. marcou a regata "Voltou" e o short "Ficou": `localStorage['conditional-drafts']` gravou na hora; recarregou a
     página: continuou "Ficou com 1 de 5", "Voltou ao estoque (1)", "Falta marcar 3 de 5".
  2. rascunho com 25 h: a recarga descartou (voltou "Falta marcar 5 de 5") e esvaziou o guardado.
  3. depois de recarregar, bipou o código 007-1 pela caixa: "1 de 1 devolvida", gravou; recarregou de novo: manteve.
  4. "Ela ficou com o resto" mais "Ir ao pagamento R$ 279,70"; recarregou NA TELA DE PAGAMENTO: voltou ao envio com
     "Tudo marcado" e o mesmo valor; foi ao pagamento de novo, PIX, "Concluir e vender": venda VENDA-CS criada de R$ 279,70.
     Servidor: envio COMPLETED_PARTIAL_SALE, 2 peças voltaram, 3 ficaram (camiseta x2 e tênis); rascunho guardado ficou vazio.
  5. rascunho de um envio processado por outro caminho (API): a recarga mostrou o resultado do servidor ("Voltou tudo",
     "Ficou com 0 de 2"), sem a marcação velha, e limpou o guardado.
  6. sair da conta com marcação feita: `conditional-drafts` ficou nulo.

## Não verificado
- Aparelho real (iPhone/Android) com bloqueio de tela de verdade e câmera de bipar: só o navegador do painel, com recarga
  da página (é o que o app faz ao voltar do bloqueio, pelas três recargas vistas no log).
- Marcações não passam de um aparelho para outro (ficam no aparelho que bipou).

## Fica de fora (decisão do Victor)
O condicional continua só vendendo peça do próprio envio. Incluir uma peça de fora na mesma venda exige o servidor aceitar
peças extras no `process-return`; não foi feito.
