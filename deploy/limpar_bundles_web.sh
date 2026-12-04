#!/usr/bin/env bash
# Remove do VPS os bundles JS antigos do app web (PWA).
#
# Por que existe: cada publicação do app web deixa um bundle novo (~6 MB) em _expo/static/js/web e o
# `scp -r dist/*` do deploy nunca apaga os antigos. Em 04/12/2026 eram 2,0 GB (656 arquivos) em 6 semanas.
#
# Regras (nada é apagado se alguma falhar):
#   - só arquivos .js direto em <pasta>/_expo/static/js/web, com mais de N dias (padrão 7);
#   - nunca o bundle que o index.html usa agora, nem arquivo citado por ele ou pelo bundle atual;
#   - se o index.html ou o bundle atual não existirem, sai com erro e não apaga nada.
# Os últimos N dias ficam para quem está com o app aberto numa versão anterior.
#
# Uso (no servidor):  bash limpar_bundles_web.sh [pasta=/var/www/provador-app] [dias=7]
# Simular sem apagar: DRY_RUN=1 bash limpar_bundles_web.sh
# No deploy:          ssh root@VPS 'bash -s -- /var/www/provador-app 7' < deploy/limpar_bundles_web.sh
set -euo pipefail

DIR="${1:-/var/www/provador-app}"
DIAS="${2:-7}"
JS="$DIR/_expo/static/js/web"
INDEX="$DIR/index.html"

case "$DIAS" in ''|*[!0-9]*) echo "ERRO: dias precisa ser um número inteiro (recebi '$DIAS')"; exit 2;; esac

[ -f "$INDEX" ] || { echo "ERRO: $INDEX não existe, nada foi removido"; exit 1; }
[ -d "$JS" ] || { echo "ERRO: $JS não existe, nada foi removido"; exit 1; }

ENTRY=$(grep -o 'entry-[a-f0-9]*\.js' "$INDEX" | head -1 || true)
[ -n "$ENTRY" ] || { echo "ERRO: o index.html não cita nenhum bundle entry-*.js, nada foi removido"; exit 1; }
[ -f "$JS/$ENTRY" ] || { echo "ERRO: o bundle atual $ENTRY não está em $JS, nada foi removido"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# nomes .js citados pelo index.html e pelo bundle atual (pedaços carregados sob demanda)
grep -ho '[A-Za-z0-9_.-]*\.js' "$INDEX" "$JS/$ENTRY" | sort -u > "$TMP/citados.txt" || true

find "$JS" -maxdepth 1 -type f -name '*.js' -mtime +"$DIAS" ! -name "$ENTRY" -print > "$TMP/velhos.txt"

: > "$TMP/apagar.txt"
while IFS= read -r f; do
  [ -n "$f" ] || continue
  b=$(basename "$f")
  if grep -qxF "$b" "$TMP/citados.txt"; then continue; fi
  printf '%s\n' "$f" >> "$TMP/apagar.txt"
done < "$TMP/velhos.txt"

QTD=$(wc -l < "$TMP/apagar.txt" | tr -d ' ')
TOTAL=$(find "$JS" -maxdepth 1 -type f -name '*.js' | wc -l | tr -d ' ')

if [ "$QTD" -eq 0 ]; then
  echo "Nada a limpar: $TOTAL bundles, nenhum com mais de $DIAS dias fora de uso."
  exit 0
fi

BYTES=$(xargs -a "$TMP/apagar.txt" -d '\n' stat -c %s -- | awk '{s+=$1} END{print s+0}')
MB=$(awk -v b="$BYTES" 'BEGIN{printf "%.1f", b/1048576}')

if [ "${DRY_RUN:-0}" = "1" ]; then
  echo "SIMULAÇÃO: apagaria $QTD de $TOTAL bundles ($MB MB), com mais de $DIAS dias e fora de uso. Nada foi removido."
  exit 0
fi

xargs -a "$TMP/apagar.txt" -d '\n' rm -f --
RESTANTES=$(find "$JS" -maxdepth 1 -type f -name '*.js' | wc -l | tr -d ' ')
echo "Limpeza do app web: apaguei $QTD bundles ($MB MB) com mais de $DIAS dias; restam $RESTANTES. Bundle atual: $ENTRY"
