"""Troca e devolução de venda paga com vale-compras, pontos ou 2 meios: o que não entrou em dinheiro nunca sai em dinheiro.

Achados da auditoria de 24/12/2026: a troca devolvia os pontos usados E usava o valor deles como crédito (a cliente ficava com o
dobro), a troca de venda 100% no vale por peça mais barata tirava dinheiro da gaveta, e a troca sem diferença aparecia inteira como
"Dinheiro" nas formas de pagamento. Cada conta é refeita aqui à parte, em Decimal."""
import random
from datetime import date
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.models.sale import Payment
from app.services.refund_split import refund_parts, split_exchange
from tests.test_caixa import _abrir, _atual, _pix, _tick
from tests.test_fidelidade import _config_fid, _cliente, _programa_volta_ao_padrao, _saldo, _venda  # noqa: F401  (fixture autouse)
from tests.test_financeiro_conta_fecha import _loja, _rec
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _config, _vender
from tests.test_troca_crediario import _vender_fiado

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def _trocar(client, h, sale_id, item_id, variant_id, forma="cash", qtd=1):
    r = await client.post(f"{API}/returns/{sale_id}", headers=h, json={
        "reason": "Quer outra peça", "settlement_method": forma,
        "items": [{"sale_item_id": item_id, "quantity": qtd, "replacement_variant_id": variant_id}]})
    assert r.status_code == 201, r.text
    return r.json()


async def _pagos(db, sale_id):
    db.expire_all()
    rows = (await db.execute(select(Payment).where(Payment.sale_id == sale_id).order_by(Payment.id))).scalars().all()
    return {str(getattr(r.payment_method, "value", r.payment_method)): D(str(r.amount)) for r in rows}


def _vale(valor):
    return {"amount": str(valor), "payment_method": "voucher", "payment_reference": "Sorteio de dezembro"}


# ───────────────────────── a conta, sem banco ─────────────────────────

async def test_as_partes_sempre_somam_o_valor_devolvido_e_vale_e_ponto_nunca_viram_dinheiro():
    rnd = random.Random(24)
    for _ in range(3000):
        cents = lambda a, b: D(rnd.randint(a, b)) / 100      # noqa: E731
        paid = {m: cents(1, 30000) for m in rnd.sample(["cash", "pix", "credit_card", "voucher", "loyalty_points"], rnd.randint(1, 5))}
        fiado = cents(0, 20000) if rnd.random() < 0.3 else D("0")
        total = sum(paid.values()) + fiado
        refund = min(total, cents(1, int(total * 100)))
        abated = min(refund, fiado)
        parts = refund_parts(paid, total, refund, abated)
        assert abs(sum(parts.values(), D("0")) - (refund - abated)) < D("0.0001"), (paid, refund, abated, parts)
        for m in ("voucher", "loyalty_points"):
            assert parts.get(m, D("0")) <= paid.get(m, D("0")) + D("0.01"), (paid, refund, parts)
        new = cents(1, 60000)
        s = split_exchange(parts, new)
        money = sum((a for m, a in parts.items() if m not in ("voucher", "loyalty_points")), D("0"))
        assert s["net"] >= -money - D("0.01"), "a loja nunca devolve mais dinheiro do que recebeu"
        if s["voucher_lost"] == 0 and s["points_back"] == 0:
            assert abs(s["net"] - (new - (refund - abated))) <= D("0.01")
        assert abs(s["voucher_used"] + s["points_used"] + s["net"] + money - new) <= D("0.01"), "a peça nova está toda paga"


async def test_devolver_em_varias_vezes_soma_o_mesmo_que_de_uma_vez():
    paid = {"cash": D("50.00"), "voucher": D("30.00"), "loyalty_points": D("20.00")}
    uma = refund_parts(paid, D("100"), D("100"))
    assert uma == {"voucher": D("30.00"), "loyalty_points": D("20.00"), "cash": D("50.00")}
    soma = {}
    for parte in (D("25"), D("25"), D("50")):
        for m, a in refund_parts(paid, D("100"), parte).items():
            soma[m] = soma.get(m, D("0")) + a
    assert soma == uma


# ───────────────────────── pontos ─────────────────────────

