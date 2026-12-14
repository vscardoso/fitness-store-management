# 10/12/2026 (PC): Crediário, receber escolhendo as parcelas

Pedido do Victor: "a Érika pagou parcelas de 2 compras, mas quando abateu, fez de uma compra só, acho que isso é um bug". Depois de eu mostrar a conta (R$ 156,56 = 2 x 49,97 + 2 x 28,31), ele confirmou: "exatamente, ajuste o app".

## O que aconteceu (leitura somente, produção)

Cliente 16 (Érika Mel, loja 2) tem duas compras no crediário: **#32F** (11/11, 8 parcelas semanais de R$ 49,97) e **#349** (28/11, 6 parcelas mensais de R$ 28,31). Em 10/12 às 22:16 a Alice recebeu R$ 156,56 em PIX na tela "Receber" da cliente. O app abateu pelo vencimento mais antigo: 49,91 na parcela 14, 49,97 nas 15 e 16 e 6,71 na 17, tudo da #32F, nada da #349 (parcelas 52 e 53).

Causa: `ReceivableService.receive` com `customer_id` ordena por `(due_date, id)` e a tela só tinha esse modo. Não é erro de conta (o total e o dia do PIX estão certos); era limitação de desenho: a cliente paga o que quer, o app decidia sozinho onde o dinheiro entra.

## Mudança no código (só no ambiente de teste, NÃO publicada)

