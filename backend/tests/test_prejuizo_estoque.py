"""Prejuízo de peça: peça que está na loja não é prejuízo (regra do Victor, 29/12/2026).

Registrar prejuízo tira a peça do estoque e lança o gasto juntos; desfazer (a peça apareceu) apaga o gasto e devolve a peça ao mesmo
lote. Antes o lançamento avulso só gravava o gasto, e a peça "perdida" continuava à venda."""
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.models.entry_item import EntryItem
from app.models.expense import Expense
from app.models.inventory import Inventory
from app.models.product_variant import ProductVariant
from app.models.user import UserRole
from tests.test_condicional import _cliente, _criar, _devolver, _enviar, _item, _upd
from tests.test_condicional import _cenario as _cenario_cond
from tests.test_condicional import _limpa_vendas_e_envios  # noqa: F401  (fixture autouse)
from tests.test_lot_costs import _limpa_loja_1, _lote  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _vender

pytestmark = pytest.mark.asyncio
API = "/api/v1/expenses"


async def _saldos(db, variant_id):
    """{lote: peças} e o total guardado do produto."""
    db.expire_all()
    rows = (await db.execute(select(EntryItem).where(EntryItem.variant_id == variant_id).order_by(EntryItem.id))).scalars().all()
    return {r.id: r.quantity_remaining for r in rows}


async def _inventario(db, product_id):
    db.expire_all()
    return (await db.execute(select(Inventory.quantity).where(Inventory.product_id == product_id))).scalar_one_or_none()


def _corpo(p, v, qtd, custo="40.00", **extra):
    return {"product_id": p.id, "variant_id": v.id if v else None, "quantity": qtd, "unit_cost": custo,
            "expense_date": date.today().isoformat(), **extra}


async def _mes(client, h):
    hoje = date.today()
    r = await client.get(f"{API}/resultado-mes", headers=h, params={"year": hoje.year, "month": hoje.month})
    assert r.status_code == 200, r.text
    return D(str(r.json()["total_expenses"])), D(str(r.json()["stock_losses_total"]))