async def test_troca_de_venda_paga_com_pontos_nao_duplica_os_pontos(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)             # A e B a R$ 100
    c = await _cliente(async_session, t_id)
    await _config_fid(test_client, h, spend_per_point=1, point_value=0.10)
    await _venda(test_client, h, p, va, 5, c.id)                              # R$ 500 = 500 pontos = R$ 50
    r = await _venda(test_client, h, p, va, 1, c.id, pagamentos=[
        {"amount": "50.00", "payment_method": "loyalty_points"}, {"amount": "50.00", "payment_method": "cash"}])
    assert r.status_code in (200, 201), r.text
    sid, item = r.json()["id"], r.json()["items"][0]["id"]
    assert (await _saldo(test_client, h, c.id))["balance"] == 50.0            # 500 - 500 + 50 (R$ 50 em dinheiro)

    troca = await _trocar(test_client, h, sid, item, vb.id)
    assert D(str(troca["net_amount"])) == 0
    # mesma peça pelo mesmo preço: a cliente continua com o que tinha (antes ficava com 50 + 500 devolvidos)
    assert (await _saldo(test_client, h, c.id))["balance"] == 50.0
    assert await _pagos(async_session, troca["exchange_sale_id"]) == {"loyalty_points": D("50.00")}

    # cancelar a venda da troca devolve os 500 pontos usados e tira os 50 ganhos
    r = await test_client.post(f"{API}/sales/{troca['exchange_sale_id']}/cancel?reason=teste", headers=h)
    assert r.status_code == 200, r.text
    assert (await _saldo(test_client, h, c.id))["balance"] == 500.0


async def test_troca_por_peca_mais_barata_devolve_em_pontos_o_que_sobrou_dos_pontos(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="60.00")
    await _config(async_session, t_id, allow_money_refund=True)
    c = await _cliente(async_session, t_id)
    await _config_fid(test_client, h, spend_per_point=1, point_value=0.10)
    await _venda(test_client, h, p, va, 10, c.id)                             # 1.000 pontos = R$ 100
    async_session.expire_all()
    from tests.test_troca import _lote
    from app.models.product import Product
    from app.models.product_variant import ProductVariant
    prod = (await async_session.execute(select(Product).where(Product.id == p.id))).scalar_one()
    var = (await async_session.execute(select(ProductVariant).where(ProductVariant.id == va.id))).scalar_one()
    await _lote(async_session, t_id, [(var, prod, 3, 40)])
    await async_session.commit()
    r = await _venda(test_client, h, p, va, 1, c.id, pagamentos=[{"amount": "100.00", "payment_method": "loyalty_points"}])
    assert r.status_code in (200, 201), r.text
    sid, item = r.json()["id"], r.json()["items"][0]["id"]
    assert (await _saldo(test_client, h, c.id))["balance"] == 0.0
    await _abrir(test_client, h, "100.00")
    troca = await _trocar(test_client, h, sid, item, vb.id)
    # peça de R$ 60 paga com 600 pontos; os outros 400 voltam como pontos e nada sai da gaveta
    assert D(str(troca["net_amount"])) == 0
    assert (await _saldo(test_client, h, c.id))["balance"] == 400.0
    s = (await _atual(test_client, h))["session"]
    assert s["cash_refunds"] == 0 and s["expected_amount"] == 100.0


# ───────────────────────── vale-compras e gaveta ─────────────────────────

async def test_troca_de_venda_toda_no_vale_por_peca_mais_barata_nao_tira_dinheiro_da_gaveta(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="70.00")
    await _config(async_session, t_id, allow_money_refund=True)
    r = await _venda(test_client, h, p, va, 1, pagamentos=[_vale("100.00")])
    assert r.status_code in (200, 201), r.text
    sid, item = r.json()["id"], r.json()["items"][0]["id"]
    await _abrir(test_client, h, "100.00")
    troca = await _trocar(test_client, h, sid, item, vb.id)
    assert D(str(troca["net_amount"])) == 0
    s = (await _atual(test_client, h))["session"]
    assert s["cash_refunds"] == 0 and s["expected_amount"] == 100.0
    assert await _pagos(async_session, troca["exchange_sale_id"]) == {"voucher": D("70.00")}
    # o vale continua sendo custo da loja, mas só a parte que virou a peça nova
    from tests.test_brinde import _resultado
    assert D(str((await _resultado(test_client, h))["vouchers_total"])) == D("70.00")


