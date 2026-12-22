#!/usr/bin/env python3
"""Guarda de publicação: só deixa publicar quando ninguém está salvando algo e, no modo estrito, quando ninguém está usando o app.

Roda NO VPS, antes do deploy (chamado pelo GitHub Actions). Lê o access.log do nginx e olha, em tempo real:
- escritas (POST/PUT/PATCH/DELETE na API) nos últimos 120 s: alguém está lançando entrada, venda, cadastro...
  reiniciar agora derrubaria a gravação no meio;
- pessoas conectadas (IPs diferentes) nos últimos 2 min. Sem --estrita só informa; COM --estrita conta como ocupado: publicar
  recarrega o app de quem está usando (o app web troca de versão) e reinicia o backend, e a loja não pode ser interrompida.
  Quem só está com o app aberto e parado não conta: as chamadas que o app faz SOZINHO (contagem de não lidas do WhatsApp e das
  notificações a cada 30 s e 60 s, inscrição do aviso do celular) são ignoradas. Antes disso, um app aberto e parado nunca ficava
  2 min em silêncio e segurava a publicação para sempre (caso real de 17/12/2026: o celular do Victor, parado numa tela).

Quando está ocupada, a mensagem diz QUEM está segurando: aparelho (modelo e navegador), quantas leituras e gravações, e a última
chamada. O IP sai mascarado (#abcd), porque o repositório e os logs do Actions são públicos; use --ip-completo na conferência manual.

Uso:
    guarda_publicacao.py --status              # só mostra a situação; sai com 0 (livre) ou 10 (ocupado)
    guarda_publicacao.py --status --ip-completo  # idem, com o IP inteiro (só para olhar no terminal, nunca no Actions)
    guarda_publicacao.py --esperar 25          # espera até 25 min a API ficar sem escrita; 10 se não liberar
    guarda_publicacao.py --esperar 25 --estrita  # espera também ninguém estar usando o app (é o que os workflows usam);
                                                 # das 20h às 6h (Brasília) o modo estrito é relaxado: só espera parar de gravar
    FORCAR=1 guarda_publicacao.py --esperar 25 # publica mesmo assim (avisa nas mensagens)
Opções: --log CAMINHO (padrão /var/log/nginx/access.log), --janela-escrita SEGUNDOS (padrão 120).
"""
import argparse
import hashlib
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

LINE = re.compile(r'^(\S+) \S+ \S+ \[([^\]]+)\] "(\S+) (\S+) [^"]*" (\d{3}) \S+ "[^"]*" "([^"]*)"')
WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
# Chamadas que não são uma pessoa salvando algo: renovação de sessão, registro de erro do app, webhooks e verificação
IGNORED_PREFIXES = ("/api/v1/auth/refresh", "/api/v1/client-logs", "/api/v1/webhooks", "/webhooks", "/health")
IGNORED_AGENTS = ("curl", "python-requests", "python-httpx", "GitHub", "UptimeRobot", "kube-probe")
# Chamadas que o app faz SOZINHO com a pessoa parada (não são uso): não contam como "usando o app" nem como gravação.
# Aparecem num celular com o app aberto: contagem de não lidas (WhatsApp 30 s, notificações 60 s), inscrição do aviso (ao abrir)
# e a consulta do aviso de manutenção (ao abrir e a cada 60 s, mobile/hooks/useSystemNotice.ts).
AUTOMATIC_PREFIXES = (
    "/api/v1/whatsapp/unread-count",
    "/api/v1/notifications/inbox/unread-count",
    "/api/v1/notifications/web-push/",
    "/api/v1/system/notice",
)
BUSY, FREE = 10, 0
PESSOAS_JANELA = 120  # segundos sem chamada à API para a pessoa deixar de contar como "usando o app" (era 300)
MAX_QUEM = 5  # quantas pessoas a mensagem lista (as outras viram "e mais N")
# À noite (20h às 6h, horário de Brasília) a loja está fechada: a guarda deixa de exigir "ninguém usando o app" (modo estrito)
# e só espera ninguém estar GRAVANDO. Pedido do Victor em 11/11/2026. Brasília é UTC-3 fixo (sem horário de verão).
NOITE_INICIO, NOITE_FIM = 20, 6


