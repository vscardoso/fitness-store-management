"""Guarda de publicação (deploy/guarda_publicacao.py): no modo estrito, gente USANDO o app conta como ocupado, não só gravação.

Caso real (10/11/2026): a guarda liberou porque a última gravação tinha passado de 120 s, mesmo com 1 pessoa conectada, e o app foi
atualizado na cara de quem estava usando.
"""
import importlib.util
import re
import time
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location("guarda", Path(__file__).resolve().parents[2] / "deploy" / "guarda_publicacao.py")
guarda = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guarda)


@pytest.fixture(autouse=True)
def _de_dia(monkeypatch):
    """Os testes do modo estrito valem de DIA; a regra da noite tem testes próprios (não depender da hora em que o teste roda)."""
    monkeypatch.setattr(guarda, "eh_noite", lambda now: False)


def _linha(ip: str, metodo: str, caminho: str, segundos_atras: int, agente: str = "Mozilla/5.0 (iPhone)") -> str:
    quando = time.gmtime(time.time() - segundos_atras)
    stamp = time.strftime("%d/%b/%Y:%H:%M:%S +0000", quando)
    return f'{ip} - - [{stamp}] "{metodo} {caminho} HTTP/2.0" 200 123 "-" "{agente}"'


def _log(tmp_path, linhas):
    p = tmp_path / "access.log"
    p.write_text("\n".join(linhas) + "\n", encoding="utf-8")
    return str(p)


def test_sem_ninguem_esta_livre_nos_dois_modos(tmp_path):
    log = _log(tmp_path, [_linha("200.1.1.1", "GET", "/api/v1/products", 3600)])
    assert guarda.check(log, 120, False)[0] == guarda.FREE
    assert guarda.check(log, 120, True)[0] == guarda.FREE


def test_pessoa_usando_sem_gravar_so_bloqueia_no_modo_estrito(tmp_path):
    log = _log(tmp_path, [_linha("200.1.1.1", "GET", "/api/v1/products", 30), _linha("200.1.1.1", "POST", "/api/v1/sales/", 138)])
    # a última gravação foi há 138 s (fora da janela de 120): o modo antigo liberava com a pessoa lá usando
    assert guarda.check(log, 120, False)[0] == guarda.FREE
    codigo, msg = guarda.check(log, 120, True)
    assert codigo == guarda.BUSY and "usando o app" in msg and "1 pessoa" in msg


def test_gravando_bloqueia_nos_dois_modos(tmp_path):
    log = _log(tmp_path, [_linha("200.1.1.1", "PUT", "/api/v1/products/1", 20)])
    assert guarda.check(log, 120, False)[0] == guarda.BUSY
    assert guarda.check(log, 120, True)[0] == guarda.BUSY


def test_quem_parou_ha_mais_de_2_minutos_nao_conta_e_robos_nao_contam(tmp_path):
    log = _log(tmp_path, [
        _linha("200.1.1.1", "GET", "/api/v1/products", 200),                                   # parou há 200 s (fora da janela de 120 s)
        _linha("200.2.2.2", "GET", "/api/v1/products", 10, agente="curl/8.0"),                  # verificação
        _linha("200.3.3.3", "POST", "/api/v1/auth/refresh", 10),                                # renovação de sessão
        _linha("200.4.4.4", "POST", "/api/v1/client-logs", 10),                                 # registro de erro do app
    ])
    assert guarda.check(log, 120, True)[0] == guarda.FREE


@pytest.mark.parametrize("ips,esperado", [(1, 1), (3, 3)])
def test_conta_pessoas_por_ip(tmp_path, ips, esperado):
    log = _log(tmp_path, [_linha(f"200.0.0.{i}", "GET", "/api/v1/products", 20) for i in range(1, ips + 1)])
    codigo, msg = guarda.check(log, 120, True)
    assert codigo == guarda.BUSY and f"{esperado} pessoa" in msg


def test_eh_noite_das_20h_as_6h_de_brasilia():
    import datetime as dt
    def utc(h):  # hora UTC -> timestamp; Brasília = UTC-3
        return dt.datetime(2026, 11, 11, h, 0, tzinfo=dt.timezone.utc).timestamp()
    real = importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(real)
    assert real.eh_noite(utc(23)) is True      # 20h em Brasília
    assert real.eh_noite(utc(22)) is False     # 19h
    assert real.eh_noite(utc(2)) is True       # 23h do dia anterior
    assert real.eh_noite(utc(8)) is True       # 5h
    assert real.eh_noite(utc(9)) is False      # 6h


PIXEL = ("Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) "
         "Chrome/159.0.0.0 Mobile Safari/537.36 Edg/159.0.0.0")


