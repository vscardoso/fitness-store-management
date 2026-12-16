"""Troca em venda no crediário: o valor do que voltou abate PRIMEIRO as parcelas em aberto da venda original (igual à
devolução comum); só o que sobrar vira crédito nas peças novas. A conta é conferida por um livro independente: o que a
cliente deve no fim tem que ser o valor das peças que ficaram com ela, e cada venda tem que bater com o seu comprovante."""
from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.models.receivable import Receivable
from app.models.sale import Payment
from tests.test_fiado import _aberto, _cliente, _venda
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _config

pytestmark = pytest.mark.asyncio
D = Decimal


async def _vender_fiado(client, h, p, v, cid, qtd, preco, parcelas):
    """Venda no crediário de `qtd` peças a `preco`, em `parcelas` parcelas mensais. Devolve (id da venda, id do 1º item)."""
    total = D(preco) * qtd
    first = date.today() + timedelta(days=30)
    r = await _venda(client, h, p, v, cid, [{"amount": str(total), "payment_method": "on_account", "installments": parcelas,
                                              "first_due_date": first.isoformat()}], qtd=qtd, preco=preco)
    assert r.status_code in (200, 201), r.text
    body = r.json()
    return body["id"], body["items"][0]["id"]


async def _trocar(client, h, sale_id, item_id, variant_id, settlement="on_account", qtd=1):
    return await client.post(f"/api/v1/returns/{sale_id}", headers=h, json={
        "reason": "Quer outra peça", "settlement_method": settlement,
        "items": [{"sale_item_id": item_id, "quantity": qtd, "replacement_variant_id": variant_id}]})


async def _parcelas(db, sale_id):
    db.expire_all()
    return (await db.execute(select(Receivable).where(Receivable.sale_id == sale_id).order_by(Receivable.installment_number))).scalars().all()


def _falta(parcelas):
    """Livro independente: o que falta em cada parcela (valor menos recebido menos abatido), sem usar o serviço do app."""
    return sum((D(str(p.amount)) - D(str(p.received_amount)) - D(str(p.abated_amount)) for p in parcelas if p.status in ("open", "partial")), D("0"))


async def test_troca_abate_as_parcelas_da_venda_original_e_a_nova_leva_o_valor_inteiro(test_client, async_session, test_user):
    """Caso da Fernanda: 2 peças de R$ 100 no crediário em 4 parcelas; devolve 1 e leva peça de R$ 240 no crediário.
    As parcelas antigas caem para R$ 100 (a peça que ficou), a venda da troca fica com R$ 240, e ela deve R$ 340 = o que ficou com ela."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="240.00")
    cid = await _cliente(async_session, t_id)
    sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 4)
    assert _falta(await _parcelas(async_session, sale_id)) == D("200.00")

    r = await _trocar(test_client, h, sale_id, item_id, vb.id)
    assert r.status_code == 201, r.text
    body = r.json()
    ex_id = body["exchange_sale_id"]
    assert float(body["total_refund"]) == 100.0 and float(body["receivable_abated"]) == 100.0
    assert float(body["net_amount"]) == 240.0 and body["settlement_method"] == "on_account"

    orig = await _parcelas(async_session, sale_id)
    assert _falta(orig) == D("100.00")                                   # sobrou o preço da peça que ficou
    assert [str(x.status) for x in orig] == ["open", "open", "canceled", "canceled"]   # abate da última para a primeira
    nova = await _parcelas(async_session, ex_id)
    assert len(nova) == 1 and D(str(nova[0].amount)) == D("240.00") and nova[0].customer_id == cid
    pagos = (await async_session.execute(select(Payment).where(Payment.sale_id == ex_id))).scalars().all()
    assert len(pagos) == 1 and D(str(pagos[0].amount)) == D("240.00")    # o pagamento da venda da troca é o total dela

    # livro independente: o que ela deve = peça que ficou (100) + peça nova (240)
    d = await _aberto(test_client, h, cid)
    assert d["summary"]["open_total"] == 340.0

    # cada tela da venda bate com a sua conta
    s_orig = (await test_client.get(f"/api/v1/sales/{sale_id}", headers=h)).json()
    assert s_orig["fiado_outstanding"] == 100.0
    s_nova = (await test_client.get(f"/api/v1/sales/{ex_id}", headers=h)).json()
    assert s_nova["fiado_outstanding"] == 240.0 and float(s_nova["total_amount"]) == 240.0

    # o comprovante da original não mostra mais 4 parcelas de R$ 50: só as 2 que sobraram, e explica o abatimento
    rc = await test_client.get(f"/api/v1/sales/{sale_id}/receipt", headers=h)
    assert rc.status_code == 200, rc.text
    txt = rc.json().get("text") or rc.text
    assert "Abatido das parcelas desta venda: R$ 100,00" in txt
    assert "Peças novas no crediário: R$ 240,00" in txt and "Diferença" not in txt
    assert "Ficou da venda: R$ 100,00" in txt
    assert txt.count("/4:") == 2 and "1/4: R$ 50,00" in txt and "2/4: R$ 50,00" in txt and "3/4" not in txt

    # o PDF diz o mesmo: abatimento, peças novas no crediário e só as 2 parcelas que sobraram
    from tests.test_comprovante_venda import _texto_pdf
    pdf = await test_client.get(f"/api/v1/sales/{sale_id}/receipt/pdf", headers=h)
    assert pdf.status_code == 200
    t = _texto_pdf(pdf.content)
    assert "Abatido das parcelas desta venda" in t and "Peças novas no crediário" in t
    assert "1/4 em" in t and "2/4 em" in t and "3/4 em" not in t and "4/4 em" not in t


async def test_troca_so_abate_o_que_ainda_falta_receber_e_o_resto_vira_credito(test_client, async_session, test_user):
    """Já pagou 150 das 200: a peça devolvida (100) abate só os 50 que faltam; os outros 50 viram crédito nas peças novas."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="240.00")
    cid = await _cliente(async_session, t_id)
    sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 4)
    r = await test_client.post("/api/v1/receivables/receive", headers=h, json={"customer_id": cid, "amount": "150,00", "payment_method": "pix"})
    assert r.status_code == 200, r.text
    assert _falta(await _parcelas(async_session, sale_id)) == D("50.00")

    r = await _trocar(test_client, h, sale_id, item_id, vb.id)
    assert r.status_code == 201, r.text
    body = r.json()
    assert float(body["receivable_abated"]) == 50.0                       # teto = o que faltava
    assert float(body["net_amount"]) == 190.0                             # 240 - (100 - 50) de crédito que sobrou
    assert _falta(await _parcelas(async_session, sale_id)) == D("0.00")
    nova = await _parcelas(async_session, body["exchange_sale_id"])
    assert len(nova) == 1 and D(str(nova[0].amount)) == D("190.00")
    # livro independente: pagou 150 + deve 190 = 340 = peça que ficou (100) + peça nova (240)
    d = await _aberto(test_client, h, cid)
    assert d["summary"]["open_total"] == 190.0


