#!/usr/bin/env bash
# Teste de deploy/limpar_bundles_web.sh numa pasta falsa (não toca em servidor nenhum).
# Rodar: bash deploy/test_limpar_bundles_web.sh   (sai com 0 se tudo passou)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/limpar_bundles_web.sh"
FALHAS=0
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT

ok()   { echo "OK    $1"; }
falha(){ echo "FALHA $1"; FALHAS=$((FALHAS+1)); }
existe(){ [ -e "$1" ]; }

novo_site() {  # cria um site falso em $1 com o entry atual ENTRY_ATUAL
  local d="$1"; rm -rf "$d"; mkdir -p "$d/_expo/static/js/web"
  ENTRY_ATUAL="entry-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.js"
  echo "<script src=\"/_expo/static/js/web/$ENTRY_ATUAL\"></script>" > "$d/index.html"
  echo "console.log('atual'); import('./chunk-cccccccccccccccccccccccccccccccc.js')" > "$d/_expo/static/js/web/$ENTRY_ATUAL"
}
W() { echo "$1/_expo/static/js/web"; }

# ---- cenário 1: regra principal ----
S="$T/s1"; novo_site "$S"; J=$(W "$S")
echo x > "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js";  touch -d "10 days ago" "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"   # velho e sem uso
echo x > "$J/entry-dddddddddddddddddddddddddddddddd.js";  touch -d "2 days ago"  "$J/entry-dddddddddddddddddddddddddddddddd.js"    # recente
echo x > "$J/chunk-cccccccccccccccccccccccccccccccc.js";  touch -d "30 days ago" "$J/chunk-cccccccccccccccccccccccccccccccc.js"    # velho, mas citado pelo entry atual
touch -d "30 days ago" "$J/$ENTRY_ATUAL"                                                                                            # o entry atual é velho (deploy parado)
echo x > "$S/_expo/static/js/web/foto.png"; touch -d "30 days ago" "$S/_expo/static/js/web/foto.png"                               # não é .js
mkdir -p "$S/outra"; echo x > "$S/outra/velho.js"; touch -d "30 days ago" "$S/outra/velho.js"                                       # fora da pasta de bundles
SAIDA=$(bash "$SCRIPT" "$S" 7 2>&1); RC=$?
[ $RC -eq 0 ] && ok "cenário 1 sai com 0" || falha "cenário 1 saiu com $RC: $SAIDA"
! existe "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js" && ok "apagou o bundle velho sem uso" || falha "não apagou o bundle velho sem uso"
existe "$J/entry-dddddddddddddddddddddddddddddddd.js" && ok "manteve o bundle com menos de 7 dias" || falha "apagou bundle recente"
existe "$J/chunk-cccccccccccccccccccccccccccccccc.js" && ok "manteve o pedaço citado pelo bundle atual" || falha "apagou pedaço citado"
existe "$J/$ENTRY_ATUAL" && ok "manteve o bundle atual mesmo velho" || falha "apagou o bundle atual"
existe "$J/foto.png" && ok "não mexeu em arquivo que não é .js" || falha "apagou arquivo que não é .js"
existe "$S/outra/velho.js" && ok "não mexeu fora da pasta de bundles" || falha "apagou fora da pasta de bundles"
echo "$SAIDA" | grep -q "apaguei 1 bundles" && ok "relatório diz 1 apagado" || falha "relatório inesperado: $SAIDA"

# ---- cenário 2: DRY_RUN não apaga ----
S="$T/s2"; novo_site "$S"; J=$(W "$S")
echo x > "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"; touch -d "10 days ago" "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"
SAIDA=$(DRY_RUN=1 bash "$SCRIPT" "$S" 7 2>&1)
existe "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js" && echo "$SAIDA" | grep -q SIMULA && ok "DRY_RUN só simula" || falha "DRY_RUN apagou ou não avisou: $SAIDA"

# ---- cenário 3: sem index.html, nada é apagado ----
S="$T/s3"; novo_site "$S"; J=$(W "$S"); rm "$S/index.html"
echo x > "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"; touch -d "10 days ago" "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"
bash "$SCRIPT" "$S" 7 >/dev/null 2>&1; RC=$?
[ $RC -ne 0 ] && existe "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js" && ok "sem index.html: erro e nada apagado" || falha "sem index.html (rc=$RC) ou apagou"

# ---- cenário 4: index cita um bundle que não está no disco, nada é apagado ----
S="$T/s4"; novo_site "$S"; J=$(W "$S"); rm "$J/$ENTRY_ATUAL"
echo x > "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"; touch -d "10 days ago" "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js"
bash "$SCRIPT" "$S" 7 >/dev/null 2>&1; RC=$?
[ $RC -ne 0 ] && existe "$J/entry-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.js" && ok "bundle atual ausente: erro e nada apagado" || falha "bundle atual ausente (rc=$RC) ou apagou"

# ---- cenário 5: dias inválido ----
bash "$SCRIPT" "$T/s1" "abc" >/dev/null 2>&1; RC=$?
[ $RC -eq 2 ] && ok "dias inválido recusado" || falha "dias inválido saiu com $RC"

# ---- cenário 6: nada a limpar ----
S="$T/s6"; novo_site "$S"
SAIDA=$(bash "$SCRIPT" "$S" 7 2>&1); RC=$?
[ $RC -eq 0 ] && echo "$SAIDA" | grep -q "Nada a limpar" && ok "sem candidatos: avisa e sai com 0" || falha "sem candidatos (rc=$RC): $SAIDA"

echo; [ $FALHAS -eq 0 ] && echo "TUDO OK" || echo "$FALHAS falha(s)"
exit $FALHAS
