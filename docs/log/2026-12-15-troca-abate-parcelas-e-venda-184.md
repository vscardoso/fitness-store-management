# Troca em venda no crediário abate as parcelas + ajuste das parcelas da venda #184 (15/12/2026)

Pedido do Victor, a partir da cliente Fernanda UTI neo (loja 2): "não entendi as trocas" → "veja o que ficou confuso e proponha melhorias" → "Confere e faça tudo, preciso que a venda 184 fique 20/12 99,90 e 79,90 10/01".

## O que estava confuso (lido em produção, só leitura)
Venda #302 (R$ 199,80, 4 x R$ 49,95 no crediário) trocada no mesmo dia: voltou o short (R$ 99,90), a cliente levou blusa + conjunto (R$ 239,80, venda #B74). O valor devolvido virou crédito na venda da troca e as parcelas da #302 não mudaram. A conta total fechava (ela devia R$ 519,50 = peças que ficaram com ela), mas cada tela mostrava um pedaço:
- #302 dizia "falta receber R$ 199,80" e o comprovante dizia "Ficou da venda R$ 99,90";
- #B74 mostrava total R$ 239,80 e pagamento R$ 139,90, com os R$ 99,90 escondidos num bloco recolhido;
- o bloco "Diferença" não mostrava a conta; a lista de vendas não dizia que a venda veio de uma troca.
Das 4 trocas de loja 2 em vendas com crediário (devoluções 2, 9, 17, 18), todas com `receivable_abated = 0`.

## Regra nova (servidor)
Troca em venda no crediário faz o mesmo que a devolução comum: o valor que voltou abate PRIMEIRO as parcelas em aberto da venda original (da última para a primeira, teto = o que ainda falta receber). Só o que sobrar é crédito nas peças novas.
- `net_amount` da troca = `peças novas − (devolvido − abatido)` = o que a cliente paga agora pelas peças novas (ou o que a loja devolve, se negativo). Sem abatimento a conta é idêntica à antiga, então caixa, finanças e `money_ledger` (que só leem `net_amount` e `settlement_method` nas trocas) continuam certos.
- A venda da troca passa a ter pagamento e parcela iguais ao total dela (a conta fecha na própria tela).
- Caso Fernanda pela regra nova: #302 abatida em R$ 99,90 (faltam R$ 99,90), #B74 no crediário com R$ 239,80, total devido R$ 339,70 + o que ela já tinha pago.
- Troca mais barata em venda com crediário em aberto deixa de ser recusada em loja que não devolve dinheiro (o devolvido abate as parcelas, nenhum dinheiro sai). Nunca ocorreu em produção.
- Elegibilidade devolve `receivable_outstanding` (quanto falta receber da venda) para a tela mostrar a mesma conta.
Arquivos: `return_service.py` (`process_return`, `_create_exchange_sale(credit_abated)`, `check_eligibility`), `receivable_service.py` (`outstanding_for_sale`), `return_schema.py`, `sale_receipt_service.py` (linha "Abatido das parcelas desta venda", rótulo "Peças novas no crediário"/"Peças novas pagas", parcela toda abatida sai da lista de vencimentos e parcela parcialmente abatida mostra o que sobrou).

## Telas
- Janela de troca: linha "Abate das parcelas desta venda" (e "Crédito que sobrou para as peças novas" só quando sobra), mesma conta do servidor (`utils/exchangeView.ts`, `previewExchange`); dicas da escolha da peça nova usam o crédito que sobra (`creditUnitValue` em `ReplacementPicker`), então numa venda no crediário aberto a Camiseta de R$ 59,90 diz "R$ 59,90 a pagar" e não "você devolve R$ 80,00". Textos de confirmação e de sucesso atualizados.
- Detalhe da venda: bloco da troca com "Abatido das parcelas desta venda", "Menos o crédito do que voltou" (só se a conta fecha no centavo) e o resultado; venda criada por troca mostra "Crédito do que voltou" em Pagamento (pagamento + crédito = total); venda original com troca ANTIGA mostra "Dentro disso, R$ x é da peça trocada: já foi usado como crédito na venda da troca".
- Lista de vendas (celular e tabela do notebook): selo "Troca da #302".
- Histórico: frase própria para `RECEIVABLE_INSTALLMENTS_CHANGED` (antes cairia em "fez uma ação no sistema").
- Ficha de ajuda "Detalhe da venda" (parte Devoluções).
Troca antiga já gravada (devoluções 9 e 17 em produção) NÃO foi alterada; só as telas explicam. Corrigir dado antigo seria outra operação com ordem escrita dele.

