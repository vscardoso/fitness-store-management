"""Gasto de lote: o que ele faz no custo das peças (GET /expenses/lot-effect) e o código do lote na despesa.

A prova é uma conta feita à parte, em Python, sobre as peças do lote, e depois o rateio REAL (despesa lançada de verdade):
o que a prévia promete para as peças em estoque tem que ser o que o servidor grava em `extra_unit_cost`."""
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

import pytest
from sqlalchemy import select

from tests.test_lot_costs import _limpa_loja_1, _loja, _loja_api, _lote, _produto  # noqa: F401  (fixture autouse)

pytestmark = pytest.mark.asyncio
D = Decimal
CENT = D("0.01")


def _c(v: Decimal) -> Decimal:
    return v.quantize(CENT, rounding=ROUND_HALF_UP)


async def _lote_com_saidas(db, t_id, cat):
    """Três produtos de custos diferentes; algumas peças já saíram (quantity_remaining menor que a recebida)."""
    from app.models.entry_item import EntryItem
    p1, v1 = await _produto(db, t_id, cat, "A")
    p2, v2 = await _produto(db, t_id, cat, "B")
    p3, v3 = await _produto(db, t_id, cat, "C")
    lote = await _lote(db, t_id, [(v1, p1, 10, "100.00"), (v2, p2, 6, "50.00"), (v3, p3, 4, "12.50")])
    itens = (await db.execute(select(EntryItem).where(EntryItem.entry_id == lote.id).order_by(EntryItem.id))).scalars().all()
    itens[0].quantity_remaining = 7    # saíram 3 de 10
    itens[1].quantity_remaining = 0    # saíram as 6
    itens[2].quantity_remaining = 4    # nenhuma saiu
    await db.commit()
    return lote.id, [(i.quantity_received, i.quantity_remaining, i.unit_cost) for i in itens]


def _conta_a_parte(itens, valor: Decimal):
    """Livro próprio: parte do valor proporcional ao custo de cada peça; separa as que ficaram das que saíram."""
    mercadoria = sum(D(q) * c for q, _, c in itens)
    em_estoque = sum(D(r) * c for _, r, c in itens) * valor / mercadoria
    return _c(em_estoque), valor - _c(em_estoque), _c(valor / mercadoria * 100)


async def test_efeito_bate_com_a_conta_a_parte_e_com_o_rateio_real(test_client, async_session, test_user):
    t_id, token, cat = await _loja_api(async_session, test_user)
    h = {"Authorization": f"Bearer {token}"}
    lote_id, itens = await _lote_com_saidas(async_session, t_id, cat)
    valor = D("116.55")

    r = await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"stock_entry_id": lote_id, "amount": "116.55"})
    assert r.status_code == 200, r.text
    e = r.json()
    em_estoque, saiu, pct = _conta_a_parte(itens, valor)
    assert D(str(e["amount"])) == valor
    assert e["units_total"] == 20 and e["units_in_stock"] == 11 and e["units_out"] == 9
    # o servidor arredonda peça a peça (4 casas): a diferença para a conta direta é de centavos, nunca mais
    assert abs(D(str(e["in_stock_amount"])) - em_estoque) <= CENT, (e, em_estoque)
    assert D(str(e["in_stock_amount"])) + D(str(e["out_amount"])) == valor          # a conta fecha, sempre
    assert abs(D(str(e["out_amount"])) - saiu) <= CENT
    assert D(str(e["pct_of_goods"])) == pct
    assert e["entry_code"].startswith("LOTE-")
    # nada foi gravado: o custo das peças continua sem frete
    from app.models.entry_item import EntryItem
    extras = (await async_session.execute(select(EntryItem.extra_unit_cost).where(EntryItem.entry_id == lote_id))).scalars().all()
    assert all(D(str(x or 0)) == 0 for x in extras)

    # lançando de verdade, o rateio grava nas peças em estoque o que a prévia prometeu
    rr = await test_client.post("/api/v1/expenses", headers=h, json={
        "amount": "116.55", "description": "Despesa de viagem", "expense_date": date.today().isoformat(), "stock_entry_id": lote_id})
    assert rr.status_code == 201, rr.text
    async_session.expire_all()
    rows = (await async_session.execute(select(EntryItem).where(EntryItem.entry_id == lote_id))).scalars().all()
    real_em_estoque = sum(D(r_.quantity_remaining) * D(str(r_.extra_unit_cost)) for r_ in rows)
    assert abs(real_em_estoque - D(str(e["in_stock_amount"]))) <= CENT, (real_em_estoque, e)