async def test_troca_diferenca_em_dinheiro_cobra_o_valor_das_pecas_novas_quando_o_que_voltou_abateu_o_crediario(test_client, async_session, test_user):
    """Original no crediário sem nada pago e a cliente paga as peças novas em PIX: o valor devolvido abateu as parcelas,
    então ela paga as peças novas inteiras na hora (R$ 240) e continua devendo só a peça que ficou (R$ 100)."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="240.00")
    cid = await _cliente(async_session, t_id)
    sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 2)
    r = await _trocar(test_client, h, sale_id, item_id, vb.id, settlement="pix")
    assert r.status_code == 201, r.text
    body = r.json()
    assert float(body["receivable_abated"]) == 100.0 and float(body["net_amount"]) == 240.0
    pagos = (await async_session.execute(select(Payment).where(Payment.sale_id == body["exchange_sale_id"]))).scalars().all()
    assert len(pagos) == 1 and str(pagos[0].payment_method).lower().endswith("pix") and D(str(pagos[0].amount)) == D("240.00")
    assert _falta(await _parcelas(async_session, sale_id)) == D("100.00")
    assert (await _aberto(test_client, h, cid))["summary"]["open_total"] == 100.0
    rc = await test_client.get(f"/api/v1/sales/{sale_id}/receipt", headers=h)
    txt = rc.json().get("text") or rc.text
    assert "Peças novas pagas: R$ 240,00" in txt


async def test_troca_em_venda_paga_a_vista_continua_igual(test_client, async_session, test_user):
    """Sem crediário nada muda: não abate nada, o valor devolvido é crédito nas peças novas e a diferença é o que ela paga."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="130.00")
    cid = await _cliente(async_session, t_id)
    r = await test_client.post("/api/v1/sales/", headers=h, json={
        "customer_id": cid, "payment_method": "cash",
        "items": [{"product_id": p.id, "variant_id": va.id, "quantity": 2, "unit_price": "100.00"}],
        "payments": [{"amount": "200.00", "payment_method": "cash"}]})
    assert r.status_code in (200, 201), r.text
    sale_id, item_id = r.json()["id"], r.json()["items"][0]["id"]
    r = await _trocar(test_client, h, sale_id, item_id, vb.id, settlement="cash")
    assert r.status_code == 201, r.text
    body = r.json()
    assert float(body["receivable_abated"]) == 0.0 and float(body["net_amount"]) == 30.0
    rc = await test_client.get(f"/api/v1/sales/{sale_id}/receipt", headers=h)
    txt = rc.json().get("text") or rc.text
    assert "Abatido" not in txt and "Diferença paga: R$ 30,00" in txt