def eh_noite(now: float) -> bool:
    hora = datetime.fromtimestamp(now - 3 * 3600, tz=timezone.utc).hour
    return hora >= NOITE_INICIO or hora < NOITE_FIM


def parse_time(stamp: str) -> float:
    return datetime.strptime(stamp, "%d/%b/%Y:%H:%M:%S %z").timestamp()


def read_tail(path: str, max_bytes: int = 4_000_000) -> list:
    with open(path, "rb") as f:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        f.seek(max(0, size - max_bytes))
        data = f.read().decode("utf-8", errors="replace")
    return data.splitlines()


def aparelho(agent: str) -> str:
    """Modelo e navegador a partir do user-agent: 'Pixel 10 (Android 16), Edge', 'iPhone, Safari', 'computador Windows, Chrome'."""
    a = agent or ""
    android = re.search(r"Android ([\d.]+); ([^;)]+)", a)
    if android:
        so = f"{android.group(2).strip()} (Android {android.group(1)})"
    elif "iPhone" in a:
        so = "iPhone"
    elif "iPad" in a:
        so = "iPad"
    elif "Windows" in a:
        so = "computador Windows"
    elif "Macintosh" in a:
        so = "Mac"
    elif "Linux" in a:
        so = "Linux"
    else:
        so = "aparelho desconhecido"
    if "Edg" in a:
        nav = "Edge"
    elif "Firefox" in a or "FxiOS" in a:
        nav = "Firefox"
    elif "Chrome" in a or "CriOS" in a:
        nav = "Chrome"
    elif "Safari" in a:
        nav = "Safari"
    else:
        nav = ""
    return f"{so}, {nav}" if nav else so


def quem_id(ip: str) -> str:
    """Identificador curto e sem o IP (#abcd): dá para distinguir aparelhos no log público sem expor o endereço."""
    return "#" + hashlib.sha256(ip.encode()).hexdigest()[:4]


def _n(n: int, um: str, varios: str) -> str:
    return f"{n} {um if n == 1 else varios}"


def activity(lines: list, now: float, write_window: int = 120, people_window: int = PESSOAS_JANELA) -> dict:
    writes, ips, quem, so_automatico = [], set(), {}, set()
    for line in lines:
        m = LINE.match(line)
        if not m:
            continue
        ip, stamp, method, path, status, agent = m.groups()
        if not path.startswith("/api/v1/") or path.startswith(IGNORED_PREFIXES):
            continue
        if any(a.lower() in agent.lower() for a in IGNORED_AGENTS) or ip in ("127.0.0.1", "::1"):
            continue
        try:
            age = now - parse_time(stamp)
        except ValueError:
            continue
        if age < 0 or age > people_window:
            continue
        limpo = path.split("?")[0]
        if limpo.startswith(AUTOMATIC_PREFIXES):
            so_automatico.add(ip)  # app aberto fazendo o que faz sozinho: não é uso
            continue
        ips.add(ip)
        p = quem.setdefault(ip, {"ip": ip, "id": quem_id(ip), "aparelho": aparelho(agent), "leituras": 0, "gravacoes": 0, "ultima": None})
        chamada = (int(age), method, limpo)
        if method in WRITE_METHODS and age <= write_window:
            writes.append(chamada)
            p["gravacoes"] += 1
        elif method in ("GET", "HEAD"):
            p["leituras"] += 1
        # a última chamada de verdade: o OPTIONS (pré-verificação do navegador) só entra se não houver outra
        if p["ultima"] is None or (method == "OPTIONS", chamada[0]) < (p["ultima"][1] == "OPTIONS", p["ultima"][0]):
            p["ultima"] = chamada
    writes.sort()
    pessoas = sorted(quem.values(), key=lambda p: p["ultima"][0])
    return {"writes": writes, "people": len(ips), "quem": pessoas, "parados": len(so_automatico - ips)}