async def _saidas(client, h, **params):
    r = await client.get("/api/v1/stock-entries/removals", headers=h, params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def test_prejuizo_tira_do_estoque_e_desfazer_devolve_ao_mesmo_lote(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    produto = await async_session.get(__import__("app.models.product", fromlist=["Product"]).Product, p.id)
    variante = await async_session.get(ProductVariant, va.id)
    await _lote(async_session, t_id, [(variante, produto, 5, 50)], entry_date=date.today() - timedelta(days=30))   # lote mais antigo
    await async_session.commit()
    antes, outra, gasto0, perda0 = await _saldos(async_session, va.id), await _saldos(async_session, vb.id), *(await _mes(test_client, h))
    saidas0 = (await _saidas(test_client, h))["totals"]["pieces"]

    r = await test_client.post(f"{API}/stock-losses", headers=h, json=_corpo(p, va, 7, "45.00", notes="Mofou | na caixa"))
    assert r.status_code == 201, r.text
    body = r.json()
    assert D(str(body["amount"])) == D("315.00") and body["stock_pieces_out"] == 7 and body["category"]["name"] == "Perdas de Estoque"
    assert "Quantidade perdida: 7" in body["notes"] and "Mofou / na caixa" in body["notes"]
    depois = await _saldos(async_session, va.id)
    assert sum(antes.values()) - sum(depois.values()) == 7
    velho = max(antes, key=lambda k: k)                       # o lote de 30 dias atrás foi criado por último e sai primeiro
    assert depois[velho] == 0 and sum(v for k, v in depois.items() if k != velho) == 8
    assert await _saldos(async_session, vb.id) == outra, "a outra cor não pode ser mexida"
    assert await _mes(test_client, h) == (gasto0 + 315, perda0 + 315)
    s = await _saidas(test_client, h)
    assert s["totals"]["pieces"] == saidas0 + 7 and s["totals"]["by_reason"]["perda"]["pieces"] == 7
    assert (await _saidas(test_client, h, reason="perda"))["total_count"] == 2      # saiu de dois lotes

    # a peça apareceu: o gasto some e as 7 voltam, cada uma ao seu lote
    r = await test_client.delete(f"{API}/{body['id']}", headers=h)
    assert r.status_code == 204, r.text
    assert await _saldos(async_session, va.id) == antes
    assert await _mes(test_client, h) == (gasto0, perda0)
    s = await _saidas(test_client, h)
    assert s["totals"]["pieces"] == saidas0 and "perda" not in s["totals"]["by_reason"], "peça que voltou não é saída"
    assert await _inventario(async_session, p.id) == sum(antes.values()) + sum(outra.values())
    # apagar de novo não devolve em dobro
    assert (await test_client.delete(f"{API}/{body['id']}", headers=h)).status_code == 404
    assert await _saldos(async_session, va.id) == antes


async def test_recusas_nao_gravam_nada(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, stock_b=0)
    antes = await _saldos(async_session, va.id)
    n0 = len((await async_session.execute(select(Expense.id).where(Expense.tenant_id == t_id))).all())
    casos = [
        (_corpo(p, va, 11), 400, "só 10 peças"),
        (_corpo(p, vb, 1), 400, "zerada no estoque"),
        (_corpo(p, None, 1), 400, "Escolha a cor e o tamanho"),
        ({**_corpo(p, va, 1), "variant_id": 99999999}, 400, "não encontrados"),
        ({**_corpo(p, va, 1), "product_id": 99999999}, 400, "não encontrada"),
        (_corpo(p, va, 0), 422, ""), (_corpo(p, va, 1, "0"), 422, ""),
    ]
    for corpo, status, trecho in casos:
        r = await test_client.post(f"{API}/stock-losses", headers=h, json=corpo)
        assert r.status_code == status and trecho in r.text, (corpo, r.status_code, r.text)
    assert await _saldos(async_session, va.id) == antes
    assert len((await async_session.execute(select(Expense.id).where(Expense.tenant_id == t_id))).all()) == n0


async def test_peca_que_ja_tinha_saido_do_estoque_lanca_so_o_gasto(test_client, async_session, test_user):
    """Quem já deu baixa na Conferência não pode tirar a peça duas vezes; e desfazer esse lançamento não inventa peça."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    antes = await _saldos(async_session, va.id)
    r = await test_client.post(f"{API}/stock-losses", headers=h, json=_corpo(p, va, 50, take_from_stock=False))
    assert r.status_code == 201, r.text
    assert r.json()["stock_pieces_out"] == 0 and D(str(r.json()["amount"])) == D("2000.00")
    assert await _saldos(async_session, va.id) == antes
    assert (await test_client.delete(f"{API}/{r.json()['id']}", headers=h)).status_code == 204
    assert await _saldos(async_session, va.id) == antes


async def test_desfazer_convive_com_venda_no_meio_e_com_entrada_excluida(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    perda = (await test_client.post(f"{API}/stock-losses", headers=h, json=_corpo(p, va, 4))).json()
    await _vender(test_client, h, p, va, 6, "100.00")                       # vendeu tudo o que sobrou
    assert sum((await _saldos(async_session, va.id)).values()) == 0
    assert (await test_client.delete(f"{API}/{perda['id']}", headers=h)).status_code == 204
    assert sum((await _saldos(async_session, va.id)).values()) == 4

    outra = (await test_client.post(f"{API}/stock-losses", headers=h, json=_corpo(p, vb, 2))).json()
    item = (await async_session.execute(select(EntryItem).where(EntryItem.variant_id == vb.id))).scalars().first()
    item.is_active = False
    await async_session.commit()
    r = await test_client.delete(f"{API}/{outra['id']}", headers=h)
    assert r.status_code == 409 and "foi excluída" in r.text
    r = await test_client.get(f"{API}/{outra['id']}", headers=h)
    assert r.status_code == 200 and r.json()["is_active"] is True, "recusou, então o gasto continua lá"


async def test_condicional_devolvida_nao_e_prejuizo_e_a_perdida_que_aparece_volta(test_client, async_session, test_user):
    ids, h = await _cenario_cond(async_session, test_user)
    cid = await _cliente(test_client, h)
    gasto0, perda0 = await _mes(test_client, h)
    envio = await _criar(test_client, h, cid, [_item(ids, 7)])
    await _enviar(test_client, h, envio["id"])
    r = await _devolver(test_client, h, envio["id"], [_upd(envio["items"][0], kept=1, ret=2, dam=1, lost=3)], payment_method="pix")
    assert r.status_code == 200, r.text
    assert sum((await _saldos(async_session, ids.v)).values()) == 10 - 7 + 2       # só as devolvidas voltaram
    assert await _mes(test_client, h) == (gasto0 + 160, perda0 + 160)              # 1 danificada + 3 perdidas, a R$ 40; devolvida não conta

    perdas = (await test_client.get(f"{API}/stock-losses", headers=h)).json()
    do_envio = {x["description"].split(" em envio")[0]: x["id"] for x in perdas if f"condicional #{envio['id']} " in x["description"]}
    assert set(do_envio) == {"Peça danificada", "Perda de item"}
    for nome, pecas in (("Perda de item", 3), ("Peça danificada", 1)):
        d = (await test_client.get(f"{API}/{do_envio[nome]}", headers=h)).json()
        assert d["stock_pieces_out"] == pecas and d["expense_date"] == date.today().isoformat()
    assert (await test_client.delete(f"{API}/{do_envio['Perda de item']}", headers=h)).status_code == 204
    assert sum((await _saldos(async_session, ids.v)).values()) == 5 + 3
    assert await _mes(test_client, h) == (gasto0 + 40, perda0 + 40)
    assert (await test_client.delete(f"{API}/{do_envio['Peça danificada']}", headers=h)).status_code == 204
    assert sum((await _saldos(async_session, ids.v)).values()) == 9                # 10 menos a que ela comprou
    assert await _mes(test_client, h) == (gasto0, perda0)


async def test_despesa_comum_nao_mexe_no_estoque(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    antes = await _saldos(async_session, va.id)
    r = await test_client.post(API, headers=h, json={"amount": "50.00", "description": "Luz", "expense_date": date.today().isoformat(),
                                                    "notes": "Item do envio: 1 | Quantidade perdida: 3"})
    assert r.status_code == 201, r.text
    d = (await test_client.get(f"{API}/{r.json()['id']}", headers=h)).json()
    assert d["stock_pieces_out"] == 0
    assert (await test_client.delete(f"{API}/{d['id']}", headers=h)).status_code == 204
    assert await _saldos(async_session, va.id) == antes


async def test_quem_pode_registrar_e_desfazer(test_client, async_session, test_user):
    from tests.test_short_codes import _user
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    for papel, esperado in ((UserRole.SELLER, 403), (UserRole.CASHIER, 403), (UserRole.MANAGER, 201)):
        hp = await _user(async_session, t_id, papel)
        r = await test_client.post(f"{API}/stock-losses", headers=hp, json=_corpo(p, va, 1))
        assert r.status_code == esperado, (papel, r.text)
    assert (await test_client.delete(f"{API}/{r.json()['id']}", headers=hp)).status_code == 403      # apagar gasto é do administrador
    assert (await test_client.delete(f"{API}/{r.json()['id']}", headers=h)).status_code == 204
