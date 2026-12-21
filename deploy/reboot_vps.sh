#!/usr/bin/env bash
# Checagem de antes e depois de reiniciar o VPS do Provador.
#
# Uso, no servidor:
#   reboot_vps.sh pre   tira a foto do estado e guarda em /root/reboot-pre.txt (rodar logo antes de reiniciar)
#   reboot_vps.sh pos   compara com a foto e confere tudo; sai com 0 só se estiver tudo certo
#
# Só lê: contagens de linhas do banco e estado de serviços. Nunca lê nem imprime dado de loja.
# Instalado em /usr/local/bin/provador-reboot-check.sh.

set -u
PRE=/root/reboot-pre.txt
ACAO="${1:-}"
URLS="https://app.provadorfit.com.br/ https://api.provadorfit.com.br/health https://provadorfit.com.br/ https://loja.provadorfit.com.br/"
TABELAS="stores users customers products sales stock_entries"
SERVICOS="docker containerd nginx fail2ban cron ssh wa-catalogo wa-upload"

PGU="$(docker exec provador-db printenv POSTGRES_USER 2>/dev/null)"
PGD="$(docker exec provador-db printenv POSTGRES_DB 2>/dev/null)"
cont() { docker exec provador-db psql -U "$PGU" -d "$PGD" -tAc "select count(*) from $1" 2>/dev/null | tr -dc '0-9'; }
kernel_novo() { ls /boot/vmlinuz-* 2>/dev/null | sed 's#/boot/vmlinuz-##' | sort -V | tail -1; }
backup_idade_min() {
  local f; f="$(ls -t /opt/provador/backups 2>/dev/null | head -1)"
  [ -n "$f" ] && echo $(( ($(date +%s) - $(stat -c %Y "/opt/provador/backups/$f")) / 60 )) || echo 999999
}

pre() {
  {
    echo "data=$(date '+%F %T %Z')"
    echo "kernel_em_uso=$(uname -r)"
    echo "kernel_novo=$(kernel_novo)"
    for t in $TABELAS; do echo "tab_$t=$(cont "$t")"; done
    echo "containers=$(docker ps --format '{{.Names}}' | sort | tr '\n' ' ')"
    echo "backup_mais_recente=$(ls -t /opt/provador/backups | head -1)"
    echo "backup_idade_min=$(backup_idade_min)"
    echo "disco_pct=$(df --output=pcent / | tail -1 | tr -dc '0-9')"
  } > "$PRE"
  cat "$PRE"
  [ "$(backup_idade_min)" -le 1440 ] || echo "ALERTA: o backup mais recente tem mais de 24 horas. Rodar /opt/provador/backup_pg.sh antes de reiniciar."
  echo "foto guardada em $PRE"
}

pos() {
  [ -f "$PRE" ] || { echo "sem foto de antes ($PRE). Rode: reboot_vps.sh pre"; exit 2; }
  local falhas=0
  ok()    { echo "  ok      $*"; }
  falha() { echo "  FALHOU  $*"; falhas=$((falhas + 1)); }
  pega()  { grep -E "^$1=" "$PRE" | cut -d= -f2-; }

  echo "== sistema =="
  local min; min=$(( $(cut -d. -f1 /proc/uptime) / 60 ))
  [ "$min" -le 60 ] && ok "ligou há ${min} min" || falha "ligado há ${min} min: o servidor não reiniciou"
  [ "$(uname -r)" = "$(pega kernel_novo)" ] && ok "kernel $(uname -r)" || falha "kernel em uso $(uname -r), esperado $(pega kernel_novo)"
  swapon --show 2>/dev/null | grep -q swapfile && ok "swap ligado" || falha "swap desligado"
  local pct; pct="$(df --output=pcent / | tail -1 | tr -dc '0-9')"
  [ "$pct" -lt 85 ] && ok "disco em ${pct}%" || falha "disco em ${pct}%"
  local f; f="$(systemctl --failed --no-legend 2>/dev/null | wc -l)"
  [ "$f" = "0" ] && ok "nenhum serviço com falha" || { falha "$f serviço(s) com falha:"; systemctl --failed --no-legend | head -5; }

  echo "== serviços =="
  for s in $SERVICOS; do
    [ "$(systemctl is-active "$s" 2>/dev/null)" = "active" ] && ok "$s ativo" || falha "$s não está ativo"
  done
  [ "$(systemctl is-active wa-insta-sync.timer 2>/dev/null)" = "active" ] && ok "wa-insta-sync.timer ativo" || falha "wa-insta-sync.timer parado"

  echo "== contêineres =="
  for c in $(pega containers); do
    local st; st="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$c" 2>/dev/null)"
    case "$st" in
      "running healthy"|"running ") ok "$c: $st" ;;
      *) falha "$c: ${st:-não existe}" ;;
    esac
  done
  docker exec provador-db pg_isready -U "$PGU" -d "$PGD" >/dev/null 2>&1 && ok "Postgres aceitando conexões" || falha "Postgres não responde"

  echo "== banco (nenhuma contagem pode ter diminuído) =="
  for t in $TABELAS; do
    local antes depois; antes="$(pega "tab_$t")"; depois="$(cont "$t")"
    if [ -n "$depois" ] && [ -n "$antes" ] && [ "$depois" -ge "$antes" ]; then ok "$t: $antes antes, $depois agora"
    else falha "$t: $antes antes, ${depois:-?} agora"; fi
  done

  echo "== endereços =="
  for u in $URLS; do
    local code; code="$(curl -s -o /dev/null -m 20 -w '%{http_code}' "$u")"
    [ "$code" = "200" ] && ok "$u HTTP $code" || falha "$u HTTP $code"
  done

  echo "== agenda do cron =="
  crontab -l 2>/dev/null | grep -q backup_pg.sh && ok "backup do banco agendado" || falha "backup do banco sumiu do cron"
  crontab -l 2>/dev/null | grep -q provador-limpeza.sh && ok "limpeza automática agendada" || falha "limpeza automática sumiu do cron"

  echo "== erros do boot (informativo) =="
  journalctl -b -p err --no-pager -q 2>/dev/null | tail -n 5 | cut -c1-160

  echo
  [ "$falhas" = "0" ] && echo "RESULTADO: tudo certo" || echo "RESULTADO: $falhas item(ns) com falha"
  exit "$falhas"
}

case "$ACAO" in
  pre) pre ;;
  pos) pos ;;
  *) echo "uso: $0 pre|pos"; exit 2 ;;
esac
