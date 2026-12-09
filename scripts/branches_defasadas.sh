#!/usr/bin/env bash
# Lista as branches do GitHub que ficaram para trás da main e falha (exit 1) se alguma passou do limite.
# Roda todo dia no workflow "Branches defasadas" e pode ser rodado à mão: bash scripts/branches_defasadas.sh
# Regra: docs/COORDENACAO.md (itens 7 e 13). Branch sem nada próprio (já entrou na main) não conta.
#   LIMITE=20      commits atrás da origin/main a partir dos quais a branch é considerada defasada
#   DIAS=3         branch com trabalho próprio parada há mais dias que isso também é avisada
set -euo pipefail

LIMITE="${LIMITE:-20}"
DIAS="${DIAS:-3}"
BASE="origin/main"

git fetch origin --prune --quiet
git rev-parse --verify --quiet "$BASE" >/dev/null || { echo "Não achei $BASE."; exit 2; }

agora=$(date +%s)
falhas=0
linhas=""

while read -r ref; do
  nome="${ref#origin/}"
  case "$nome" in HEAD | main | gh-pages | dependabot/*) continue ;; esac

  read -r atras frente < <(git rev-list --left-right --count "$BASE...$ref")
  [ "$frente" -eq 0 ] && continue # nada próprio: já entrou na main

  ultimo=$(git log -1 --format=%ct "$ref")
  dias=$(((agora - ultimo) / 86400))
  quando=$(git log -1 --format=%cs "$ref")
  autor=$(git log -1 --format=%an "$ref")

  motivo=""
  [ "$atras" -gt "$LIMITE" ] && motivo="${atras} commits atrás da main (limite ${LIMITE})"
  if [ "$dias" -gt "$DIAS" ]; then
    motivo="${motivo:+$motivo; }parada há ${dias} dias com ${frente} commit(s) que não entraram na main"
  fi

  if [ -n "$motivo" ]; then
    falhas=$((falhas + 1))
    linhas+="| \`$nome\` | $atras | $frente | $quando | $autor | $motivo |"$'\n'
  fi
done < <(git for-each-ref --format='%(refname:short)' refs/remotes/origin)

if [ "$falhas" -eq 0 ]; then
  echo "Nenhuma branch defasada (limite: ${LIMITE} commits atrás ou ${DIAS} dias parada)."
  exit 0
fi

relatorio=$'### Branches defasadas\n\n| Branch | Atrás da main | À frente | Último commit | Autor | Motivo |\n|---|---|---|---|---|---|\n'"$linhas"$'\nO que fazer: `git fetch origin && git rebase origin/main`, ou entregar o que já está pronto na main atrás de uma chave (docs/COORDENACAO.md, regras 7 a 9).\n'
echo "$relatorio"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$relatorio" >>"$GITHUB_STEP_SUMMARY"; fi
exit 1
