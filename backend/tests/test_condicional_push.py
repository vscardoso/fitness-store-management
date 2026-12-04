"""Aviso no celular sobre condicionais (Web Push): vence hoje, atrasado (1 por dia), não saiu; sem repetir; 8h às 21h."""
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.models.conditional_shipment import ConditionalShipment
from app.models.notification import AppNotification
from app.services.conditional_push_service import run_conditional_push
from tests.test_condicional import (  # noqa: F401  (fixtures autouse de limpeza)
    _cenario, _cliente, _criar, _enviar, _item, _limpa_vendas_e_envios,
)
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401

pytestmark = pytest.mark.asyncio

# 04/12/2026 13:00 UTC = 10:00 em Brasília (dentro da janela)
AGORA = datetime(2026, 12, 4, 13, 0, 0)


class _Envio:
    def __init__(self):
        self.calls = []

    async def __call__(self, tenant_id, title, body, url="/", *, roles=(), tag=None, **_):
        self.calls.append({"tenant": tenant_id, "title": title, "body": body, "url": url, "roles": tuple(roles), "tag": tag})
        return {"sent": 1}


async def _limpa_avisos(db, t_id):
    from sqlalchemy import delete
    await db.execute(delete(AppNotification).where(AppNotification.tenant_id == t_id, AppNotification.kind == "conditional"))
    await db.commit()


async def _envio(test_client, async_session, test_user, *, sent=True, **datas):
    ids, h = await _cenario(async_session, test_user)
    cid = await _cliente(test_client, h)
    s = await _criar(test_client, h, cid, [_item(ids, 1)])
    if sent:
        await _enviar(test_client, h, s["id"])
    if datas:
        await async_session.execute(update(ConditionalShipment).where(ConditionalShipment.id == s["id"]).values(**datas))
        await async_session.commit()
    await _limpa_avisos(async_session, ids.t)
    # deixa só este envio "aberto" na loja de teste (outros testes podem ter deixado envios)
    await async_session.execute(update(ConditionalShipment).where(
        ConditionalShipment.tenant_id == ids.t, ConditionalShipment.id != s["id"]).values(is_active=False))
    await async_session.commit()
    return ids, s["id"]


async def test_atrasado_avisa_uma_vez_por_dia_e_abre_o_envio(test_client, async_session, test_user):
    ids, sid = await _envio(test_client, async_session, test_user, deadline=AGORA - timedelta(days=2))
    envio = _Envio()
    r = await run_conditional_push(async_session, now_utc=AGORA, tenant_id=ids.t, send=envio)
    assert r["alerts"] == 1 and len(envio.calls) == 1
    c = envio.calls[0]
    assert c["title"].startswith("Condicional atrasado:") and "atrasado há 2 dias" in c["body"]
    assert c["url"] == f"/conditional/{sid}" and c["tag"] == f"cond-{sid}" and c["tenant"] == ids.t
    assert set(c["roles"]) == {"admin", "manager", "seller"}
    # mesma rodada de novo (15 min depois): não repete
    await run_conditional_push(async_session, now_utc=AGORA + timedelta(minutes=15), tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1
    # no dia seguinte avisa de novo, porque continua atrasado
    await run_conditional_push(async_session, now_utc=AGORA + timedelta(days=1), tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 2 and "atrasado há 3 dias" in envio.calls[1]["body"]
    # não aparece na Central de avisos (lista e contador só olham alertas ativos)
    vis = (await async_session.execute(select(AppNotification).where(
        AppNotification.tenant_id == ids.t, AppNotification.kind == "conditional", AppNotification.is_active == True))).all()  # noqa: E712
    assert vis == []


async def test_vence_hoje_avisa_uma_vez_e_some_quando_volta(test_client, async_session, test_user):
    ids, sid = await _envio(test_client, async_session, test_user, deadline=AGORA + timedelta(hours=5))  # 15h de Brasília
    envio = _Envio()
    await run_conditional_push(async_session, now_utc=AGORA, tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1 and envio.calls[0]["title"].startswith("Condicional vence hoje:")
    assert "15:00" in envio.calls[0]["body"]
    await run_conditional_push(async_session, now_utc=AGORA + timedelta(hours=1), tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1
    # devolvido: nada mais
    await async_session.execute(update(ConditionalShipment).where(ConditionalShipment.id == sid).values(status="RETURNED_NO_SALE"))
    await async_session.commit()
    await run_conditional_push(async_session, now_utc=AGORA + timedelta(days=1), tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1


async def test_prazo_amanha_nao_avisa(test_client, async_session, test_user):
    ids, sid = await _envio(test_client, async_session, test_user, deadline=AGORA + timedelta(days=1, hours=2))
    envio = _Envio()
    r = await run_conditional_push(async_session, now_utc=AGORA, tenant_id=ids.t, send=envio)
    assert envio.calls == [] and not r.get("alerts")


async def test_nao_saiu_na_hora_avisa(test_client, async_session, test_user):
    ids, sid = await _envio(test_client, async_session, test_user, sent=False, departure_datetime=AGORA - timedelta(hours=1))
    envio = _Envio()
    await run_conditional_push(async_session, now_utc=AGORA, tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1 and envio.calls[0]["title"].startswith("Condicional não saiu:")
    await run_conditional_push(async_session, now_utc=AGORA + timedelta(hours=2), tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1


async def test_fora_do_horario_nao_manda_e_manda_as_8h(test_client, async_session, test_user):
    ids, sid = await _envio(test_client, async_session, test_user, deadline=AGORA - timedelta(days=1))
    envio = _Envio()
    madrugada = datetime(2026, 12, 4, 5, 0, 0)          # 02:00 em Brasília
    r = await run_conditional_push(async_session, now_utc=madrugada, tenant_id=ids.t, send=envio)
    assert r.get("skipped") == "fora do horário" and envio.calls == []
    oito = datetime(2026, 12, 4, 11, 0, 0)              # 08:00 em Brasília
    await run_conditional_push(async_session, now_utc=oito, tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1


async def test_varios_na_mesma_rodada_viram_um_aviso(test_client, async_session, test_user):
    ids, sid1 = await _envio(test_client, async_session, test_user, deadline=AGORA - timedelta(days=1))
    # segundo envio na mesma loja, vencendo hoje
    from tests.test_condicional import _cliente as cli, _criar as criar, _enviar as enviar, _item as item
    h = {"Authorization": (await _token(async_session, test_user))}
    cid = await cli(test_client, h)
    s2 = await criar(test_client, h, cid, [item(ids, 1)])
    await enviar(test_client, h, s2["id"])
    await async_session.execute(update(ConditionalShipment).where(ConditionalShipment.id.in_([sid1, s2["id"]])).values(is_active=True))
    await async_session.execute(update(ConditionalShipment).where(ConditionalShipment.id == s2["id"]).values(deadline=AGORA + timedelta(hours=3)))
    await async_session.commit()
    envio = _Envio()
    await run_conditional_push(async_session, now_utc=AGORA, tenant_id=ids.t, send=envio)
    assert len(envio.calls) == 1
    c = envio.calls[0]
    assert c["title"] == "2 condicionais precisam de atenção" and c["url"] == "/conditional"
    assert "(atrasado)" in c["body"] and "(vence hoje)" in c["body"]


async def _token(db, test_user):
    from tests.test_lot_costs import _loja_api
    _, token, _ = await _loja_api(db, test_user)
    return f"Bearer {token}"
