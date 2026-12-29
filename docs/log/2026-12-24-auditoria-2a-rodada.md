# 24/12/2026: auditoria completa, segunda rodada

Pedido do Victor: "continue a auditoria completa". A primeira rodada olhou telas com login de administrador. Esta grava os fluxos
até o fim e confere dinheiro e estoque, e entra com caixa, vendedor e gerente.
Situação: Victor mandou publicar em 29/12/2026. App e servidor; nada muda no banco.

## Erros da primeira rodada corrigidos agora

| Erro | Causa | Correção |
|---|---|---|
| Relatório mensal em prejuízo: "Lucro do mês R$ 0,00" e porcentagens erradas | a porcentagem era sobre a soma das fatias, e o lucro negativo virava zero | base é o faturamento; a linha vira "Prejuízo do mês" com o valor (`utils/monthBar.ts`) |
| Despesa sem categoria sumia de "Para onde foram os gastos" (Resultado, mensal e PDF) | `sum_by_category` partia das categorias | parte da despesa: "Sem categoria" e categoria desativada aparecem, e a soma das linhas é o total |
| Despesas: com "Da loja", o topo mostrava só as sem categoria | o grupo sem categoria tem id nulo e casava com "nenhuma escolhida" | só procura categoria quando há uma escolhida |
| Peça em condicional contada como "saiu por baixa, perda ou ajuste" | a conta não descontava o que está com a cliente | linha própria "com clientes, em condicional" (`with_customer`) no Início, no mensal e no PDF |
| Extrato de uma conta só: "disponível (gaveta e bancos) R$ 0,00" | a frase separa dois tipos de conta e só havia um | aparece só na visão de todas as contas |
| Fila de etiquetas: "estoque N" era a quantidade da fila | o servidor não mandava o estoque | `/labels/queue` manda `stock`, somado das entradas |
| Registrar perda depois das 21h vinha com a data de amanhã | `toISOString()` usa UTC | `dateToIso` |
| "Esqueci minha senha" prometia senha temporária | o servidor não manda nada | a tela diz quem troca a senha: o administrador, em Equipe, ou o suporte |
| Motivo do erro dado pelo servidor sumia (equipe, categorias, fotos, impressora, chave PIX) | `services/api.ts` entrega o erro sem `response`; as telas liam `error.response.data.detail` | `parseApiError(error)` e `errorStatus(error)` em 28 arquivos, com trava no `npm test` |

O último item também atingia `error.response.status`, sempre vazio: finalizar a Conferência com contagem nova de outra pessoa não
atualizava a tela, e bipar código inexistente dizia "verifique sua conexão".

## Erros médios da primeira rodada corrigidos junto

| Tela | O que acontecia | Agora |
|---|---|---|
| Produto e fornecedor | "Última compra" mostrava o dia anterior (fuso) | `formatDate`, dia certo |
| Produto que não existe | "Carregando produto..." para sempre | diz que não abriu, com "Tentar de novo" e voltar |
| Produtos no computador | a 1024 o preço ficava escondido e o título saía "CÓ..." | abaixo de 1100 some Categoria e abaixo de 1180 some Variações (as duas estão na ficha) |
| Registrar perda | custo "1.234,56" virava "R$ NaN" | mesma máscara de dinheiro do resto do app |
| Cadastro de cliente | aceitava nascimento em 2090 e CPF 111.111.111-11 | confere os dígitos e a data; na edição, só o campo que a pessoa mexeu |
| Clientes | "Inativos" sempre 0 (o servidor só devolve ativas) e busca vazia com total trocado | sem o filtro de situação; na busca, "2 de 40 clientes" |
| Estoque | aviso "menos de 3 unidades", mas a conta usa o mínimo de cada produto | "com estoque no mínimo ou abaixo dele" |
| Caixa e Contas | prometia aprovação de outro administrador em loja com um só | diz que, com um administrador só, vale na hora |
| Fornecedores | "Novo fornecedor" abria a lista de escolha e aceitava nome repetido | abre no cadastro e recusa nome igual |
| Entradas | código longo escondia o selo Online ou Local | o código quebra e o selo fica |
| Condicional | saída "agora" nascia "Não saiu na hora"; volta antes da ida mostrava prazo negativo | 30 minutos de folga; aviso de data no lugar do prazo |
| Link aberto sem estar logado | "Ops! Algo deu errado" em 4 de 5 telas: as abas navegavam antes de o app montar | espera o app (`useNavReady`) e vai para o login |
| Nova categoria | nome vazio abria dois erros | só o motivo embaixo do campo |
| Histórico de alterações | "registrou em as etiquetas", dinheiro sem R$, campos em inglês | frase própria por operação, rótulos traduzidos e sem dado interno do servidor |

## Venda gravada até o fim (troca, vale, pontos, crediário)

Regra única em `backend/app/services/refund_split.py`: Vale-compras e pontos não são dinheiro, então nunca saem em dinheiro. Na troca,
pagam a peça nova primeiro.

