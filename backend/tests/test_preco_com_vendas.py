"""Preço de venda muda mesmo depois de vender (01/12/2026): a venda guarda o preço cobrado, o histórico não muda.

Caso real: 4 variações presas em R$ 89,90 com cadeado ("produto com vendas registradas") e a nova em R$ 69,90.
"""
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _vender

pytestmark = pytest.mark.asyncio


async def test_preco_das_variacoes_muda_depois_de_vender_e_a_venda_antiga_fica(test_client, async_session, test_user):
    from app.models.sale import SaleItem
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="89.90", price_b="89.90")
    sale_id, item_id = await _vender(test_client, h, p, va, 1, "89.90")
    body = {"items": [{"id": va.id, "price": "69.90"}, {"id": vb.id, "price": "69.90"}]}
    r = await test_client.put(f"/api/v1/product-variants/product/{p.id}/bulk", json=body, headers=h)
    assert r.status_code == 200, r.text
    for v in (va, vb):
        assert D(str((await test_client.get(f"/api/v1/product-variants/{v.id}", headers=h)).json()["price"])) == D("69.90")
    async_session.expire_all()
    item = (await async_session.execute(select(SaleItem).where(SaleItem.id == item_id))).scalar_one()
    assert D(item.unit_price) == D("89.90")                                   # a venda antiga continua com o preço cobrado
    venda = (await test_client.get(f"/api/v1/sales/{sale_id}", headers=h)).json()
    assert D(str(venda["total_amount"])) == D("89.90")


async def test_preco_pelo_produto_tambem_muda_depois_de_vender(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="89.90", price_b="89.90")
    await _vender(test_client, h, p, va, 1, "89.90")
    r = await test_client.put(f"/api/v1/products/{p.id}", headers=h, json={"price": 69.90})
    assert r.status_code == 200, r.text
    assert "vendas registradas" not in r.text