async def test_troca_mais_barata_em_crediario_aberto_nao_devolve_dinheiro_e_a_conta_fecha(test_client, async_session, test_user):
    """Loja que não devolve dinheiro, venda no crediário sem pagamento: peça nova mais barata (R$ 60 no lugar de R$ 100).
    O valor devolvido abate as parcelas (nenhum dinheiro sai) e ela leva a peça nova no crediário: deve 100 (ficou) + 60 (nova)."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="60.00", custo=20)
    await _config(async_session, t_id, allow_money_refund=False)
    try:
        cid = await _cliente(async_session, t_id)
        sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 2)
        r = await _trocar(test_client, h, sale_id, item_id, vb.id)
        assert r.status_code == 201, r.text
        body = r.json()
        assert float(body["receivable_abated"]) == 100.0 and float(body["net_amount"]) == 60.0
        assert (await _aberto(test_client, h, cid))["summary"]["open_total"] == 160.0
    finally:
        await _config(async_session, t_id, allow_money_refund=True)


async def test_crediario_ja_pago_troca_mais_barata_continua_devolvendo_a_diferenca(test_client, async_session, test_user):
    """Crediário todo recebido: nada a abater, então a conta é a de sempre (peça de R$ 60 no lugar de R$ 100: a loja devolve R$ 40)."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="60.00", custo=20)
    cid = await _cliente(async_session, t_id)
    sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 2)
    r = await test_client.post("/api/v1/receivables/receive", headers=h, json={"customer_id": cid, "amount": "200,00", "payment_method": "pix"})
    assert r.status_code == 200, r.text
    assert _falta(await _parcelas(async_session, sale_id)) == D("0.00")
    r = await _trocar(test_client, h, sale_id, item_id, vb.id, settlement="cash")
    assert r.status_code == 201, r.text
    body = r.json()
    assert float(body["receivable_abated"]) == 0.0 and float(body["net_amount"]) == -40.0
    assert (await _aberto(test_client, h, cid))["summary"]["open_total"] == 0.0


async def test_eligibilidade_informa_quanto_falta_receber_da_venda(test_client, async_session, test_user):
    """A tela de troca usa esse valor para mostrar a mesma conta que o servidor faz (teto do abatimento)."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    sale_id, _ = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 4)
    e = (await test_client.get(f"/api/v1/returns/eligibility/{sale_id}", headers=h)).json()
    assert e["is_eligible"] and float(e["receivable_outstanding"]) == 200.0
    await test_client.post("/api/v1/receivables/receive", headers=h, json={"customer_id": cid, "amount": "75,00", "payment_method": "cash"})
    e = (await test_client.get(f"/api/v1/returns/eligibility/{sale_id}", headers=h)).json()
    assert float(e["receivable_outstanding"]) == 125.0
    # venda à vista: zero
    r = await test_client.post("/api/v1/sales/", headers=h, json={
        "payment_method": "cash", "items": [{"product_id": p.id, "variant_id": va.id, "quantity": 1, "unit_price": "100.00"}],
        "payments": [{"amount": "100.00", "payment_method": "cash"}]})
    e = (await test_client.get(f"/api/v1/returns/eligibility/{r.json()['id']}", headers=h)).json()
    assert float(e["receivable_outstanding"]) == 0.0


async def test_atomicidade_troca_recusada_depois_do_abatimento_deixa_as_parcelas_como_estavam(test_client, async_session, test_user):
    """Já pagou 150 das 200 (faltam 50). Peça nova de R$ 30 em loja que não devolve dinheiro: o abatimento de R$ 50 acontece
    antes e sobrariam R$ 50 de crédito para uma peça de R$ 30, então a troca é recusada e NADA fica abatido (tudo ou nada)."""
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_b="30.00", custo=10)
    await _config(async_session, t_id, allow_money_refund=False)
    try:
        cid = await _cliente(async_session, t_id)
        sale_id, item_id = await _vender_fiado(test_client, h, p, va, cid, 2, "100.00", 4)
        r = await test_client.post("/api/v1/receivables/receive", headers=h, json={"customer_id": cid, "amount": "150,00", "payment_method": "pix"})
        assert r.status_code == 200, r.text
        r = await _trocar(test_client, h, sale_id, item_id, vb.id)
        assert r.status_code == 400 and "não devolve dinheiro" in r.text, r.text
        parcelas = await _parcelas(async_session, sale_id)
        assert _falta(parcelas) == D("50.00") and all(float(x.abated_amount) == 0.0 for x in parcelas)
    finally:
        await _config(async_session, t_id, allow_money_refund=True)