| O que acontecia | Agora |
|---|---|
| Troca de venda paga com pontos devolvia os pontos E usava o valor deles como crédito: a cliente ficava com o dobro | o valor em pontos paga a peça nova; só volta o que sobrar, em pontos |
| Troca de venda paga com vale por peça mais barata tirava dinheiro da gaveta | nada sai em dinheiro; a tela avisa quanto do vale se perde |
| Troca sem diferença aparecia inteira como "Dinheiro" nas formas de pagamento | "Peça devolvida na troca", à parte do dinheiro |
| Devolução de venda com dois meios tirava tudo da gaveta | cada parte volta pelo meio em que entrou |
| Conferência do caixa não somava o crediário recebido em dinheiro | soma, e a conta fecha com o esperado |
| "2 métodos" com crediário não pedia parcelas nem vencimento | pede, só para a parte do crediário |
| Comprovante continuava sem o nome depois de "Atribuir cliente" | o comprovante é refeito na hora |

## Papéis (caixa, vendedor, gerente)

Causa comum: o servidor recusava, mas o app mostrava o botão e a tela. Agora há um mapa só de telas por papel
(`mobile/utils/routeAccess.ts`), usado pelo menu, pela barra lateral, pelos atalhos e pela própria tela (`RoleGate`): quem abre um
link que não é do seu acesso vê "Esta tela não é do seu acesso" e quem pode abrir. O 403 do servidor também diz quem pode.

Dois furos do servidor fechados: vendedor lia o custo por `/products/{id}/suppliers`, `fifo-costs` e `grouped-debug`; e desativava
cliente pelo PUT, que o DELETE já negava.

Gerente em tela de gasto: a lista de contas é só do administrador, então a tela ficava com o campo quebrado. Agora explica quem escolhe
a conta (`useFinanceAccounts`).

**Vazamento fechado no servidor:** o Financeiro é só do administrador, mas o Relatório mensal, que o gerente abre, trazia na tela e no PDF
o nome e o saldo de cada conta, o que entrou e saiu, o total que a loja deve e a previsão. Agora `monthly_report_service.build` manda
`admin_only` no lugar desses valores para quem não é administrador, e a tela e o PDF não mostram as seções. O resultado do mês é igual para os dois.

Varredura de botão para tela fechada, papel por papel, com trava no `npm test` (`test-route-access.mts`, caixa, vendedor e gerente):

| Papel | O que aparecia e não podia | Agora |
|---|---|---|
| Caixa e vendedor | no produto: "Permissão negada", fornecedor, "Gerenciar fotos", chave de publicar no site, setinha sem destino | só o que cada um usa; o estoque vem do próprio produto |
| Caixa | lápis do cliente, "Etiqueta" na consulta | não aparece |
| Vendedor | lixeira do cliente, "Ver entradas" na fila, "+ Adicionar" impressora, criar e apagar etiquetas e respostas do WhatsApp | não aparece; a tela diz quem muda |
| Vendedor | condicional: marcar peça com defeito ou perdida era recusado | frase "Peça ao gerente para registrar antes de finalizar" |
| Gerente | "Excluir fornecedor", "Ver o dinheiro das contas", "Lançar como retirada", "Ver pedidos", abrir e reativar pessoa da equipe | não aparece; na retirada de sócio a tela manda pedir ao administrador |
| Todos | tela de teste de notificações abria pelo endereço | só administrador |

## Financeiro gravado até o fim

| O que acontecia | Causa | Agora |
|---|---|---|
| Janela do motivo abria escondida atrás da folha, e o botão ficava em "Processando" | no navegador, a janela ganha lugar na página quando é montada, não quando abre: a da raiz do app nascia por baixo | montada só enquanto aberta (`useMountedWhileOpen`, em `BottomSheet` e `WebDialogLayer`) |
| Fechamento do mês: começo + entrou - saiu não dava o "deveria ter", e o relatório dizia "a conta não bate" | vendas pagas com pontos e vale entravam em "Entrou" sem cair em conta nenhuma | só entra a forma que cai numa conta; o resto vira "não entra dinheiro", à parte |
| Extrato de um banco mostrava o crediário e as vendas da loja inteira | os dois blocos ignoravam o filtro | só no extrato de todas as contas |
| "Pedir a correção" com um administrador só, mas valia na hora | a tela não sabia se há outro para aprovar | o servidor informa (`others`) e a tela diz o que vai acontecer |
| Despesa com data anterior ao começo do Financeiro dizia "sai de Banco X", sem mudar o saldo | o saldo de partida já veio sem esse dinheiro | a tela explica e o rodapé diz "sem mexer no saldo" |
| "1 conta(s) a pagar vencida(s)" no relatório do mês e nos PDFs | texto fixo | `app/core/plural.py` |

## Outros

