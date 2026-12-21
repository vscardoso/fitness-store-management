# 21/12/2026: site de vendas do Provador (rascunho, não publicado)

## O que o Victor pediu
Criar o site do Provador para vender o produto, copiando o que há de melhor. Em `provadorfit.com.br` não existe nada ainda:
a raiz do domínio cai numa página padrão do Registro.br (DNS não aponta para o VPS). `app.` e `api.` já apontam.

## O que foi feito (tudo local, nada commitado nem no ar)
- `site/`: página única estática (HTML, CSS e JS sem build). Peso: HTML 25 KB, CSS 17 KB, JS 3,5 KB, mais as fontes do Google.
- Referência de estrutura: página do Kyte (herói com promessa, pilares, planos, perguntas). Só o esqueleto; texto e visual são do Provador.
- Herói com demonstração do condicional em que dá para tocar em Ficou e Voltou; o total, a contagem e o botão mudam como no app.
- Seções: dores, condicional em 4 passos, estoque por tamanho e cor, vendas e crediário, "quanto sobrou este mês", equipe e custo,
  origem (W.A Fitness), perguntas, chamada final.
- Só afirma o que existe no código (lista em memória `provador-fatos-para-site-de-vendas`). Diz o que não existe: nota fiscal e maquininha integrada.
- Dados de exemplo sem marca de terceiros e marcados como "Exemplo com dados de demonstração".
- `site/assets/og.png` (imagem de compartilhamento, gerada de `site/_src/og.html`), `robots.txt`, `sitemap.xml`.
- `deploy/nginx/provador-site.conf` (bloco do nginx, ordem de DNS, nginx e certbot no cabeçalho) e `.github/workflows/deploy-site.yml`
  (confere travessão e âncoras, copia `site/` para `/var/www/provador-site`, confere o site no ar). Não mexe no app, na API nem na loja.

## Testes
- Demonstração: 4 peças somando R$ 529,60. Ficou em 3 = R$ 449,70 e voltou 1 = R$ 79,90; tudo devolvido = R$ 529,60 e "Concluir devolução";
  desmarcar volta a contagem; "Ir ao pagamento" reinicia. Conferido no navegador do painel.
- Conta do cartão do mês: 18.420,00 menos 7.368,00 menos 4.150,00 = 6.902,00 (37% de 18.420).
- PC (1280 px) e celular (390 px): sem estouro horizontal, sem erro no console, todas as requisições locais 200 ou 304, texto mínimo de 12 px.
- Conferência do workflow simulada aqui: sem travessão, todas as âncoras com destino, YAML válido.

## Não verificado
- Aparelho real (iPhone e Android) e outros navegadores além do Edge.
- O workflow e o bloco do nginx não rodaram (dependem do DNS e do servidor).
- Fontes vêm do Google Fonts (a pasta não tem as fontes). Para hospedar no próprio servidor é preciso baixar os arquivos.

## Pendências do Victor
1. DNS no Registro.br: A de `@` e de `www` para 204.168.144.151.
2. nginx e certbot no VPS (passo a passo no cabeçalho de `deploy/nginx/provador-site.conf`).
3. Preço: ainda não definido, então o site não mostra valor (Kyte cobra R$ 49,90 / 69,90 / 99,90 por mês, 7 dias grátis, em 21/12/2026).
4. OK para citar a W.A Fitness como origem do produto.
5. Termos de Uso e Privacidade: o texto do app é rascunho com razão social e CNPJ em branco; sem isso o site fica sem os links.
6. Número de WhatsApp de vendas, se quiser o botão; hoje o contato é o e-mail suporte@provadorfit.com.br.

## Rodada 2 (mesmo dia): qualquer tipo de loja, responsividade e cadastro do app

### Posicionamento
O Provador não é só moda fitness: serve qualquer loja de balcão, até suplementos. Site reescrito (herói com a tela inicial e a pergunta "quanto sobrou no mês",
estoque, vendas, dinheiro, depois o condicional como recurso de quem manda produto para experimentar). FAQ novo: "Serve para o meu tipo de loja?" e
"Controla a validade?" (resposta: ainda não, só existe o campo no backend). `BRAND.tagline` e o primeiro slide da apresentação deixaram de dizer "moda fitness".

### Cobrança
Pergunta do Victor: "tem essa cobrança?". Não tem. Só existe o registro do teste (30 dias, 3 pessoas). Sem tela de plano, sem assinatura no Mercado Pago, sem
valor, e nada bloqueia ou cobra no dia 31. O FAQ passou a dizer que os planos ainda estão sendo definidos. Decisão pendente: preço e o que acontece quando o teste acaba.