def _app_aberto_parado(ip="179.221.151.183", agente=PIXEL):
    """O que um celular com o app aberto e ninguém tocando faz sozinho (caso real de 17/12/2026, linha do tempo do log do nginx)."""
    linhas = [_linha(ip, "GET", "/api/v1/whatsapp/unread-count", s, agente) for s in (10, 40, 70, 100)]
    linhas += [_linha(ip, "GET", "/api/v1/notifications/inbox/unread-count?x=1", 55, agente),
               _linha(ip, "GET", "/api/v1/notifications/web-push/key", 60, agente),
               _linha(ip, "POST", "/api/v1/notifications/web-push/subscribe", 20, agente)]
    # aviso de manutenção: o app consulta sozinho a cada minuto (segurou a publicação em 22/12/2026)
    linhas += [_linha(ip, "GET", "/api/v1/system/notice", s, agente) for s in (19, 79)]
    return linhas


def test_app_aberto_e_parado_nao_segura_a_publicacao_nem_conta_como_gravacao(tmp_path):
    log = _log(tmp_path, _app_aberto_parado())
    for estrita in (True, False):
        codigo, msg = guarda.check(log, 120, estrita)
        assert codigo == guarda.FREE, msg
        assert "0 pessoa" in msg and "nenhuma gravação" in msg
        assert "Ignorado: 1 aparelho com o app aberto e parado" in msg
        assert "Quem:" not in msg


def test_app_parado_mais_uma_consulta_de_verdade_continua_bloqueando_e_mostra_quem(tmp_path):
    log = _log(tmp_path, _app_aberto_parado() + [
        _linha("179.221.151.183", "GET", "/api/v1/dashboard/stats", 50, PIXEL),
        _linha("179.221.151.183", "GET", "/api/v1/sales/", 30, PIXEL),
        _linha("179.221.151.183", "OPTIONS", "/api/v1/sales/", 31, PIXEL),
    ])
    codigo, msg = guarda.check(log, 120, True)
    assert codigo == guarda.BUSY and "1 pessoa" in msg and "usando o app" in msg
    assert "Pixel 10 (Android 16), Edge" in msg
    assert "2 leituras, 0 gravações" in msg                       # o OPTIONS (pré-verificação) não é leitura
    assert re.search(r"última há \d+s \(GET /api/v1/sales/\)", msg)   # a última chamada de verdade (não o OPTIONS), sem querystring
    assert "179.221.151.183" not in msg and guarda.quem_id("179.221.151.183") in msg   # IP mascarado (repositório público)
    assert "Ignorado" not in msg                                  # esse aparelho está em uso, não parado
    codigo, completo = guarda.check(log, 120, True, mostrar_ip=True)
    assert "179.221.151.183 Pixel 10" in completo and "#" not in completo.split("Quem:")[1]


def test_gravacao_de_verdade_continua_bloqueando_nos_dois_modos_e_aparece_em_quem(tmp_path):
    log = _log(tmp_path, _app_aberto_parado() + [_linha("200.9.9.9", "POST", "/api/v1/sales/", 20, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1")])
    for estrita in (True, False):
        codigo, msg = guarda.check(log, 120, estrita)
        assert codigo == guarda.BUSY
        assert "1 gravação(ões)" in msg and "POST /api/v1/sales/" in msg
        assert re.search(r"iPhone, Safari: 0 leituras, 1 gravação, última há \d+s \(POST /api/v1/sales/\)", msg)
        assert "Ignorado: 1 aparelho" in msg                      # o celular parado segue ignorado, só o iPhone segura


def test_varias_pessoas_listam_ate_cinco_e_resumem_o_resto(tmp_path):
    log = _log(tmp_path, [_linha(f"200.0.0.{i}", "GET", "/api/v1/products", 10 + i) for i in range(1, 8)])
    codigo, msg = guarda.check(log, 120, True)
    assert codigo == guarda.BUSY and "7 pessoa" in msg
    assert msg.count(" leitura,") == 5 and "e mais 2." in msg


@pytest.mark.parametrize("agente,esperado", [
    (PIXEL, "Pixel 10 (Android 16), Edge"),
    ("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36", "K (Android 10), Chrome"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1", "iPhone, Safari"),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/150.0.0.0 Safari/537.36", "computador Windows, Chrome"),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/130.0", "Mac, Firefox"),
    ("", "aparelho desconhecido"),
])
def test_aparelho_a_partir_do_user_agent(agente, esperado):
    assert guarda.aparelho(agente) == esperado


def test_a_noite_pessoa_usando_nao_bloqueia_mas_gravando_bloqueia(tmp_path, monkeypatch):
    monkeypatch.setattr(guarda, "eh_noite", lambda now: True)
    so_usando = _log(tmp_path, [_linha("200.1.1.1", "GET", "/api/v1/products", 30)])
    assert guarda.check(so_usando, 120, True)[0] == guarda.FREE
    gravando = tmp_path / "g.log"
    gravando.write_text(_linha("200.1.1.1", "POST", "/api/v1/sales/", 20) + "\n", encoding="utf-8")
    assert guarda.check(str(gravando), 120, True)[0] == guarda.BUSY
