#!/usr/bin/env bash
# Limpeza automática do VPS do Provador: cache de build e imagens velhas do Docker, journal, snaps antigos, cache do apt.
#
# Uso:  limpeza_vps.sh --simular   só mostra o que faria, não apaga nada
#       limpeza_vps.sh             executa
#
# Regras, valem para cada grupo:
#   1. passou de DIAS_MAX dias: apaga;
#   2. passou do teto de TETO_GB: apaga do mais antigo para o mais novo até caber;
#   3. LOG nunca some antes de DIAS_MIN_LOG dias, mesmo estourando o teto (quem investiga erro precisa deles).
#
# Nunca toca em: contêineres, volumes do Docker (banco e uploads), /var/www (app, vitrine e site),
# /opt/provador/backups (o backup tem a retenção dele) e dados de loja alguma.
# Instalado em /usr/local/bin/provador-limpeza.sh e chamado pelo cron do root a cada 6 horas.
# Registro de cada rodada: /var/log/provador-limpeza.log

set -u
export PATH="${STUBS:+$STUBS:}/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

DIAS_MAX="${DIAS_MAX:-7}"            # passou disso: apaga
DIAS_MIN_LOG="${DIAS_MIN_LOG:-3}"    # piso dos logs: nunca apaga log mais novo que isso
TETO_GB="${TETO_GB:-2}"              # teto por grupo
DISCO_ALERTA="${DISCO_ALERTA:-85}"   # % do disco que vira ALERTA no registro
LOG="${LOG_FILE:-/var/log/provador-limpeza.log}"
LOCK="${LOCK_FILE:-/var/lock/provador-limpeza.lock}"
TETO_MB=$((TETO_GB * 1000))
SIMULAR=0
[ "${1:-}" = "--simular" ] && SIMULAR=1

# uma limpeza por vez
exec 9>"$LOCK"
flock -n 9 || { echo "já tem uma limpeza rodando, saindo"; exit 0; }

log() {
  local linha
  linha="$(date '+%F %T') $*"
  echo "$linha"
  [ "$SIMULAR" = 0 ] && echo "$linha" >> "$LOG"
  return 0
}

# executa o comando, ou só mostra no modo simulação
faz() {
  if [ "$SIMULAR" = 1 ]; then log "[simula] $*"; return 0; fi
  log "+ $*"
  timeout 900 "$@" 2>&1 | tail -n 3 | sed 's/^/    /' | tee -a "$LOG"
  return 0
}

# "2.589GB", "382MB", "352.0M", "1.2kB" -> MB inteiro
para_mb() {
  [ -z "${1:-}" ] && { echo 0; return; }
  awk -v s="$1" 'BEGIN {
    if (!match(s, /[0-9.]+/)) { print 0; exit }
    n = substr(s, RSTART, RLENGTH) + 0
    u = toupper(substr(s, RSTART + RLENGTH))
    if (u ~ /^T/) n *= 1000000
    else if (u ~ /^G/) n *= 1000
    else if (u ~ /^K/) n /= 1000
    else if (u ~ /^M/) n = n
    else n /= 1000000
    printf "%d\n", n
  }'
}

disco_resumo() { df -h --output=used,avail,pcent / | tail -1 | awk '{print $1" usados, "$2" livres, "$3" ocupado"}'; }
disco_pct()    { df --output=pcent / | tail -1 | tr -dc '0-9'; }
disco_usado_mb() { df -m --output=used / | tail -1 | tr -dc '0-9'; }

[ "$SIMULAR" = 1 ] && log "MODO SIMULAÇÃO: nada será apagado"
log "início. idade máxima ${DIAS_MAX} dias, teto ${TETO_GB} GB por grupo, piso dos logs ${DIAS_MIN_LOG} dias. disco: $(disco_resumo)"
ANTES_MB="$(disco_usado_mb)"

# ---------------------------------------------------------------- 1. Docker
if ! command -v docker >/dev/null 2>&1; then
  log "docker: não encontrado, pulei"
elif pgrep -f 'docker (compose|build)|buildx|deploy_vps' >/dev/null 2>&1; then
  log "docker: tem build ou deploy em andamento, pulei esta parte nesta rodada"