## Venda #184 em produção (feito, a pedido, como admin)
Fernanda, venda #184 (id 154, VENDA-20261207111729928-184, R$ 179,80 em 2 parcelas de R$ 89,90): ficou parcela 1 = R$ 99,90 vence 20/12/2026, parcela 2 = R$ 79,90 vence 10/01/2027 (ano 2027 inferido do pedido).
- O app só muda vencimento (gerente ou admin, já existia); valor de parcela não tem tela, então foi por script conferido (`ajusta_parcelas_venda.py`, no scratchpad da sessão, modelo para correções futuras): modos conferir / ensaio (rollback) / aplicar, 13 recusas testadas em banco descartável (sufixo errado, cliente, soma diferente do total, parcela já recebida, venda PIX, data no passado, usuário inexistente, outra loja, datas fora de ordem, valor zero...), nada gravado em nenhuma recusa, segunda aplicação recusada.
- Produção: guarda LIVRE antes de cada passo, backup das linhas (`backup_prod_venda154_antes.json`), conferir OK, ensaio com rollback (confirmado por leitura: parcelas 70/71 ainda R$ 89,90 e 0 auditorias), aplicar (commit 21:39:27).
- Depois: parcela 70 = R$ 99,90 em 2026-12-20 aberta; parcela 71 = R$ 79,90 em 2027-01-10 aberta; total da venda R$ 179,80; pagamento R$ 179,80 no crediário com 2 parcelas; auditoria id 2112 `RECEIVABLE_INSTALLMENTS_CHANGED` (autor: Victor, admin id 4). Só as parcelas 70 e 71 mudaram.
- Fato a parte, uso normal da loja (não foi o meu script): às 21:33 a Alice recebeu R$ 339,70 em PIX da Fernanda (parcelas das vendas #302 e #B74, ficaram quitadas); portanto hoje a Fernanda deve só a #184, R$ 179,80.

## Prova
- Servidor: `tests/test_troca_crediario.py` (8 testes, livro independente calculado à mão: caso Fernanda, parcialmente pago, PIX, à vista, troca mais barata sem devolver dinheiro, crediário já pago, elegibilidade, atomicidade, PDF do comprovante). Rodado contra o código ANTIGO de `return_service.py`: 5 falham pelo motivo certo (abatimento 0, "você devolve", 400), 2 passam (à vista e já pago, que não mudam). Contra o novo: 8 passam. `test_troca.py` (16) continua passando.
- Regressão final de servidor (troca, comprovante, short_codes, crediário, caixa, finanças, extrato, auditoria de devoluções, caixa_fiado, consistência, financeiro, papéis, vendas, alembic): **353 passed, 1 skipped, 10 xfailed, 0 falhas** (6 min 26 s, rodada de 15/12 depois da correção do `-enc UTF-8`).
- Achado e corrigido: 6 testes de PDF falhavam nesta máquina também no código SEM as minhas mudanças (conferido numa cópia do HEAD): o `pdftotext` do Windows (xpdf 4.00) sai em Latin-1 e a leitura em UTF-8 do Python derrubava o texto (vinha `None`). Passei `-enc UTF-8` em `test_short_codes.py` (`_pdf_text`, `_pages`) e `test_validacao_consertos.py` (o `test_extrato_financeiro.py` já fazia assim). Agora os 38 testes desses 3 arquivos passam.
- Mobile: `tsc --noEmit` 0; `npm test` EXIT=0, `ℹ fail 0`; novos: `test-exchange-view.mts` (15), `test-sale-list-view.mts` (selo de troca), `test-audit-text.mts` (frase do ajuste de parcelas). Erro meu pego pelo teste das fichas: 5 itens em "bom saber" (limite 4) e frase com 55 palavras (limite 45); movi o texto para a parte "Devoluções" e encurtei.
- App real no navegador do painel (ambiente de teste local, banco descartável, API 8000, app 8081), loja de exemplo, clientes QA:
  - Troca 1 (notebook): 2 conjuntos de R$ 139,90 em 4 parcelas; trocar 1 por conjunto de R$ 159,90 no crediário. Resumo: devolvido 139,90, abate das parcelas 139,90, peças novas 159,90, vai para o crediário 159,90. Venda original passou a "falta receber R$ 139,90"; venda da troca "R$ 159,90, falta receber R$ 159,90". Conta independente pela API: crediário do cliente R$ 299,80 = peça que ficou 139,90 + peça nova 159,90 (parcelas 1/4 e 2/4 de R$ 69,95 abertas, 3/4 e 4/4 canceladas por abatimento).
  - Comprovante da original (texto e PDF): só 2 parcelas de R$ 69,95, "Abatido das parcelas desta venda R$ 139,90", "Peças novas no crediário R$ 159,90", "Ficou da venda R$ 139,90"; PDF lido do conteúdo (rótulo e valor na mesma linha de cada par).
  - Troca no formato antigo (banco de teste regravado para o formato antigo): original mostra o aviso da peça trocada; bloco da troca fecha (159,90 − 139,90 = 20,00); venda da troca mostra "Crediário R$ 20,00 + Crédito do que voltou R$ 139,90 = R$ 159,90".
  - Troca 2 em 390 px (peça mais barata, PIX): dica "R$ 59,90 a pagar" na escolha, resumo e confirmação corretos, sem rolagem lateral (scrollWidth = largura); crediário do cliente R$ 439,70 = 139,90 (peça que ficou da venda #580) + 139,90 (peça que ficou da venda #04B) + 159,90 (conjunto novo da troca anterior); a camiseta nova de R$ 59,90 foi paga em PIX e não entra no crediário. Conferido pela soma das parcelas abertas lidas pela API (`qa_troca_confere.py`).
  - Lista de vendas: selo "Troca da #...", no celular e na tabela do notebook.

## Depois do primeiro fechamento (15/12, noite): "a data não atualiza na tela" e "mais claro para quem usa"
Relato do Victor: recebeu parcelas, a tela precisa ficar mais clara e, ao mudar a data de uma parcela, a tela não mostra a data nova.
- Produção, só leitura (`audit_logs` da loja 2, 15/12): o servidor gravou tudo certo. Recebimentos às 21:39 (cliente 123) e 21:48 (cliente 20); mudanças de vencimento da Luzia Escola às 21:49 a 21:51 (parcelas 74 para 10/01/2027, 40, 45 e 34 para 20/12/2026), cada uma com a data pedida. As parcelas 70 e 71 da Fernanda (#184) seguem abertas, 20/12/2026 e 10/01/2027.
- NÃO consegui reproduzir a data velha no app de teste (desktop e 390 px): a lista já voltava com a data nova. Não achei causa provada; o que existe de diferente em produção é a rede mais lenta e o celular. Por isso a correção é defensiva, não "causa encontrada":
  - a data nova entra na lista no mesmo instante em que o servidor responde o PATCH, sem esperar a lista voltar (`withNewDueDate` + `setQueriesData`), e a lista fica por data (`byDueDate`);
  - a parcela que mudou fica em verde com "Mudou de 15/01/2027 para 18/12/2026" (ela pula de lugar na lista, o que parecia que sumiu ou não mudou);
  - aviso (toast) "Vencimento mudou: cliente, parcela. Era ..., agora é ... O valor continua o mesmo." e, ao receber, "Recebimento lançado: Recebido R$ x de cliente em N parcelas (forma)." (antes não aparecia nada, a parcela paga só sumia);
  - no painel "Mudar vencimento": "Vai passar de X para Y." e, enquanto a data não mudou, "Escolha a nova data para poder salvar." (explica por que o botão está apagado).
- Arquivos: `mobile/utils/fiadoNotice.ts` (novo, puro), `mobile/scripts/test-fiado-notice.mts` (novo, 8 testes, no `npm test`), `mobile/app/finance/receivables.tsx`, `mobile/constants/help/dinheiro.ts` (passo do Crediário), `mobile/package.json`.
- Prova: `tsc --noEmit` 0; `npm test` EXIT 0, `ℹ fail 0`. No app de teste: mudança de data em 390 px (#279 de 15/01/2027 para 18/12/2026: linha foi para o topo, verde, "Mudou de ...", tile "Vence em 7 dias" passou a R$ 159,90) e no notebook (#04B parcela 2 de 25/01/2027 para 22/12/2026, "em 7 dias"); recebimento de R$ 159,90 em PIX com o dia mudado para 14/12 (campo atualizou) mostrou o aviso e o total foi de R$ 439,70 para R$ 279,80.
- NÃO conferido: iPhone/PWA real (seletor de data nativo do iOS, rede lenta). Se a data velha continuar aparecendo lá, preciso de um print da tela no momento.

## NÃO conferido
- Aparelho real, iPhone, toque de verdade; só navegador do painel.
- Troca em que a loja devolve dinheiro de venda com crediário parcialmente pago (a conta está nos testes do servidor, não refeita na tela).
- Retificar as trocas antigas de produção (devoluções 9 e 17): não feito, depende de ordem escrita dele.
- Código ainda NÃO publicado: aguarda o "Publicar" do Victor (inclui também as filas de tamanho da Receber compra, de 14/12).
