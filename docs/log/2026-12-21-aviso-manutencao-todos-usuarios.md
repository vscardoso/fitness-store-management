# 21/12/2026: aviso de manutenção para todos os usuários

Pedido do Victor: o aviso de manutenção tem que chegar a TODOS os usuários (qualquer loja, qualquer papel, logado ou não).
Hoje o push só alcança 5 aparelhos (todos admins da loja 2), então o recurso permanente é uma faixa dentro do app, com o push como reforço.

Estado: pronto e testado no ambiente de teste (SIT). NADA commitado nem publicado (aguarda o "Publicar" dele).

## O que foi feito

**Servidor**
- Tabela `system_notices` (sem `tenant_id` de propósito: aviso da plataforma, fora do RLS). Modelo `app/models/system_notice.py`, migração aditiva `20261221_system_notices` (pai `20261217_voucher_payment`).
- Rota pública `GET /api/v1/system/notice` (`app/api/v1/endpoints/system_notice.py`): devolve o aviso de hora marcada mais próxima que vale agora, ou `{"notice": null}`. Só campos da tela. `Cache-Control: no-store`. Falha de banco devolve `null`, nunca 500.
- O aviso deixa de valer quando o processo do servidor subiu DEPOIS da hora marcada (a manutenção já aconteceu). Furo achado no teste: sem isso, quem recarregava a página depois do reinício via "Manutenção começando" de novo.
- `scripts/agendar_manutencao.py` (operação): `--quando "AAAA-MM-DD HH:MM"` (Brasília), `--minutos`, `--mensagem`, `--horas-antes`, `--simular`, `--listar`, `--cancelar ID|todos`. Roda via `docker exec -i provador-backend python -`.
- `scripts/avisar_manutencao.py`: push para todas as lojas e papéis (já criado antes), `--simular` só conta.

**App**
- `components/layout/MaintenanceNotice.tsx`: faixa no topo, no fluxo da tela (empurra o conteúdo). Enquanto aparece, as telas de baixo recebem `top: 0` na área segura (`SafeAreaInsetsContext`), porque a faixa já ocupa a área do relógio. A árvore é sempre a mesma, com ou sem faixa.
- `hooks/useSystemNotice.ts` + `services/systemNotice.ts`: consulta ao abrir, a cada minuto e ao voltar para o app; `fetch` direto (sem token, sem loading, sem erro na cara). Depois que o sistema cai e volta da hora marcada em diante, a faixa some na hora.
- `utils/maintenanceNotice.ts`: fases antes (mais de 30 min), perto (30 min ou menos), agora (passou da hora). "Entendi" vale por aviso e fase, então a faixa volta quando faltam 30 minutos e na hora marcada.
- Ligada em `app/_layout.tsx`, em volta do `DesktopShell`.

## Testes (comando e resultado)
- Servidor: `pytest tests/test_aviso_manutencao.py tests/test_permissions.py tests/test_alembic_uma_cabeca.py` (TZ=BRT3): 74 passaram (10 do aviso).
- Migração no Postgres 17 descartável (porta 55433, já apagado): `stamp` no pai, `upgrade head` (tabela e índice criados), `downgrade -1` (tabela some), `upgrade head` de novo. Rota testada contra esse Postgres (janela, cancelado, ordem, fuso UTC): OK.
- App: `node scripts/test-aviso-manutencao.mts` 11 passaram; `npm test` completo verde; `npx tsc --noEmit` 0 erros. A suíte `test-ui-standard` barrou `fontWeight: '800'`; trocado por `theme.fontWeight.bold`.
- Navegador (build web de teste + API de teste): faixa sem login e com login; "Entendi" persiste ao recarregar; fase "perto" volta depois de dispensar a "antes"; fase "agora" ("Manutenção começando") na hora marcada; API parada = tela "Estamos atualizando o sistema", API de volta = toast "Pronto, sistema atualizado." e faixa some; recarregar depois do reinício = sem faixa.
- Larguras: 320, 340, 360, 375, 390, 411, 430, 480, 600, 768, 900, 1024, 1100, 1280, 1600 (mais 390 do início): sem rolagem lateral, botão sempre dentro da tela, fonte mínima 12. Imagens vistas em 320, 390, 768 e 1100. Em 320 a faixa fica com 132 px de altura (texto em 5 linhas), dispensável com um toque.

## NÃO verificado
- iPhone/PWA em aparelho real: o ajuste da área segura (`top: 0` enquanto a faixa aparece) só existe com entalhe/barra de status transparente; no navegador do PC a área segura é 0 e não dá para ver a diferença. Regra do PWA: ele confere no aparelho antes de publicar.
- Chegada do push em aparelho real (o envio das 20:00 só confirma quantos aparelhos o serviço de notificação aceitou).
- Produção: nada foi alterado. A migração roda sozinha no deploy do backend.