- Histórico: o resumo somava só a página carregada. Agora vem do servidor, do período inteiro, com "Ver mais (X de Y)".
- Nova despesa, Editar despesa e Registrar perda: o botão "Cancelar" tinha largura 0 na web, no celular e no computador. Causa: `flex: 0`,
  que na web vira base 0%. Corrigido e com trava no `npm test`; varredura de 109 telas em 390 e 1280 px não achou outro caso.
- Relatório mensal: dizia "a loja fechou o mês no prejuízo" com o mês em andamento, misturava avisos de agir e de olhar, e mostrava
  "0% das vendas" ao lado de um valor. Agora "Até agora o mês está no prejuízo de R$ X", o que pede ação vem primeiro e "menos de 1%".
- Campo apagado não gravava (categoria, slogan da loja, marca, cor e descrição do produto, observação da entrada, conta, look, desconto por
  pagamento, descrição de transferência): a tela mandava `undefined`, que o servidor entende como "não mexer". Agora manda nulo.
- Trocar a foto do produto deixava a antiga junto; agora a trocada sai.
- Entrada: a conta do lote mostrava dois lucros previstos e não dizia para onde foram as peças que saíram sem venda.
- Devoluções ao fornecedor: a lista não dizia qual peça era. Agora traz peça, cor, tamanho, código, fornecedor, entrada e datas.
- Receber compra: o motivo do botão apagado ficava fora da tela, e o rateio do frete ignorava as peças que já estavam na entrada.
- Criar loja: resposta atrasada do CEP apagava o que a pessoa já tinha digitado.
- Nome com sigla ("PMG", "P&B") virava "Pmg" ao salvar (`utils/titleCase.ts`).
- Exportar e anonimizar cliente: o histórico de alterações guardava os dados que deviam sumir (`audit_privacy.py`).
- Implantação do Financeiro já feita: a tela deixava preencher os quatro passos e só recusava no fim. Agora avisa ao abrir.
- Fornecedores no celular: a aba atual ficava fora da tela; agora rola até ela (`showX` no `HScroll`).
- Editar produto: com campo errado, "Salvar" não dizia nada perto do botão; agora lista o que corrigir.
- Primeiro acesso: o convite de notificações abria por cima do tutorial; agora espera a próxima abertura.
- Pontos de fidelidade: "1.500" digitado no ajuste, no mínimo para usar ou no pagamento virava 1,5 (o ponto do milhar era lido como
  decimal). Leitura única em `parseNumberBr`, escrita única em `formatPoints`; saldo quebrado (314,99) não aparece mais arredondado.
- "Vale em desconto" (cliente) e "Prejuízo em custo" (baixas) quebravam o valor no meio no celular: agora encolhem e ficam numa linha.
- Margem da variação em Editar produto: "76.2%" virou "76,2% de margem".
- Registrar prejuízo: aceitava 999 peças com 5 em estoque sem dizer nada. Agora avisa quanto o app mostra; não trava.

## Prova

- Servidor: 3 testes novos (gastos por categoria, condicional na saúde do estoque, estoque na fila), que falham no código antigo.
- Venda: `test_troca_vale_pontos.py`, 7 dos 8 falham no código antigo. Papéis: `test_papeis_rotas_de_custo.py`.
- Financeiro: `test_fechamento_sem_dinheiro.py`, os 3 falham no código antigo.
- As pastas `tests/audit` (livro de contas à parte) seguem verdes.
- Relatório mensal do gerente: `test_papeis_rotas_de_custo.py`; no código publicado a resposta trazia Gaveta, Maquininha, os bancos e o total a pagar.
- `test_produtos_ordem_estoque.py` estava publicado quebrado desde 21/12: esperava A a Z, mas a lista passou a vir do mais novo para o mais
  antigo a pedido do Victor (`a7980fb6`). Atualizado para a regra de hoje.
- Servidor completo, com o código final: 1.278 testes ok, 6 pulados, nenhuma falha; `tests/audit`: 200 ok, 1 pulado e 10 falhas esperadas.
- Telas por papel: 105 telas com caixa, vendedor e gerente, sem 403 e sem quebra.
- Queda do navegador de teste ("Target crashed", `0xc0000005` no Edge 159 e `0x8f` no Chromium): **causa não encontrada**. O que se sabe:
  aconteceu com o roteiro que estica a janela a 2000 px e captura a imagem (Edge, 8 vezes, só na versão nova; a publicada passou 2 de 2) e
  com a bateria de testes do servidor rodando junto (os dois navegadores). Sem captura e sem a bateria, a volta de 109 telas passou 2 vezes
  na versão nova e 2 na publicada, e a memória da página ficou estável em 200 a 250 MB nas duas.
- App: `tsc` em 0 e `npm test` verde (89 verificações). Novos: `test-route-access.mts`, `test-month-bar.mts` (com a trava do erro sem motivo) e `test-person-data.mts`; casos novos em
  `test-audit-text.mts` e `test-conditional-view.mts`.
