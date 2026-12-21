"""Aviso de manutenção para todos os usuários: rota pública, só o aviso que vale agora, nada de dado interno."""
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import delete

from app.core.database import get_db_unscoped
from app.main import app
from app.models.system_notice import SystemNotice

pytestmark = pytest.mark.asyncio

URL = "/api/v1/system/notice"


def _agora() -> datetime:
    return datetime.now(timezone.utc)


def _aviso(**kw) -> SystemNotice:
    base = dict(
        kind="maintenance", message=None, expected_minutes=2, is_active=True,
        starts_at=_agora() - timedelta(hours=1), scheduled_at=_agora() + timedelta(hours=2),
        ends_at=_agora() + timedelta(hours=3),
    )
    base.update(kw)
    return SystemNotice(**base)


@pytest_asyncio.fixture(autouse=True)
async def _limpa_avisos(async_session):
    await async_session.execute(delete(SystemNotice))
    await async_session.commit()
    yield
    await async_session.execute(delete(SystemNotice))
    await async_session.commit()


async def _grava(async_session, *avisos):
    for a in avisos:
        async_session.add(a)
    await async_session.commit()


async def test_sem_aviso_devolve_nulo_e_sem_pedir_login(test_client):
    r = await test_client.get(URL)  # sem token, sem loja: é pública
    assert r.status_code == 200
    assert r.json() == {"notice": None}
    assert r.headers["cache-control"] == "no-store"


async def test_aviso_valendo_agora_aparece_com_horarios_em_utc(test_client, async_session):
    marcado = (_agora() + timedelta(hours=2)).replace(microsecond=0)
    await _grava(async_session, _aviso(scheduled_at=marcado, expected_minutes=3, message="Troca do servidor."))
    r = await test_client.get(URL)
    assert r.status_code == 200
    n = r.json()["notice"]
    assert n["kind"] == "maintenance"
    assert n["expected_minutes"] == 3
    assert n["message"] == "Troca do servidor."
    # o horário volta com fuso explícito (UTC), para o app converter certo no aparelho
    depois = datetime.fromisoformat(n["scheduled_at"].replace("Z", "+00:00"))
    assert depois.tzinfo is not None
    assert depois == marcado


async def test_so_devolve_campos_da_tela(test_client, async_session):
    await _grava(async_session, _aviso())
    n = (await test_client.get(URL)).json()["notice"]
    assert set(n) == {"id", "kind", "message", "scheduled_at", "expected_minutes", "ends_at"}


@pytest.mark.parametrize("nome,kw", [
    ("ainda nao comecou", dict(starts_at=_agora() + timedelta(minutes=30))),
    ("ja acabou", dict(ends_at=_agora() - timedelta(minutes=1))),
    ("cancelado", dict(is_active=False)),
])
async def test_aviso_fora_da_janela_ou_cancelado_nao_aparece(test_client, async_session, nome, kw):
    await _grava(async_session, _aviso(**kw))
    assert (await test_client.get(URL)).json() == {"notice": None}, nome


async def test_com_varios_vale_o_de_hora_mais_proxima(test_client, async_session):
    longe = _aviso(scheduled_at=_agora() + timedelta(hours=10), message="longe")
    perto = _aviso(scheduled_at=_agora() + timedelta(hours=1), message="perto")
    await _grava(async_session, longe, perto)
    assert (await test_client.get(URL)).json()["notice"]["message"] == "perto"


async def test_texto_vazio_vira_nulo_para_o_app_usar_o_padrao(test_client, async_session):
    await _grava(async_session, _aviso(message=""))
    assert (await test_client.get(URL)).json()["notice"]["message"] is None


async def test_servidor_reiniciado_depois_da_hora_marcada_encerra_o_aviso(test_client, async_session, monkeypatch):
    """Depois do reinício a manutenção já aconteceu: quem recarrega a página não pode ver "Manutenção começando"."""
    from app.api.v1.endpoints import system_notice as rota

    marcado = _agora() + timedelta(hours=2)
    await _grava(async_session, _aviso(scheduled_at=marcado, ends_at=marcado + timedelta(minutes=12)))
    # servidor subiu ANTES da hora marcada (ex.: publicação às 20:30 para uma manutenção às 21:00): o aviso continua
    monkeypatch.setattr(rota, "_PROCESS_STARTED_AT", marcado - timedelta(minutes=30))
    assert (await test_client.get(URL)).json()["notice"] is not None
    # servidor subiu DEPOIS da hora marcada (o reinício das 21:00): o aviso acabou
    monkeypatch.setattr(rota, "_PROCESS_STARTED_AT", marcado + timedelta(minutes=1))
    assert (await test_client.get(URL)).json() == {"notice": None}


async def test_falha_do_banco_nao_vira_erro_500(test_client):
    class _SessaoQuebrada:
        async def execute(self, *a, **k):
            raise RuntimeError("banco fora")

    async def _quebrada():
        yield _SessaoQuebrada()

    app.dependency_overrides[get_db_unscoped] = _quebrada
    try:
        r = await test_client.get(URL)
    finally:
        app.dependency_overrides.pop(get_db_unscoped, None)
    assert r.status_code == 200
    assert r.json() == {"notice": None}
