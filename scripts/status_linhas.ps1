# Começo de sessão: mostra todas as linhas de trabalho (branches) em relação à main (produção).
# Rode da raiz do projeto:  .\scripts\status_linhas.ps1
#   -Limite 20     commits atrás da main a partir dos quais a branch é marcada como DEFASADA
#   -Dias 2        branch com trabalho próprio parada há mais dias que isso é marcada como PARADA
# Regra: docs/COORDENACAO.md (itens 7 a 13). Só lê; não muda nada no repositório.
param(
  [int]$Limite = 20,
  [int]$Dias = 2
)
$ErrorActionPreference = 'Continue'
$Raiz = Split-Path -Parent $PSScriptRoot

function Invoke-Git { & git.exe -C $Raiz @args 2>$null }

Invoke-Git fetch origin --prune --quiet | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host 'Aviso: não consegui atualizar o GitHub (sem rede?). Mostrando o último estado conhecido.' -ForegroundColor Yellow }
Invoke-Git rev-parse --verify --quiet origin/main | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Não achei origin/main.' }

$atual = (Invoke-Git rev-parse --abbrev-ref HEAD)
$agora = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$locais = @{}; $remotas = @{}
foreach ($linha in (Invoke-Git for-each-ref --format='%(refname)|%(refname:short)|%(committerdate:unix)|%(authorname)' refs/heads refs/remotes/origin)) {
  $p = $linha -split '\|', 4
  if ($p[0] -like 'refs/heads/*') { $locais[$p[1]] = $p } else { $remotas[($p[1] -replace '^origin/', '')] = $p }
}

$nomes = @($locais.Keys) + @($remotas.Keys) | Sort-Object -Unique
$linhas = foreach ($nome in $nomes) {
  if ($nome -in @('main', 'HEAD', 'origin', 'gh-pages') -or $nome -like 'dependabot/*') { continue }
  $ref = if ($locais.ContainsKey($nome)) { $nome } else { "origin/$nome" }
  $contagem = (Invoke-Git rev-list --left-right --count "origin/main...$ref") -split '\s+'
  $atras = [int]$contagem[0]; $frente = [int]$contagem[1]
  if ($frente -eq 0 -and $nome -ne $atual) { continue }   # nada próprio: já entrou na main
  $p = if ($locais.ContainsKey($nome)) { $locais[$nome] } else { $remotas[$nome] }
  $diasParada = [math]::Floor(($agora - [int64]$p[2]) / 86400)
  $soNoPc = $locais.ContainsKey($nome) -and -not $remotas.ContainsKey($nome)
  $avisos = @()
  if ($atras -gt $Limite) { $avisos += 'DEFASADA' }
  if ($frente -gt 0 -and $diasParada -gt $Dias) { $avisos += "PARADA ${diasParada}d" }
  if ($soNoPc -and $frente -gt 0) { $avisos += 'SO NO PC (sem copia no GitHub)' }
  [pscustomobject]@{
    Branch = $(if ($nome -eq $atual) { "* $nome" } else { $nome })
    Atras  = $atras
    Frente = $frente
    Ultimo = ([DateTimeOffset]::FromUnixTimeSeconds([int64]$p[2])).ToString('yyyy-MM-dd')
    Autor  = $p[3]
    Aviso  = ($avisos -join ', ')
  }
}

Write-Host ''
Write-Host "Linhas de trabalho em relação à origin/main ($((Invoke-Git rev-parse --short origin/main))):" -ForegroundColor Cyan
if (-not $linhas) {
  Write-Host '  Nenhuma branch com trabalho que não esteja na main.' -ForegroundColor Green
} else {
  $linhas | Sort-Object -Property Atras -Descending | Format-Table -AutoSize
}

$sujo = @(Invoke-Git status --porcelain).Count
if ($sujo -gt 0) { Write-Host "Esta pasta tem $sujo arquivo(s) sem commit (o que não está no Git não existe para a outra sessão)." -ForegroundColor Yellow }
$estaAtras = [int]((Invoke-Git rev-list --count 'HEAD..origin/main'))
if ($estaAtras -gt 0) {
  Write-Host "A branch atual ($atual) está $estaAtras commit(s) atrás da main. Antes de trabalhar:  git pull --rebase origin main" -ForegroundColor Yellow
} else {
  Write-Host "A branch atual ($atual) contém a main." -ForegroundColor Green
}
Write-Host 'Quadro de quem faz o quê: docs/COORDENACAO.md' -ForegroundColor DarkGray
