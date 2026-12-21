# 2026-12-21: limpeza automática do VPS

Pedido do Victor: rotina de limpeza que apague o que passa de N dias ou de 2 GB, sempre guardando os últimos logs
por pelo menos 3 dias para achar erro. O número de dias não veio na frase; adotei 7 e deixei em variável.

## O que foi instalado no servidor

- `/usr/local/bin/provador-limpeza.sh` (fonte: `deploy/limpeza_vps.sh`). Cron do root, a cada 6 horas, às :30
  (`30 */6 * * *`). Registro de cada rodada em `/var/log/provador-limpeza.log`. Backup do crontab antigo em
  `/root/crontab.bak-20261221`.
- `/etc/logrotate.d/provador` (fonte: `deploy/logrotate-provador`): logs dos contêineres (7 dias, copytruncate, sem
  reiniciar nada), logs de cron do backup e do monitor de anúncios (8 semanas) e o registro da própria limpeza.

## Regras

| Grupo | Passou de 7 dias | Passou de 2 GB |
|---|---|---|
| Cache de build do Docker | apaga | reduz para 2 GB, do mais antigo |
| Imagens sem nome do Docker | apaga (as de menos de 7 dias ficam para voltar versão) | apaga todas |
| Journal (logs do sistema) | apaga | encurta a janela um dia por vez, **nunca abaixo de 3 dias**; se ainda estourar, avisa no registro e mantém |
| Snaps desativados | apaga sempre (mantém a versão ativa) | n/a |
| Cache do apt | apaga sempre | n/a |

Nunca toca em contêineres, volumes (banco e uploads), `/var/www` (app, vitrine e site), `/opt/provador/backups` (o
backup tem retenção própria: 14 dias no servidor, 30 fora) nem dados de loja. Pula a parte do Docker se há build ou
deploy em andamento. Uma limpeza por vez (`flock`). Alerta no registro se o disco passar de 85%.

Ficou de fora de propósito (decisão do Victor): `/root/.cache/huggingface` e `whisper` (modelos, 1 GB, baixar de novo
custa), `/root/.rustup` (1,4 GB), `/var/www/provador-app.bak-antes-quantidade` (359 MB, backup de 24/10).

## Testes

- Lógica com comandos de mentira (30 de 30): estouro de 5 GB de logs não cruza o piso de 3 dias (janelas de 7, 6, 5,
  4, 3 dias; nenhuma de 2, 1 ou 0), registra o aviso, reduz cache e imagens, remove só snap desativado, nunca toca em
  contêiner nem volume, pula Docker com build em andamento, segunda execução simultânea sai sem fazer nada,
  `--simular` não executa nada nem escreve no registro.
- Real, no servidor: simulação, execução e segunda execução no ambiente mínimo do cron (`env -i`), que não fez nada.
  Janela protegida de logs (18 a 21/12): 21776 linhas antes e 21776 depois. Linhas com mais de 7 dias: 317847 para 1.
  Journal 352 MB para 24 MB; 8 snaps desativados removidos (pasta de 4,0 para 2,4 GB); disco de 63% (antes da limpeza
  do Docker) para 54%, 19,5 GB usados. Contêineres, 4 volumes, 5 certificados, nginx e os endereços (app, site, vitrine
  e API) seguiram normais.
- `logrotate -d` sai com código 0. Primeira rotação dos logs de contêiner acontece só amanhã (o logrotate marca a hora
  atual como a última na primeira vez que vê o arquivo).

## Como usar

- Ver o que faria, sem apagar: `ssh ... 'provador-limpeza.sh --simular'`.
- Trocar os limites: variáveis no topo do script (`DIAS_MAX`, `DIAS_MIN_LOG`, `TETO_GB`, `DISCO_ALERTA`), ou no cron:
  `DIAS_MAX=10 /usr/local/bin/provador-limpeza.sh`.
- Desfazer: `crontab -e` e apagar a linha da limpeza; o script e o logrotate não fazem mal se ficarem parados.

## Lições

- O `Write` gravou os arquivos com fim de linha do Windows aparente; conferi com `tr -cd '\r' | wc -c` (0). O
  `grep -c $'\r'` do Git Bash casa todas as linhas e engana: usar `tr`.
- `logrotate` se recusa a girar arquivo direto em `/var/log` (grupo `syslog` grava lá) sem `su root syslog`.
