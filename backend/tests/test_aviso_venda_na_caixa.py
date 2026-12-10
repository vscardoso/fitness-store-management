"""Venda nova aparece na caixa de Notificações do app (10/12/2026).

Antes a venda só virava aviso no celular (push) e não ficava na lista da tela Notificações: a dona abria a tela e não via a
venda que acabara de chegar. Agora cada venda grava um aviso na caixa, só para admin e gerente (como o push): caixa e
vendedor usam a mesma tela mas não veem valor de venda nem quem vendeu.
"""
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.models.notification import AppNotification
from app.models.user import UserRole
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)
from tests.test_short_codes import _user
from tests.test_troca import _cenario

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def _vender(client, h, p, v, qtd=1, preco="100.00"):
    r = await client.post(f"{API}/sales/", headers=h, json={
        "payment_method": "cash",
        "items": [{"product_id": p.id, "variant_id": v.id, "quantity": qtd, "unit_price": preco}],
        "payments": [{"amount": str(float(preco) * qtd), "payment_method": "cash"}]})
    assert r.status_code in (200, 201), r.text
    return r.json()["id"]


def _vendas(lista):
    return [n for n in lista if n["kind"] == "sale"]


async def test_venda_aparece_na_caixa_com_a_rota_da_venda(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    sale_id = await _vender(test_client, h, p, va, qtd=2)

    lista = (await test_client.get(f"{API}/notifications/inbox", headers=h)).json()
    avisos = _vendas(lista)
    assert len(avisos) == 1
    a = avisos[0]
    assert a["title"] == "Venda nova: R$ 200,00"
    assert a["body"].startswith("2 peças · ")
    assert a["route"] == f"/sales/{sale_id}"            # o toque abre a venda
    assert a["is_read"] is False and a["product_id"] is None
    # o selo de não lidas conta a venda
    n = (await test_client.get(f"{API}/notifications/inbox/unread-count", headers=h)).json()["count"]
    assert n >= 1
    # o aviso já saiu como push: o job de estoque não manda de novo
    linha = (await async_session.execute(select(AppNotification).where(AppNotification.dedupe_key == f"sale:{sale_id}"))).scalar_one()
    assert linha.push_sent is True


async def test_uma_peca_fica_no_singular(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _vender(test_client, h, p, va, qtd=1)
    a = _vendas((await test_client.get(f"{API}/notifications/inbox", headers=h)).json())[0]
    assert a["body"].startswith("1 peça · ")


async def test_cada_venda_um_aviso_sem_duplicar(test_client, async_session, test_user):
    from app.services.app_notification_service import AppNotificationService
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    s1 = await _vender(test_client, h, p, va)
    s2 = await _vender(test_client, h, p, vb)
    # gravar de novo a mesma venda (reprocesso) não cria outro aviso
    await AppNotificationService().record_sale(async_session, t_id, s1, "Venda nova: R$ 100,00", "1 peça · Admin")
    chaves = sorted(n["route"] for n in _vendas((await test_client.get(f"{API}/notifications/inbox", headers=h)).json()))
    assert chaves == sorted([f"/sales/{s1}", f"/sales/{s2}"])


async def test_vendedor_e_caixa_nao_veem_aviso_de_venda(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    vendedor = await _user(async_session, t_id, UserRole.SELLER)
    caixa = await _user(async_session, t_id, UserRole.CASHIER)
    gerente = await _user(async_session, t_id, UserRole.MANAGER)
    sale_id = await _vender(test_client, h, p, va, qtd=3)
    aviso_id = _vendas((await test_client.get(f"{API}/notifications/inbox", headers=h)).json())[0]["id"]

    for quem, ve in ((h, True), (gerente, True), (vendedor, False), (caixa, False)):
        lista = (await test_client.get(f"{API}/notifications/inbox", headers=quem)).json()
        assert bool(_vendas(lista)) is ve, (quem, lista)

    # o selo de quem não vê não conta a venda; o de quem vê, conta
    sem = (await test_client.get(f"{API}/notifications/inbox/unread-count", headers=vendedor)).json()["count"]
    com = (await test_client.get(f"{API}/notifications/inbox/unread-count", headers=h)).json()["count"]
    assert com == sem + 1

    # vendedor não consegue ler nem marcar o aviso de venda por id
    r = await test_client.post(f"{API}/notifications/inbox/{aviso_id}/read", headers=vendedor)
    assert r.status_code == 404
    # "marcar todas como lidas" do vendedor não apaga o aviso que o dono ainda não viu
    await test_client.post(f"{API}/notifications/inbox/read-all", headers=caixa)
    assert _vendas((await test_client.get(f"{API}/notifications/inbox", headers=h)).json())[0]["is_read"] is False
    # o gerente marca e some das não lidas
    r = await test_client.post(f"{API}/notifications/inbox/{aviso_id}/read", headers=gerente)
    assert r.status_code == 200 and r.json()["route"] == f"/sales/{sale_id}"


async def test_aviso_de_venda_velho_sai_da_lista(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    velha = await _vender(test_client, h, p, va)
    await async_session.execute(update(AppNotification).where(AppNotification.dedupe_key == f"sale:{velha}")
                                .values(created_at=datetime.utcnow() - timedelta(days=15)))
    await async_session.commit()
    nova = await _vender(test_client, h, p, vb)           # gravar a nova limpa as de mais de 14 dias
    rotas = [n["route"] for n in _vendas((await test_client.get(f"{API}/notifications/inbox", headers=h)).json())]
    assert rotas == [f"/sales/{nova}"]
