"""Ficha da cliente: apagar um dado apaga mesmo, e quem deve à loja não some do cadastro.

Antes: o app deixava o campo apagado de fora do pedido (dizia "salvo" e o dado ficava) e `DELETE /customers/{id}` desativava
quem devia no crediário ou estava com peças em condicional: a dívida continuava na lista sem a ficha de quem deve."""
from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.models.conditional_shipment import ConditionalShipment
from app.models.customer import Customer
from tests.test_fiado import _aberto, _cliente, _venda
from tests.test_isolamento_clientes import _cpf
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse: limpa a loja 1 depois de cada teste)
from tests.test_troca import _cenario

pytestmark = pytest.mark.asyncio
C, R = "/api/v1/customers", "/api/v1/receivables"


async def _ativa(db, cid) -> bool:
    db.expire_all()
    return (await db.execute(select(Customer.is_active).where(Customer.id == cid))).scalar_one()


async def _deve(client, h, cid, valor="120.50"):
    r = await client.post(f"{R}/opening", headers=h, json={"customer_id": cid, "installments": [
        {"amount": valor, "due_date": (date.today() + timedelta(days=10)).isoformat()}]})
    assert r.status_code == 200, r.text
    return (await _aberto(client, h, cid))["items"][0]["id"]


async def test_campo_apagado_sai_do_cadastro_e_o_resto_fica(test_client, async_session, test_user):
    _, h, *_ = await _cenario(async_session, test_user)
    cpf = _cpf()
    r = await test_client.post(f"{C}/", headers=h, json={
        "full_name": "Cliente Ficha", "phone": "34999990011", "email": "ficha.apagar@example.com", "document_number": cpf,
        "birth_date": "1990-03-07", "address": "Rua A", "address_number": "10", "neighborhood": "Centro",
        "city": "Uberlândia", "state": "MG", "zip_code": "38400000"})
    assert r.status_code in (200, 201), r.text
    cid = r.json()["id"]

    r = await test_client.put(f"{C}/{cid}", headers=h, json={"email": None, "document_number": None, "birth_date": None, "address": None})
    assert r.status_code == 200, r.text
    d = (await test_client.get(f"{C}/{cid}", headers=h)).json()
    assert [d[k] for k in ("email", "document_number", "birth_date", "address")] == [None] * 4
    assert (d["full_name"], d["phone"], d["address_number"], d["city"], d["zip_code"]) == (
        "Cliente Ficha", "34999990011", "10", "Uberlândia", "38400000")

    # o CPF e o e-mail apagados ficam livres para outra cliente
    r = await test_client.post(f"{C}/", headers=h, json={
        "full_name": "Outra Cliente", "phone": "34999990012", "email": "ficha.apagar@example.com", "document_number": cpf})
    assert r.status_code in (200, 201), r.text


async def test_quem_deve_no_crediario_nao_e_excluida_ate_pagar(test_client, async_session, test_user):
    t_id, h, *_ = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    parcela = await _deve(test_client, h, cid)

    r = await test_client.delete(f"{C}/{cid}", headers=h)
    assert r.status_code == 409 and "R$ 120,50" in r.json()["detail"] and "Crediário" in r.json()["detail"], r.text
    r = await test_client.put(f"{C}/{cid}", headers=h, json={"is_active": False})     # a edição não é um desvio da regra
    assert r.status_code == 400 and "R$ 120,50" in r.text, r.text
    assert await _ativa(async_session, cid)

    async def paga(valor):
        r = await test_client.post(f"{R}/receive", headers=h, json={"customer_id": cid, "amount": valor, "payment_method": "pix",
                                                                    "allocations": [{"receivable_id": parcela, "amount": valor}]})
        assert r.status_code == 200, r.text

    await paga("100.00")                                                             # pagou uma parte: ainda deve 20,50
    r = await test_client.delete(f"{C}/{cid}", headers=h)
    assert r.status_code == 409 and "R$ 20,50" in r.text, r.text
    await paga("20.50")
    assert (await test_client.delete(f"{C}/{cid}", headers=h)).status_code == 204
    assert not await _ativa(async_session, cid)


async def test_divida_de_venda_trava_e_lancamento_cancelado_libera(test_client, async_session, test_user):
    t_id, h, p, va, _ = await _cenario(async_session, test_user)
    com_venda, com_antigo = await _cliente(async_session, t_id), await _cliente(async_session, t_id)
    r = await _venda(test_client, h, p, va, com_venda, [{"amount": "100.00", "payment_method": "on_account", "installments": 2,
                                                         "first_due_date": (date.today() + timedelta(days=7)).isoformat(), "interval_days": 7}])
    assert r.status_code == 201, r.text
    r = await test_client.delete(f"{C}/{com_venda}", headers=h)
    assert r.status_code == 409 and "R$ 100,00" in r.text, r.text

    parcela = await _deve(test_client, h, com_antigo)
    assert (await test_client.post(f"{R}/{parcela}/cancel", headers=h)).status_code == 200
    assert (await test_client.delete(f"{C}/{com_antigo}", headers=h)).status_code == 204


@pytest.mark.parametrize("status,esperado", [
    ("PENDING", 409), ("SENT", 409), ("OVERDUE", 409), ("RETURNED_NO_SALE", 204), ("COMPLETED_FULL_SALE", 204)])
async def test_condicional_em_aberto_trava_a_exclusao(test_client, async_session, test_user, status, esperado):
    t_id, h, *_ = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    envio = ConditionalShipment(tenant_id=t_id, customer_id=cid, status=status, shipping_address="Rua A, 10")
    async_session.add(envio)
    await async_session.commit()
    numero = envio.id
    r = await test_client.delete(f"{C}/{cid}", headers=h)
    assert r.status_code == esperado, r.text
    if esperado == 409:
        assert f"#{numero}" in r.json()["detail"]
    assert await _ativa(async_session, cid) is (esperado == 409)


async def test_divida_de_outra_cliente_nao_atrapalha(test_client, async_session, test_user):
    t_id, h, *_ = await _cenario(async_session, test_user)
    devedora, livre = await _cliente(async_session, t_id), await _cliente(async_session, t_id)
    await _deve(test_client, h, devedora)
    assert (await test_client.delete(f"{C}/{livre}", headers=h)).status_code == 204
    assert await _ativa(async_session, devedora)


async def test_vendedor_edita_a_ficha_mas_nao_tira_a_cliente_do_cadastro(test_client, async_session, test_user):
    """O DELETE já era de gerente para cima; mandar `is_active` na edição fazia o mesmo com o papel de vendedor."""
    from app.models.user import UserRole
    from tests.test_short_codes import _user
    t_id, h, *_ = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    vendedor = await _user(async_session, t_id, UserRole.SELLER)
    gerente = await _user(async_session, t_id, UserRole.MANAGER)

    r = await test_client.put(f"{C}/{cid}", headers=vendedor, json={"city": "Araguari"})
    assert r.status_code == 200, r.text
    r = await test_client.put(f"{C}/{cid}", headers=vendedor, json={"is_active": False})
    assert r.status_code == 403 and "gerente" in r.json()["detail"], r.text
    assert await _ativa(async_session, cid)
    r = await test_client.put(f"{C}/{cid}", headers=gerente, json={"is_active": False})
    assert r.status_code == 200 and not await _ativa(async_session, cid), r.text
