# 2026-12-10 (PC): voltar à tela do aviso depois do login e venda na lista de Notificações

Tudo no ambiente de teste, nada publicado ainda.

## 1. Aviso tocado com a sessão vencida perdia o caminho
Causa: o login (`app/(auth)/_layout.tsx`) mandava sempre para `/(tabs)` e quem derruba a sessão não guardava a tela de destino.

- `utils/returnTo.ts` (puro) e `utils/returnToStore.ts` (AsyncStorage, chave `@provador:voltar-para`): guarda caminho + filtros (`/conditional?filter=overdue`), usuário e hora. Vale 15 minutos, uma vez só, nunca para telas de entrada, nunca fora do app (`//`, `https:`). Outro usuário que entre não herda a tela.
- Onde guarda: logout forçado e sessão encerrada (`app/_layout.tsx`, usa `useGlobalSearchParams`), inatividade de 2 h, abrir direto numa aba sem sessão (`app/(tabs)/_layout.tsx`, só se a tela abriu sem sessão) e aviso tocado sem sessão (`hooks/usePushNotifications.ts`).
- Onde volta: `(auth)/_layout.tsx` faz `replace('/(tabs)')` e `push(destino)`, então o Voltar leva ao início.
- Botão Sair não guarda e apaga o que houver (`authStore.logout`).
- Teste: `scripts/test-return-to.mts` (6 testes), no `npm test`.

## 2. Venda nova não aparecia na lista de Notificações
Causa: a venda só virava push no celular; a lista (`app_notifications`) só tinha alertas de estoque e do WhatsApp.

- `AppNotificationService.record_sale`: um aviso por venda (`kind=sale`, `dedupe_key=sale:{id}`, `push_sent=True`), gravado na mesma sessão da venda depois do commit; falha só deixa de avisar. Avisos de venda com mais de 14 dias saem da lista (soft delete).
- Só admin e gerente veem (igual ao push): lista, selo, "marcar todas como lidas" e marcar por id filtram `PRIVATE_KINDS` para caixa e vendedor.
- `AppNotification.route` (propriedade, sem migração) e `route` no schema: o toque abre `/sales/{id}`.
- App: ícone de dinheiro verde para `sale`; `open` usa `route` antes de `product_id`.
- Teste: `backend/tests/test_aviso_venda_na_caixa.py` (5 testes).
- Não há migração: nenhuma coluna nova.

## Provas
- `tsc` 0, `npm test` verde. Servidor: 96 testes (aviso de venda, caixa, vendas, troca, estoque, push, custo por papel, alembic).
- Navegador interno (build novo, banco descartável): sessão vencida em `/conditional?filter=overdue` voltou a Condicionais; sem sessão nenhuma em `/sales/1` voltou à Venda #8AF; aba `/more` sem sessão voltou a `/more`; Voltar leva ao início; Sair não guardou; vendedor entrando com destino do admin foi ao início; inatividade de 3 h guardou `/sales/14`; venda feita pelo vendedor apareceu para o admin ("Venda nova: R$ 59,90 · 1 peça · QA seller", selo 2), não apareceu para o vendedor, e o toque abriu `/sales/14` baixando o selo para 1.

## Não visto
- Toque real em notificação no iPhone/Android (o PWA e o Expo push), só o equivalente por endereço.
- A tela Condicionais não lê `?filter=` da URL (é estado interno), então o filtro do aviso `/conditional?filter=overdue` não é aplicado. Já era assim.
- Vendas antigas não ganham aviso retroativo: só as feitas depois da publicação.
- Devolução, mensagem do WhatsApp e avisos de condicional continuam só como push, sem registro na lista.

## Ambiente de teste
- Usuários `qa.admin.retorno@exemplo.com` e `qa.vendedor.retorno@exemplo.com` criados só no banco descartável do scratchpad (senha gerada, guardada só lá). A venda #14 (R$ 59,90) foi feita nesse banco.
- O pacote `@expo/metro-runtime` da cópia de build estava sem `src/location/install.ts`; copiado do worktree.