async def test_diferenca_devolvida_no_pix_nao_mexe_na_gaveta(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="70.00")
    await _config(async_session, t_id, allow_money_refund=True)
    sid = await _pix(test_client, h, p, va, 1, "100.00")
    item = (await test_client.get(f"{API}/sales/{sid}", headers=h)).json()["items"][0]["id"]
    await _abrir(test_client, h, "100.00")
    troca = await _trocar(test_client, h, sid, item, vb.id, forma="pix")
    assert D(str(troca["net_amount"])) == D("-30.00") and troca["settlement_method"] == "pix"
    s = (await _atual(test_client, h))["session"]
    assert s["cash_refunds"] == 0 and s["expected_amount"] == 100.0


@pytest.mark.parametrize("metodo", ["original", "cash"])
async def test_devolucao_de_venda_com_dinheiro_e_vale_so_tira_da_gaveta_o_que_entrou(test_client, async_session, test_user, metodo):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _config(async_session, t_id, allow_money_refund=True)
    r = await _venda(test_client, h, p, va, 1, pagamentos=[_vale("60.00"), {"amount": "40.00", "payment_method": "cash"}])
    assert r.status_code in (200, 201), r.text
    sid, item = r.json()["id"], r.json()["items"][0]["id"]
    await _tick()
    await _abrir(test_client, h, "100.00")
    e = (await test_client.get(f"{API}/returns/eligibility/{sid}", headers=h)).json()
    assert {x["method"]: D(str(x["amount"])) for x in e["paid_parts"]} == {"voucher": D("60.00"), "cash": D("40.00")}
    assert D(str(e["sale_total"])) == D("100.00")
    r = await test_client.post(f"{API}/returns/{sid}", headers=h, json={
        "reason": "Não serviu", "refund_method": metodo, "items": [{"sale_item_id": item, "quantity": 1}]})
    assert r.status_code == 201, r.text
    s = (await _atual(test_client, h))["session"]
    assert s["cash_refunds"] == 40.0 and s["expected_amount"] == 60.0


# ───────────────────────── financeiro e relatórios ─────────────────────────

async def test_formas_de_pagamento_a_troca_nao_vira_dinheiro_e_a_soma_fecha(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    hoje = date.today().isoformat()
    sid, item = await _vender(test_client, h, p, va, 1, "100.00")
    await _trocar(test_client, h, sid, item, vb.id)
    from app.services.money_ledger import period_totals
    led = await period_totals(async_session, t_id, date.today(), date.today())
    formas = {m: v["total"] for m, v in led.by_payment.items()}
    assert formas == {"cash": D("100"), "exchange_credit": D("100")}, formas     # entrou R$ 100 uma vez só
    assert sum(formas.values()) == led.gross_sales
    r = (await test_client.get(f"{API}/sales/reports/by-period", headers=h, params={"year": date.today().year, "month": date.today().month})).json()["summary"]
    assert r["total_count"] == 1 and r["exchange_count"] == 1 and r["average_ticket"] == 100.0 and r["net_sales"] == 100.0
    r = (await test_client.get(f"{API}/sales/reports/period", headers=h, params={"start_date": hoje, "end_date": hoje})).json()
    assert r["active_sales_count"] == 1 and r["exchange_sales_count"] == 1


async def test_caixa_mostra_o_crediario_recebido_em_dinheiro_aberto_e_fechado(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    c = await _cliente(async_session, t_id)
    await _vender_fiado(test_client, h, p, va, c.id, 1, "100.00", 2)
    await _abrir(test_client, h, "100.00")
    r = await test_client.post(f"{API}/receivables/receive", headers=h, json={"customer_id": c.id, "amount": "50,00", "payment_method": "cash"})
    assert r.status_code in (200, 201), r.text
    await _vender(test_client, h, p, va, 1, "100.00")
    conta = lambda s: s["opening_amount"] + s["cash_sales"] + s["receivables_cash"] - s["cash_refunds"] + s["supplies"] - s["withdrawals"]  # noqa: E731
    s = (await _atual(test_client, h))["session"]
    assert s["receivables_cash"] == 50.0 and conta(s) == s["expected_amount"] == 250.0
    r = await test_client.post(f"{API}/cash/close", headers=h, json={"counted_amount": 250})
    assert r.status_code in (200, 201), r.text
    fechado = (await test_client.get(f"{API}/cash/sessions/{s['id']}", headers=h)).json()
    assert fechado["receivables_cash"] == 50.0 and conta(fechado) == fechado["expected_amount"] == 250.0
