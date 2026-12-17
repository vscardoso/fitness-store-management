# Guarda de publicação: app aberto e parado não segura mais, e a mensagem diz quem está usando (17/12/2026)

## O que aconteceu
Ao publicar o filtro de período, Deploy VPS e Deploy App Web ficaram de 17:37 a 17:57 no passo da guarda, com "OCUPADO: 1 pessoa(s) usando o app" (e, no fim, uma "gravação" `POST /notifications/web-push/subscribe`). Victor perguntou quem era e se consulta pode furar a guarda. Era o celular dele (Pixel 10, admin da W.A), parado numa tela.

## Causa (provada no log do nginx, só leitura)
- O app aberto chama `GET /whatsapp/unread-count` sozinho a cada 30 s (25 chamadas em 15 min sem ninguém tocar em nada) e `/notifications/inbox/unread-count` a cada 60 s. Cada chamada reiniciava a janela de 2 min: um app aberto nunca ficava em silêncio, ao contrário do que a guarda dizia no próprio texto.
- Às 17:55:12 a tela recarregou (15 leituras no mesmo segundo, `web-push/key` e `POST web-push/subscribe`). O `POST` foi contado como gravação.
- 149 s depois, sem nenhuma chamada, a guarda liberou e os deploys terminaram às 17:58. A guarda antiga teria dado "Adiado" às 18:02 (25 min de espera).

## O que mudou (`deploy/guarda_publicacao.py`)
- **Chamadas automáticas ignoradas** (não contam como "usando o app" nem como gravação): `/api/v1/whatsapp/unread-count`, `/api/v1/notifications/inbox/unread-count`, `/api/v1/notifications/web-push/`. Qualquer outra chamada continua contando, inclusive só leitura (continua valendo a regra da guarda: gente usando o app segura no modo estrito, e gravação segura sempre). Não relaxei nada além do app parado.
- **Detalhes na mensagem**: "Quem: #a3f1 Pixel 10 (Android 16), Edge: 15 leituras, 0 gravações, última há 5s (GET /api/v1/dashboard/stats)." Lista até 5 pessoas e resume o resto ("e mais 2"). Quando há app aberto e parado, avisa: "Ignorado: 1 aparelho com o app aberto e parado (só chamadas automáticas)." O OPTIONS (pré-verificação do navegador) não conta como leitura nem como última chamada.
- **IP mascarado** (`#abcd`, 4 letras de um hash) porque o repositório e os logs do Actions são públicos. `--ip-completo` mostra o IP inteiro e serve só para olhar no terminal (`--status --ip-completo`). O nginx não registra o usuário, então "quem" é aparelho e IP, não nome. Para saber a pessoa dá para cruzar com a tabela `web_push_subscriptions` (user_agent e horário), foi o que fiz à mão hoje.

## Provas
- `backend/tests/test_guarda_publicacao.py`: 18 passaram (os 8 antigos intactos e 10 novos: app parado não segura nos dois modos e não é gravação; app parado mais uma consulta de verdade continua segurando e mostra aparelho, leituras, última chamada e IP mascarado; `--ip-completo`; gravação continua segurando nos dois modos; lista de 5 + "e mais"; 6 formatos de user-agent). A idade da última chamada é conferida por padrão de texto (`\d+s`), não por segundo exato, para o teste não oscilar.
- Repetição do momento real com o log de produção copiado (só leitura), guarda antiga contra a nova, mesmo instante: 17:45 e 17:50 (só chamadas automáticas) antiga OCUPADO, nova LIVRE; 17:55:15 (tela recarregando) antiga "1 gravação" por causa do `POST web-push/subscribe`, nova "1 pessoa usando" com 15 leituras e 0 gravações; 17:56:52 (100 s depois) nova ainda OCUPADO (a tela carregou há menos de 2 min); 17:57:32 as duas LIVRE. A cópia do log (tem IPs de terceiros) foi apagada.
- O script novo rodou no VPS (Python 3.10.12) em `--status --ip-completo` contra o log real: `LIVRE`, exit 0.

## Pendente
- Publicar: o push de `deploy/**` dispara só o Deploy VPS (reinício do backend, passando pela própria guarda; o workflow baixa a guarda de `origin/main`, então a nova já vale nele). Deploy App Web não dispara (só `mobile/**`).
- Não verificado: comportamento no Actions de verdade (só passa a valer depois do push).
- Outros polls que o app faz com uma tela específica aberta (caixa 15 s, fila de etiquetas, aprovações, conversa do WhatsApp) NÃO foram ignorados: quem está nessa tela está usando o app, então contam.