async def test_efeito_sem_peca_em_estoque_tudo_cai_nas_que_ja_sairam(test_client, async_session, test_user):
    from app.models.entry_item import EntryItem
    t_id, token, cat = await _loja_api(async_session, test_user)
    h = {"Authorization": f"Bearer {token}"}
    p, v = await _produto(async_session, t_id, cat, "X")
    lote = await _lote(async_session, t_id, [(v, p, 5, "40.00")])
    for i in (await async_session.execute(select(EntryItem).where(EntryItem.entry_id == lote.id))).scalars().all():
        i.quantity_remaining = 0
    await async_session.commit()
    e = (await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"stock_entry_id": lote.id, "amount": "30"})).json()
    assert D(str(e["in_stock_amount"])) == 0 and D(str(e["out_amount"])) == D("30")
    assert e["units_in_stock"] == 0 and e["units_out"] == 5


async def test_efeito_nao_depende_do_desconto_do_fornecedor(test_client, async_session, test_user):
    t_id, token, cat = await _loja_api(async_session, test_user)
    h = {"Authorization": f"Bearer {token}"}
    p, v = await _produto(async_session, t_id, cat, "X")
    lote = await _lote(async_session, t_id, [(v, p, 10, "100.00")])
    lote.discount_amount = D("200.00")
    await async_session.commit()
    e = (await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"stock_entry_id": lote.id, "amount": "50"})).json()
    # 10 peças em estoque: o frete todo vai para elas; o desconto é outra conta
    assert D(str(e["in_stock_amount"])) == D("50.00") and D(str(e["out_amount"])) == 0 and D(str(e["pct_of_goods"])) == D("5.00")


async def test_efeito_recusa_lote_de_outra_loja_inexistente_e_valor_invalido(test_client, async_session, test_user):
    t_id, token, cat = await _loja_api(async_session, test_user)
    h = {"Authorization": f"Bearer {token}"}
    outra_id, _, outra_cat = await _loja(async_session)
    po, vo = await _produto(async_session, outra_id, outra_cat, "Y")
    alheio = await _lote(async_session, outra_id, [(vo, po, 5, "10.00")])
    await async_session.commit()
    for sid in (alheio.id, 999999):
        r = await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"stock_entry_id": sid, "amount": "10"})
        assert r.status_code == 404, r.text
    for valor in ("0", "-5"):
        r = await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"stock_entry_id": alheio.id, "amount": valor})
        assert r.status_code == 422, r.text
    assert (await test_client.get("/api/v1/expenses/lot-effect", headers=h, params={"amount": "10"})).status_code == 422
    # sem login, nada
    r = await test_client.get("/api/v1/expenses/lot-effect", params={"stock_entry_id": alheio.id, "amount": "10"})
    assert r.status_code in (401, 403), r.text


async def test_despesa_mostra_o_codigo_do_lote_na_lista_no_detalhe_e_ao_lancar(test_client, async_session, test_user):
    t_id, token, cat = await _loja_api(async_session, test_user)
    h = {"Authorization": f"Bearer {token}"}
    p, v = await _produto(async_session, t_id, cat, "X")
    lote = await _lote(async_session, t_id, [(v, p, 10, "100.00")])
    await async_session.commit()
    hoje = date.today().isoformat()
    r = await test_client.post("/api/v1/expenses", headers=h, json={"amount": "20", "description": "Frete", "expense_date": hoje, "stock_entry_id": lote.id})
    assert r.status_code == 201, r.text
    assert r.json()["stock_entry_code"] == lote.entry_code
    de_lote = r.json()["id"]
    r2 = await test_client.post("/api/v1/expenses", headers=h, json={"amount": "5", "description": "Cola", "expense_date": hoje})
    da_loja = r2.json()["id"]
    assert r2.json()["stock_entry_code"] is None
    assert (await test_client.get(f"/api/v1/expenses/{de_lote}", headers=h)).json()["stock_entry_code"] == lote.entry_code
    assert (await test_client.get(f"/api/v1/expenses/{da_loja}", headers=h)).json()["stock_entry_code"] is None
    lista = {e["id"]: e for e in (await test_client.get("/api/v1/expenses", headers=h, params={"limit": 500})).json()}
    assert lista[de_lote]["stock_entry_code"] == lote.entry_code and lista[da_loja]["stock_entry_code"] is None
    # mudar a descrição devolve o código também
    up = await test_client.put(f"/api/v1/expenses/{de_lote}", headers=h, json={"description": "Frete 2"})
    assert up.status_code == 200 and up.json()["stock_entry_code"] == lote.entry_code
