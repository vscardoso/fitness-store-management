# 10/12/2026 (PC): Crediário, mudar o vencimento de uma parcela

## O que o Victor pediu
"O crediário deve ter como editar a data de vencimento. Pode ser que eu tenha negociado com a cliente."

## Decisões
- Uma parcela por vez. As outras parcelas da mesma venda não se deslocam: cada uma é negociada sozinha.
- Só parcela em aberto ou parcial. Paga e cancelada não mudam (não há o que cobrar).
- Só gerente ou admin, a mesma regra de cancelar lançamento e desfazer recebimento: mexer em vencimento esconde cobrança.
- Valor, recebimentos e abatimentos não mudam. Só a data.
- Data passada é aceita (corrigir um lançamento errado, a parcela volta a ser vencida). Mais de 2 anos à frente é recusado (erro de digitação do ano). Mesma data da parcela é recusada, para não gerar registro à toa.
- Sem campo de motivo: o Histórico de alterações já guarda quem mudou, o dia de antes e o de depois.

## O que mudou
### Servidor
- `PATCH /api/v1/receivables/{id}/due-date` com `{"due_date": "AAAA-MM-DD"}` (`receivable_service.change_due_date`). Trava a linha, confere a loja, grava uma vez e faz rollback em erro.
- Permissão: cai na regra `ANY /receivables` = gerente (`core/permissions.py`, só o comentário mudou).
- Histórico: `RECEIVABLE_DUE_DATE_CHANGED` na tabela de rotas do `audit_trail.py`, com o antes e o depois da linha da parcela.

### App
- Em cada parcela em aberto, o gerente vê "Mudar vencimento". Abre a folha "Mudar vencimento" com o vencimento atual, o campo "Novo vencimento" e o botão "Salvar vencimento" (desligado enquanto a data é a mesma).
- `utils/auditText.ts`: frase "mudou o vencimento de uma parcela do crediário de DD/MM/AAAA para DD/MM/AAAA".
- Ficha de ajuda do Crediário (`constants/help/dinheiro.ts`) com o passo novo.

## Testes
- Novo `backend/tests/test_fiado_vencimento.py` (6 testes): muda só a data e deixa um registro com antes e depois; vencida deixa de ser vencida e volta se a data for passada; parcial mantém o recebido; recusas (mesma data, inválida, vazia, mais de 2 anos, inexistente) sem registro; paga e cancelada não mudam; caixa e vendedor levam 403.
- `test_matriz_papeis.py` ganhou a rota (gerente) e `test_isolamento_lojas.py` o ataque de outra loja.
- `test-audit-text.mts`: frase e detalhes do registro novo.

## Verificação no app real (navegador interno, API e app próprios em 8002 e 8082, banco descartável)
- Admin: a parcela vencida (06/12, R$ 120,00) mostra "Mudar vencimento". Abre a folha com "Vencimento atual: 06/12/2026", campo "Novo vencimento" já preenchido e "Salvar vencimento" desligado enquanto a data é a mesma.
- Mudei para 18/12: `PATCH /receivables/18/due-date` 200; a parcela passou para "Vence dia 18/12 · em 8 dias", sumiram o selo "Tem parcela vencida" e a faixa "Cobrar agora", o total continuou R$ 200,00.
- 18/12/2029: a folha ficou aberta e mostrou "Novo vencimento: no máximo 2 anos a partir de hoje."; a parcela não mudou. Corrigi para 28/12 e salvou.
- Histórico de alterações: exatamente 2 registros novos ("mudou o vencimento de uma parcela do crediário de 06/12/2026 para 18/12/2026" e "de 20/12/2026 para 28/12/2026"); a tentativa recusada não deixou registro.
- Parcela paga: só "Ver recebimentos", sem "Mudar vencimento". Parcela parcial (R$ 30 de R$ 80): tem os dois, e o "Falta R$ 50,00" continua certo.
- Vendedor: não vê "Mudar vencimento".
- Celular (375 px): lista e folha sem corte, o subtítulo da folha quebra em duas linhas.
- `npx tsc --noEmit` 0 erros; `npm test` exit 0 (inclui o teste novo do histórico e a regra de 6 passos da ficha de ajuda).
- Não conferido: aparelho real, iPhone, o seletor de data do celular (no navegador o campo é o `<input type="date">` nativo), e o ambiente de teste do Victor.

## Armadilha achada nos testes do servidor no Windows
Entre 21h e meia-noite no Brasil, `date.today()` do Windows já é o dia seguinte (o relógio da máquina está em UTC), e vários testes antigos falham com "não pode ser no futuro". `TZ=America/Sao_Paulo` não vale no Windows: usar `TZ=BRT3`. Com isso, 101 passaram e 8 esperados-a-falhar, 0 falhas.