def _quem(info: dict, mostrar_ip: bool) -> str:
    pessoas = info.get("quem", [])
    partes = []
    for p in pessoas[:MAX_QUEM]:
        ident = p["ip"] if mostrar_ip else p["id"]
        idade, metodo, caminho = p["ultima"]
        partes.append(
            f"{ident} {p['aparelho']}: {_n(p['leituras'], 'leitura', 'leituras')}, "
            f"{_n(p['gravacoes'], 'gravação', 'gravações')}, última há {idade}s ({metodo} {caminho})"
        )
    if len(pessoas) > MAX_QUEM:
        partes.append(f"e mais {len(pessoas) - MAX_QUEM}")
    return ("Quem: " + " | ".join(partes) + ".") if partes else ""


def _parados(info: dict) -> str:
    n = info.get("parados", 0)
    if not n:
        return ""
    return f"Ignorado: {_n(n, 'aparelho', 'aparelhos')} com o app aberto e parado (só chamadas automáticas)."


def report(info: dict, write_window: int, estrita: bool = False, mostrar_ip: bool = False) -> str:
    n = len(info["writes"])
    if not n and estrita and info["people"]:
        base = (f"OCUPADO: {info['people']} pessoa(s) usando o app nos últimos 2 min (publicação estrita: só com o app parado); "
                f"nenhuma gravação nos últimos {write_window}s.")
    elif n:
        ultimo = info["writes"][0]
        base = (f"OCUPADO: {n} gravação(ões) nos últimos {write_window}s (a última há {ultimo[0]}s: {ultimo[1]} {ultimo[2]}); "
                f"{info['people']} pessoa(s) conectada(s) nos últimos 2 min.")
    else:
        base = f"LIVRE: nenhuma gravação nos últimos {write_window}s; {info['people']} pessoa(s) conectada(s) nos últimos 2 min."
    return " ".join(x for x in (base, _quem(info, mostrar_ip), _parados(info)) if x)


def check(log: str, write_window: int, estrita: bool = False, now: float = None, mostrar_ip: bool = False) -> tuple:
    now = time.time() if now is None else now
    if estrita and eh_noite(now):
        estrita = False
    info = activity(read_tail(log), now, write_window)
    busy = bool(info["writes"]) or (estrita and info["people"] > 0)
    return (BUSY if busy else FREE), report(info, write_window, estrita, mostrar_ip)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--status", action="store_true")
    p.add_argument("--esperar", type=int, default=0, metavar="MINUTOS")
    p.add_argument("--log", default="/var/log/nginx/access.log")
    p.add_argument("--janela-escrita", type=int, default=120)
    p.add_argument("--estrita", action="store_true", help="também espera ninguém estar usando o app (últimos 2 min)")
    p.add_argument("--ip-completo", action="store_true", help="mostra o IP inteiro em vez de #abcd (só para olhar no terminal)")
    a = p.parse_args()
    force = os.environ.get("FORCAR") == "1"
    estrita = a.estrita or os.environ.get("GUARDA_ESTRITA") == "1"

    code, msg = check(a.log, a.janela_escrita, estrita, mostrar_ip=a.ip_completo)
    print(msg, flush=True)
    if code == BUSY and force and not a.status:
        # FORCAR=1 = o dono mandou publicar agora: NÃO espera os minutos da guarda (antes só publicava depois de esperar tudo)
        print("FORCAR=1: publicando AGORA mesmo com gente usando o app (sem esperar).", flush=True)
        return FREE
    if code == FREE or a.status and not a.esperar:
        return code if not force else FREE
    deadline = time.time() + a.esperar * 60
    while code == BUSY and time.time() < deadline:
        time.sleep(15)
        code, msg = check(a.log, a.janela_escrita, estrita, mostrar_ip=a.ip_completo)
        print(time.strftime("%H:%M:%S"), msg, flush=True)
    if code == BUSY:
        if force:
            print("FORCAR=1: publicando mesmo com gente usando o app.", flush=True)
            return FREE
        print(f"Adiado: ainda há gente {'usando o app' if estrita else 'gravando'} depois de {a.esperar} min. Rode de novo quando liberar.", flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
