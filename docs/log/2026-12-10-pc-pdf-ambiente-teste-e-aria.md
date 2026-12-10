# 10/12/2026 (PC): PDF do comprovante no ambiente de teste e foco na tela de venda

## O que o Victor viu
Console do ambiente de teste (app em `localhost:8081`, API em `127.0.0.1:8001`) ao finalizar uma venda:
1. `GET https://api.provadorfit.com.br/api/v1/public/pdf/<token>/comprovante-VENDA-....pdf` bloqueado por CORS e 404.
2. `Blocked aria-hidden on an element because its descendant retained focus` na tela `checkout`.
3. `Passing an object as the argument to 'navigate' is deprecated`.
4. Avisos do `expo-notifications` e do `useNativeDriver` (só na web), e o 401 com "Logout forçado: ficou 2 horas sem uso".

## Causa e o que mudou

### 1. PDF apontando para a produção (corrigido e provado)
- `backend/app/core/config.py` tem `PUBLIC_API_URL = "https://api.provadorfit.com.br"` como padrão. É a base dos links de PDF, foto, feed do catálogo e etiquetas (`pdf_delivery.publish_pdf`).
- O backend do ambiente de teste nunca definia `PUBLIC_API_URL`, então o link do comprovante apontava para a produção: o navegador bloqueava por CORS e a produção respondia 404 (o arquivo só existe no servidor de teste). Além disso, o token assinado do teste seguia para fora.
- Em produção o valor está certo, nada muda lá.
- Correção: `ambiente-teste.ps1` passa a definir `$env:PUBLIC_API_URL = $Api`; `docs/AMBIENTE_TESTE.md` ganhou a variável no comando manual e a explicação.

### 2. Foco dentro de tela escondida (correção defensiva, NÃO reproduzido)
- `mobile/app/checkout.tsx` chama `dismissKeyboard()` (que também tira o foco do botão na web) antes dos dois `router.replace('/checkout/success')`.
- Não consegui reproduzir o aviso aqui, nem no app sem a correção (build de controle com o `checkout.tsx` antigo) nem no com a correção: nos dois, nenhuma tela ficou com `aria-hidden` e foco dentro, medido com detector que eu validei antes (ele pega o caso forçado). Então a correção é preventiva e o aviso pode continuar aparecendo no navegador dele. Se continuar, o próximo passo é gravar o passo a passo exato dele.

### 3. `navigate` com objeto (não alterado)
- O aviso vem de `@react-navigation/bottom-tabs` 7.10.1 (`BottomTabBar.js`) chamando `CommonActions.navigate(route)` com objeto, contra `@react-navigation/routers` 7.6.5. Não há `navigate({...})` no código do app.
- Subir a versão da biblioteca vai por OTA para todos os aparelhos e o aviso é inofensivo: deixado como está.

### 4. Avisos esperados
- `expo-notifications` e `useNativeDriver`: avisos só da web, sem efeito.
- 401 + "Logout forçado ... 2 horas": é o encerramento por ociosidade funcionando.

## Verificação (app real no navegador interno, API e app próprios em 8002 e 8082)
- API com `PUBLIC_API_URL=http://127.0.0.1:8002`: `/sales/15/receipt/pdf?size=a6&link=true` devolve link começando em `http://127.0.0.1:8002/api/v1/public/pdf/`; baixar esse link com a origem do app dá 200, `%PDF`, 2472 bytes, `access-control-allow-origin` igual à origem.
- Venda real no PDV (Top Nadador Preto M, R$ 49,90, PIX), duas vezes: a tela de sucesso pediu o PDF em `127.0.0.1:8002` e recebeu 200 nas duas (`VENDA-20261210163324036-F66` e `VENDA-20261210163403263-603`). Nenhuma requisição foi para `api.provadorfit.com.br`.
- `npx tsc --noEmit`: 0 erros. `npm test`: `fail 0`.
- Não conferido: aparelho real, iPhone, e o ambiente de teste do Victor em 8001 (precisa reiniciar o backend dele com `PUBLIC_API_URL=http://127.0.0.1:8001` ou rodar `.\ambiente-teste.ps1` de novo).