- `backend/app/services/receivable_service.py`: `receive` aceita `allocations` (lista de `{receivable_id, amount}`). Com elas, o dinheiro entra exatamente nas parcelas escolhidas, de uma ou várias compras, valor parcial permitido. Tudo ou nada: parcela de outra cliente (404), já paga ou cancelada (409), valor acima do que falta, parcela repetida, lista vazia, mais de 30, forma inválida ou `amount` diferente da soma recusam o recebimento INTEIRO. Sem `allocations` nada muda (por vencimento). A lista de parcelas passou a devolver `sale_number` (para a tela mostrar #32F).
- `mobile/utils/fiadoPick.ts` (puro, em centavos) e `mobile/app/finance/receivables.tsx`: no "Receber crediário", quando a cliente tem mais de uma parcela em aberto, aparece "Escolher quais parcelas ela pagou": caixas de marcar (compra, parcela, vencimento, quanto falta), total que ela pagou e "Digitar o valor em vez de escolher". Se a parcela for recebida por outra pessoa com o painel aberto, a recusa avisa e a lista se atualiza sozinha.
- Ficha de ajuda do Crediário (`constants/help/dinheiro.ts`) atualizada.
- Testes novos: `backend/tests/test_fiado_receber_por_parcela.py` (15) e `mobile/scripts/test-fiado-pick.mts` (7, no `npm test`); caso extra de `allocations` na matriz de isolamento entre lojas.

## Provas

- Backend: 15 testes novos passam. Mutação (desliguei a escolha de propósito): 11 dos 15 falham; religada, 15 passam. Regressão `test_fiado*`, `tests/audit/papeis`, `tests/audit/caixa_fiado`, `test_historico_auditoria`: 109 ok, 10 xfail que já existiam (TZ=BRT3).
- Mobile: `npx tsc --noEmit` 0 erros; `npm test` verde (EXIT=0).
- App real no navegador do painel (API 8002 e web 8082 próprias, banco de teste), 390 e 1280 px: cliente com duas compras (#A38 3 x 100,00 e #640 2 x 50,00). Marquei 2 da #A38 e 1 da #640: total R$ 250,00, "A receber" caiu de 400 para 150 e sobraram exatamente a 3 da #A38 e a 2 da #640. Banco lido direto: 3 recebimentos PIX (100, 100, 50) nas parcelas marcadas, histórico `RECEIVABLE_RECEIVED` com as `allocations`. Caminho de erro: parcela recebida por fora com o painel aberto, 409 com a frase "Uma das parcelas escolhidas já foi paga ou cancelada. Atualize a tela e escolha de novo.", nada gravado, lista atualizada. Digitar valor (R$ 10,00) continua indo para a parcela mais antiga. Cliente com 1 parcela não vê a opção de escolher.
- NÃO conferido: aparelho real e iPhone; perfil de caixa (a matriz de papéis automática passou, mas não abri a tela como caixa); a lista principal do Crediário ainda mostrava "Venda · Parcela n de m" sem o código #XXX (corrigido depois, ver a seção "Lista principal com o código" no fim).

## Correção dos dados da Érika em produção (APLICADA em 11/12/2026, 10:59, a pedido do Victor)

Resultado lido do banco depois (sessão nova, só leitura): parcelas 14, 15 (#32F) e 52, 53 (#349) pagas; 16 parcial com R$ 0,06 pago e R$ 49,91 em aberto; 17 em aberto de novo. Recebimentos antigos 50 a 53 ficaram inativos; novos 59 a 63 (PIX, dia 10/12, "Alice Borges"). Soma ativa do PIX de 10/12 da cliente: R$ 156,56 (igual a antes). A Érika deve R$ 234,82 antes e depois. Histórico: `RECEIVABLE_REALLOCATED` id 1987 (autor Victor). Nenhuma parcela de outra cliente foi mexida no período. Guarda LIVRE (0 pessoas conectadas) conferida logo antes. Cópia das linhas de antes: `backup_prod_erika_antes.json` no scratchpad da sessão (não durável); os valores de antes estão abaixo na seção de reverter.

(Texto do plano, como foi planejado e validado no ensaio:)

Script de uso único (fora do repositório, no scratchpad da sessão): `corrige_reabate_por_parcela.py`, mesmo padrão do `corrige_pix_para_crediario.py`: modos `conferir` / `ensaio` (grava e desfaz) / `aplicar`, uma transação, recusa se qualquer trava falhar (admin ativo, recebimentos ativos da cliente e da forma/dia, parcelas da cliente e não canceladas, soma a desfazer = soma nova = total, valor novo cabe no que falta), confere que o total recebido ativo do dia não mudou e grava `RECEIVABLE_REALLOCATED` no histórico.

Testado em banco descartável: conferir, 12 recusas (total errado, novos não somam, parcela de outra cliente, cancelada, passa do que falta, parcela repetida, valor zero, forma errada, dia errado, vendedor, recebimento repetido, outra loja), ensaio com rollback, aplicar, repetir (recusado, sem duplicar), leitura direta do banco.

Em produção só rodei `conferir` e `ensaio` (rollback, estado igual ao de antes), com a guarda LIVRE e cópia das linhas da Érika. Plano que o ensaio validou:

```
python - --tenant 2 --customer 16 --user-id 4 --undo 50,51,52,53 --new 14:49.91,15:49.97,52:28.31,53:28.31,16:0.06 --method pix --on 2026-12-10 --total 156.56 --modo aplicar
```

Resultado esperado: parcelas 14, 15, 52 e 53 pagas; 16 parcial com R$ 0,06 (sobra de centavos: a 14 já tinha R$ 0,06 de 29/11, então "2 x 49,97" fecha R$ 99,94 e os R$ 0,06 caem na 16); 17 volta a ficar em aberto; soma ativa do PIX de 10/12 continua R$ 156,56. Para reverter: reativar os recebimentos 50 a 53, desativar os novos e voltar `received_amount` e `status` das parcelas pelos valores de antes (14: 49,97 paid; 15: 49,97 paid; 16: 49,97 paid; 17: 6,71 partial; 52 e 53: 0 open).

Status: aplicado em 11/12/2026 (ver acima). Código publicado na `main` em seguida (commit `9d21060f`, deploys do servidor e do app web com sucesso, API 200, rota nova 401 sem login).

## Lista principal com o código (11/12/2026, pedido do Victor)

Pedido: "mostra o código #XXX na lista principal do Crediário". A tela tinha uma função local `label` que escrevia "Venda · Parcela n de m" e o painel de escolher usava `parcelName` (de `utils/fiadoPick.ts`, com o código). Apaguei a função local e a tela inteira usa `parcelName`: linha da lista, título de "Mudar vencimento" e de "Recebimentos". Uma regra só para o nome da parcela. Arquivo: `mobile/app/finance/receivables.tsx` (só front; o servidor já devolvia `sale_number`).

Regra do nome: compra no crediário mostra `#BC2 · Parcela 1 de 3` (ou `#693 · Parcela única`); lançamento antigo (sem compra) continua com a observação ou "Crediário anterior ao app" (ex.: `caderno de outubro · Parcela 1 de 2`).

Prova (app real no navegador do painel, API 8002 e web 8082 próprias, banco de teste, usuário de teste descartável): cliente com #BC2 (3 x 100,00) e #02B (2 x 50,00): lista em 390 px com print, "Mudar vencimento" mostra "Marcia Teste Lista · #BC2 · Parcela 1 de 3", "Recebimentos" idem depois de receber R$ 10,00 digitado (continua indo para a parcela mais antiga), e os lançamentos antigos seguem com o nome de antes. 1280 px: texto da página inteira lido, sem rolagem lateral (largura da página = largura da janela), console só com o 401 do carregamento da tela de login. `npx tsc --noEmit` 0 erros; `npm test` EXIT=0, `ℹ fail 0`.
NÃO conferido: aparelho real e iPhone; perfil de caixa. Publicado na `main` (commit `9b6aa502`); App Web e EAS Update com sucesso.

## Receber por parcela ou por compra, sem o total da cliente (11/12/2026, pedido do Victor)

Crítica do Victor (print do painel "Receber crediário" com R$ 545,00 já digitado): "essa parte deveria ser recebimento por parcela ou por contrato, não o total, pode ser que o cliente não pague tudo no momento, negocie dentre outros motivos".

O que mudou (só front; o servidor já aceitava valor por parcela em `allocations`):
- O painel NUNCA abre com o total da cliente. Abre sem nada marcado, agrupado por compra (#681, #6FE...), cada compra com "N parcelas em aberto · falta R$ x" e "Marcar todas" / "Desmarcar todas" (recebimento por contrato).
- Marcando uma parcela aparece o campo "Quanto ela pagou desta parcela", com o que falta já preenchido e editável (pagou só uma parte ou negociou). Menor que o que falta: "Vai continuar faltando R$ x desta parcela." Vazio, zero ou acima do que falta: erro em vermelho e "Confirmar recebimento" desabilitado.
- Entrada por parcela: cada parcela da lista ganhou "Receber esta parcela" (abre o painel com ela já marcada). O "Receber" da cliente abre o mesmo painel sem nada marcado.
- Saiu da tela o modo "digitar um valor e abater das mais antigas" (era ele que abria com o total). O servidor continua aceitando esse modo (`POST /receivables/receive` sem `allocations`); só a tela não usa mais. Se o Victor quiser, volta como atalho secundário.
- Regras puras em `mobile/utils/fiadoPick.ts` (`groupByContract`, `pickValue`, `pickProblem`, `hasPickProblem`, `toggleContract`, valor por parcela em centavos); 14 testes em `mobile/scripts/test-fiado-pick.mts`. Ficha de ajuda do Crediário reescrita (`constants/help/dinheiro.ts`, 44 palavras, limite do teste 45).

Prova: tsc 0 erros; `npm test` EXIT=0, `ℹ fail 0` (a primeira rodada falhou só por frase de ajuda com 54 palavras; encurtada). App real no navegador do painel, 375 e 1280 px, ambiente de teste com a "Carla Teste Vencidos" (3 compras vencidas: #681 3 x 70,00, #6FE 2 x 120,00, #1C3 R$ 95,00): abre sem total, grupos por compra, "Marcar todas", valor 25,00 numa parcela de 70,00 ("Vai continuar faltando R$ 45,00"), 130,00 numa de 120,00 dá erro e desabilita o botão, total sempre = soma dos campos, sem rolagem lateral em 1280. Confirmar, numa CÓPIA do banco (o ambiente do Victor ficou intacto, 0 recebimentos, R$ 545,00 a receber): "Receber esta parcela" na #681 parcela 1 com R$ 25,00 + "Marcar todas" da #6FE = R$ 265,00; banco lido direto: parcela 1 `partial` 25,00 (falta 45,00), #6FE parcelas 4 e 5 `paid`, 3 recebimentos PIX (25, 120, 120), histórico `RECEIVABLE_RECEIVED` com as `allocations`, "A receber" 545 para 280.
NÃO conferido: aparelho real e iPhone; perfil de caixa; mais de 30 parcelas marcadas de uma vez (o servidor recusa com aviso). Código ainda NÃO publicado (aguarda o OK do Victor).