### Responsividade do site
Problemas vistos pelo Victor (~1020 px): conta do lucro quebrando no meio de um valor e botões de pagamento desiguais. Corrigido com `R$&nbsp;`, `white-space: nowrap`,
conta em partes que quebram só entre as parcelas, menos botões. Varredura automática em 18 larguras (320 a 1920) achou mais 3 problemas, todos corrigidos:
herói estourando em 320 px, botão do menu quebrando em 320, 360 e 900 px (agora "Testar grátis" abaixo de 420 px e links do menu só a partir de 1040 px).
Resultado final: 0 problemas em 18 larguras (rolagem lateral, fora da borda, valor partido, fonte menor que 12 px, botão quebrado, menu).

### Cadastro do app (`(auth)/signup`)
Diagnóstico do original: não dizia a promessa do site (30 dias, sem cartão), não mostrava que são 2 passos, pedia "confirmar senha" (atrito), mostrava a regra da senha só
depois de errar (barra "Força: Média" que não bate com a regra obrigatória), "✓ Nome válido" e "✓ Email válido" como ruído, Title Case, o erro que surgia ao sair do campo
empurrava o botão (primeiro toque perdido), telefone validado pelo tamanho do texto mascarado.
Mudanças: duas colunas a partir de 900 px (promessa à esquerda), passos "1. Seu acesso / 2. Sua loja", sem "confirmar senha" (o olho mostra a senha), checklist ao vivo
das 4 exigências (as mesmas do servidor), linha de aviso com altura reservada (o botão não se mexe), erro só depois de sair do campo ou tentar continuar, foco no primeiro
campo com erro, Enter pula de campo, celular com máscara de fixo e celular, sentence case. Etapa 2 ganhou os passos e títulos no mesmo peso.
Testes: `node scripts/test-signup-validation.mts` (10), `npm test` verde (544 linhas ok), `tsc` 0, ajuste do teto do `test-ui-standard`.
No navegador (Edge): 7 larguras do cadastro sem estouro, 14 verificações da etapa 1 (vazio, erro, máscara, olho, botão parado, avança), cadastro inteiro até a loja
(`POST /auth/signup` 201; no banco: usuário, loja e assinatura `trial` de 30 dias com 3 pessoas) e e-mail repetido recusado com mensagem clara.
Não verificado: aparelho real (iPhone e Android), Safari, teclado do celular cobrindo campo, etapa 2 redesenhada (só harmonizada), login com o mesmo visual.
- Correção após a publicação: a dica de senha do cadastro quebrava torta (1, 1, 2 por linha) entre 340 e 480 px, principalmente com as regras cumpridas em negrito. Agora a lista usa 2 colunas só quando mede 316 px ou mais (senão 1 coluna), sem negrito. Varredura nova em 23 larguras x 4 estados da tela: 0 problemas.
- Imagem de compartilhamento (`site/assets/og.png`, fonte `site/_src/og.html`) refeita com o texto genérico do novo herói.

## Rodada 3: celular obrigatório e validação a mais de celular e e-mail

Pedido do Victor: "celular não deve ser opcional" e "uma validação a mais, de email, de celular".
- Servidor (`backend/app/core/contact_validation.py`, usado em `schemas/signup.py`): celular obrigatório, só celular brasileiro (11 dígitos, DDD que existe, começa com 9 depois do DDD, aceita +55, recusa os 8 últimos dígitos todos iguais) e guardado como `(DD) 9XXXX-XXXX`; e-mail confere ponto duplicado, ponto no começo ou fim, domínio sem ponto, terminação com menos de 2 letras e erro de digitação de provedor (gmial.com, gmail.con, gmail.com.br, hotmial.com...). O e-mail NÃO muda de caixa (o login compara o texto exato). Não consulta DNS: o smoke test e os testes usam example.com.
- Servidor: no cadastro (`/auth/signup`) o `message` do 422 agora é a frase do próprio validador ("Informe o seu celular.") em vez de "Telefone: valor inválido" (`_validation_message` em `main.py`). Outros endpoints seguem como estavam, porque alguns validadores antigos têm mensagem em inglês.
- App: mesmas regras em `mobile/utils/signupValidation.ts` (frases curtas, para caber numa linha em 320 px), rótulo "Celular" sem "(opcional)", máscara tira o +55 colado, rascunho e `SignupData` com celular obrigatório.
- Chamadores que cadastravam sem celular e foram ajustados: `deploy/smoke_test.py` (roda no deploy de produção), 9 scripts `backend/scripts/qa_*.py` e `ambiente_teste.py`, e 4 testes (`test_auth_hardening`, `test_cadastro_robo`, `test_legal`, `test_limites_de_tentativas`).
- Limite honesto: isto só confere se o contato TEM CARA de verdadeiro. Não prova que a pessoa é dona do número ou do e-mail. Isso exige código por SMS, WhatsApp ou e-mail, e o projeto não tem nenhum dos três (o "esqueci a senha" não envia e-mail; não há provedor de SMS). Decisão pendente do Victor: qual canal e provedor.
- Teste antigo `test_estoque_pdf` falhava no Windows (pdftotext não lê da entrada padrão e saía em Latin-1); agora grava o PDF em arquivo e lê em UTF-8. Suíte do backend: 1484 passam, 0 falham (e2e e pg não rodam aqui).