## Para publicar (só com "Publicar" do Victor)
1. Guarda: `cat deploy/guarda_publicacao.py | ssh ... 'python3 - --status'` (0 livre).
2. `git fetch origin main` e `git rev-list --left-right --count origin/main...HEAD` (esquerda 0); commit só dos arquivos listados; `git push origin HEAD:main` (Deploy App Web e Deploy VPS; o backend reinicia por alguns segundos).
3. Criar o aviso em produção: `cat backend/scripts/agendar_manutencao.py | ssh ... 'docker exec -i provador-backend python - --quando "2026-12-21 21:00" --minutos 2'`; conferir com `--listar` e com `GET https://api.provadorfit.com.br/api/v1/system/notice`.
4. Arquivos novos: `backend/alembic/versions/20261221_system_notices.py`, `backend/app/api/v1/endpoints/system_notice.py`, `backend/app/models/system_notice.py`, `backend/scripts/agendar_manutencao.py`, `backend/scripts/avisar_manutencao.py`, `backend/tests/test_aviso_manutencao.py`, `mobile/components/layout/MaintenanceNotice.tsx`, `mobile/hooks/useSystemNotice.ts`, `mobile/scripts/test-aviso-manutencao.mts`, `mobile/services/systemNotice.ts`, `mobile/utils/maintenanceNotice.ts`, `deploy/reboot_vps.sh`; alterados: `backend/app/api/v1/router.py`, `backend/app/models/__init__.py`, `mobile/app/_layout.tsx`, `mobile/package.json`.

## Reboot do VPS: FEITO às 19:11 BRT (adiantado a pedido do Victor)
- 19:10 guarda LIVRE (0 conectados); `provador-reboot-check.sh pre` ok (kernel 198, backup de 172 min, disco 54%); guarda de novo LIVRE; `systemctl reboot` às 19:11:13; ssh voltou às 19:11:45; kernel 5.15.0-208.
- `provador-reboot-check.sh pos` às 19:13: RESULTADO tudo certo. Contagens iguais às de antes (2 lojas, 4 usuários, 146 clientes, 2837 produtos, 207 vendas, 388 entradas), todos os serviços e contêineres no ar (provador-backend e provador-db healthy), backup e limpeza no cron, 4 URLs HTTP 200.
- Os agendamentos das 20:00 e 20:10 foram cancelados (push nunca saiu). Só 1 reinício do servidor hoje; a publicação da faixa será o próximo (backend reinicia por segundos).
- Informativo do boot: `dhclient execve /bin/true Permission denied` e `overlayfs idmapped layers not supported` são mensagens conhecidas, sem efeito.

## Tarefas agendadas desta sessão (HISTÓRICO, todas canceladas)
- O Victor cancelou os primeiros agendamentos (1d69fc77, 0512336c), depois pediu para rodar hoje e remarcou o reboot para 20:10.
- Valem agora: push às 20:00 BRT (job 28c23027) com `--titulo "Manutenção hoje às 20:10"`, simulado em produção: 5 aparelhos, loja 2; e reboot às 20:10 BRT (job 40395607): guarda, `provador-reboot-check.sh pre`, `systemctl reboot`, espera do ssh, `pos`, 4 URLs. Guarda OCUPADA espera até 20 min; passando disso, não reinicia e avisa.
- Só 10 minutos entre o aviso e o reboot. A faixa no app NÃO estará no ar nessa janela (não publicada).

## Lições
- Teste de recarregar a página depois do evento achou um furo que o teste "na sessão" não achava: estado só em memória some no reload. Quando o estado precisa sobreviver, ele mora no servidor.
- Cópia de `node_modules` do scratchpad estava incompleta (faltava `@expo/metro-config/babel-transformer/index.js`): ressincronizar com robocopy a partir do `node_modules` original antes de buildar.
- Em `pg_ctl start` pelo PowerShell com pipe, o comando não volta (o Postgres herda a saída); subir sem pipe e conferir a porta.
- robocopy devolve 1 quando copiou arquivos; a ferramenta mostra "falhou", mas é sucesso (0 a 7).

## Security Audit (19:14): alerta novo do plist
- O Security Audit passou às 17:08 e falhou às 19:14 sem mudança de dependência (o commit só mexeu no script `test` do package.json): saiu um alerta grave novo em `plist` (recursão sem limite ao ler plist binário malformado, faixa afetada abaixo de 5.0.1). A auditoria lê a base do npm ao vivo, então pode falhar sem commit nosso.
- Cadeia no lockfile: `@expo/config-plugins` > `xcode` > `simple-plist` > `plist`. O código do app não importa plist e o pacote JS do build web não contém plist, simple-plist, bplist nem xmldom. Único conserto do npm: voltar para o Expo 52 (descartado).
- Exceção registrada em `.github/audit-allowlist.json` com motivo e quando rever (troca de versão do Expo ou simple-plist liberar plist 5.0.1 ou maior).
- O portão (`.github/scripts/audit_gate.py`) listava por nome 17 pacotes derivados (expo, expo-router, expo-notifications...) que só aparecem por depender do plist. Em vez de listar os 17 (o que esconderia alerta real futuro neles), o portão agora aceita pacote derivado só quando TODA a causa grave dele já está em exceção; pacote com alerta próprio continua barrando.
- Testes (`audit_gate.py` com a auditoria real do mobile e do web): real + exceção passa (exit 0); sem a exceção barra; alerta próprio em derivado barra; causa nova fora da lista barra raiz e derivado; derivado com 2 causas (1 fora da lista) barra; pip com vulnerabilidade barra e pip vazio passa; sem vulnerabilidade passa e avisa exceção velha.
- Lição: derivado herda gravidade; allowlist por nome de pacote derivado é frágil. Mudança só em `.github/audit-allowlist.json` e `audit_gate.py` não dispara os deploys (filtros de caminho), então não passa pela guarda.