else
  HORAS=$((DIAS_MAX * 24))

  # 1a. cache de build: o que passou da idade
  faz docker builder prune -f --filter "until=${HORAS}h"
  # 1b. cache de build: o que passou do teto
  CACHE_MB="$(para_mb "$(docker system df --format '{{.Type}}|{{.Size}}' 2>/dev/null | awk -F'|' '$1=="Build Cache"{print $2}')")"
  log "docker: cache de build em ${CACHE_MB} MB (teto ${TETO_MB} MB)"
  if [ "$CACHE_MB" -gt "$TETO_MB" ]; then
    if docker builder prune --help 2>&1 | grep -q -e 'reserved-space'; then
      faz docker builder prune -f --reserved-space "${TETO_GB}GB"
    else
      faz docker builder prune -f --keep-storage "${TETO_GB}GB"
    fi
  fi

  # 1c. imagens sem nome (restos de build): as que passaram da idade; imagem de ontem fica para voltar versão
  faz docker image prune -f --filter "until=${HORAS}h"
  # 1d. imagens sem nome acima do teto: todas
  SEMNOME_MB="$(docker images -f dangling=true --format '{{.Size}}' 2>/dev/null | while read -r t; do para_mb "$t"; done | awk '{s+=$1} END{print s+0}')"
  log "docker: imagens sem nome somam ${SEMNOME_MB} MB (teto ${TETO_MB} MB)"
  if [ "$SEMNOME_MB" -gt "$TETO_MB" ]; then
    faz docker image prune -f
  fi
fi

# ---------------------------------------------------------------- 2. Journal (logs do sistema)
if command -v journalctl >/dev/null 2>&1; then
  journal_mb() { para_mb "$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -1)"; }
  log "journal: ${DIAS_MAX} dias de idade máxima, hoje em $(journal_mb) MB (teto ${TETO_MB} MB, piso ${DIAS_MIN_LOG} dias)"
  faz journalctl --vacuum-time="${DIAS_MAX}d"
  if [ "$SIMULAR" = 0 ]; then
    dias="$DIAS_MAX"
    # acima do teto: encurta a janela um dia por vez, mas NUNCA abaixo do piso
    while [ "$(journal_mb)" -gt "$TETO_MB" ] && [ "$dias" -gt "$DIAS_MIN_LOG" ]; do
      dias=$((dias - 1))
      faz journalctl --vacuum-time="${dias}d"
    done
    if [ "$(journal_mb)" -gt "$TETO_MB" ]; then
      log "AVISO: journal acima do teto mesmo no piso de ${DIAS_MIN_LOG} dias. Mantive os logs. Ver quem está gravando demais: journalctl -b --no-pager | awk '{print \$5}' | sort | uniq -c | sort -rn | head"
    fi
  fi
fi

# ---------------------------------------------------------------- 3. Snaps desativados (versões antigas guardadas)
if command -v snap >/dev/null 2>&1; then
  [ "$(snap get system refresh.retain 2>/dev/null)" = "2" ] || faz snap set system refresh.retain=2
  snap list --all 2>/dev/null | awk '/disabled/{print $1" "$3}' | while read -r nome rev; do
    faz snap remove "$nome" --revision="$rev"
  done
fi

# ---------------------------------------------------------------- 4. Cache do apt
if command -v apt-get >/dev/null 2>&1; then
  log "apt: cache em $(du -sm /var/cache/apt 2>/dev/null | cut -f1) MB"
  faz apt-get clean
fi

# ---------------------------------------------------------------- fim
DEPOIS_MB="$(disco_usado_mb)"
log "fim. liberou $((ANTES_MB - DEPOIS_MB)) MB. disco: $(disco_resumo)"
if [ "$(disco_pct)" -ge "$DISCO_ALERTA" ]; then
  log "ALERTA: disco em $(disco_pct)% (limite ${DISCO_ALERTA}%). A limpeza automática não bastou. Ver: du -xh --max-depth=2 /var /opt /root | sort -rh | head -15"
fi
exit 0
