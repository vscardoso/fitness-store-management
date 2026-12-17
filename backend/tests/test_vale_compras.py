"""Vale-compras: prêmio dado pela loja, pago na venda como uma forma de pagamento (só administrador, com motivo).

Não entra dinheiro em conta nenhuma; o valor é custo no Resultado do Mês (linha "Vales-compras"), a peça nunca sai abaixo do custo
e a devolução abate a parte proporcional. A conta de cada caso é feita aqui, à parte, em Decimal (caso real: peça de R$ 159,90 que
custou R$ 76,66 e um vale de R$ 100,00, que o desconto geral bloqueava)."""
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.models.sale import Payment, PaymentMethod, Sale
from app.models.user import UserRole
from tests.test_brinde import _resultado
from tests.test_financeiro_conta_fecha import _loja, _rec
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_short_codes import _user
from tests.test_troca import _cenario, _estoque

pytestmark = pytest.mark.asyncio
API = "/api/v1"
PRECO, CUSTO, VALE = D("159.90"), D("76.66"), D("100.00")
MOTIVO = "Sorteio de dezembro"


def _corpo(p, v, *, qtd=1, preco=PRECO, vale=VALE, resto_em="pix", motivo=MOTIVO, **extra):
    """Venda da peça com `vale` em Vale-compras e o resto em `resto_em` (None = a venda toda no vale)."""
    total = preco * qtd
    vale_pg = {"amount": str(vale), "payment_method": "voucher"}
    if motivo is not None:
        vale_pg["payment_reference"] = motivo
    pagamentos = [vale_pg]
    if total - vale > 0:
        pagamentos.append({"amount": str(total - vale), "payment_method": resto_em})
    c = {"payment_method": resto_em if total - vale > 0 else "voucher",
         "items": [{"product_id": p.id, "variant_id": v.id, "quantity": qtd, "unit_price": str(preco)}], "payments": pagamentos}
    c.update(extra)
    return c


async def _pagamentos(db, sale_id):
    db.expire_all()
    rows = (await db.execute(select(Payment).where(Payment.sale_id == sale_id).order_by(Payment.id))).scalars().all()
    return [(r.payment_method, D(str(r.amount)), r.payment_reference) for r in rows]


async def test_vale_de_100_na_peca_que_o_desconto_bloqueava_vira_custo_no_resultado(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    # como a cliente tentou: desconto geral de R$ 100,00 deixa a venda em R$ 59,90, abaixo do custo da peça: recusa
    r = await test_client.post(f"{API}/sales/", headers=h, json={
        "payment_method": "pix", "discount_amount": "100.00",
        "items": [{"product_id": p.id, "variant_id": va.id, "quantity": 1, "unit_price": str(PRECO)}],
        "payments": [{"amount": "59.90", "payment_method": "pix"}]})
    assert r.status_code == 400 and "não vende abaixo do custo" in r.text, r.text

    # o mesmo R$ 100,00 como Vale-compras: a peça sai pelo preço cheio
    r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va))
    assert r.status_code == 201, r.text
    s = r.json()
    assert D(str(s["total_amount"])) == PRECO and D(str(s["discount_amount"])) == 0
    assert await _pagamentos(async_session, s["id"]) == [(PaymentMethod.VOUCHER, VALE, MOTIVO), (PaymentMethod.PIX, D("59.90"), None)]
    assert await _estoque(async_session, va.id) == 9

    # conta à parte: vendeu 159,90, a peça custou 76,66, o vale custou 100,00 (a loja deixou de cobrar)
    res = await _resultado(test_client, h)
    assert D(str(res["revenue"])) == PRECO and D(str(res["cmv"])) == CUSTO
    assert D(str(res["gross_profit"])) == PRECO - CUSTO == D("83.24")
    assert D(str(res["vouchers_total"])) == VALE and res["vouchers_count"] == 1
    assert D(str(res["total_expenses"])) == 0 and D(str(res["gifts_total"])) == 0
    assert D(str(res["net_profit"])) == PRECO - CUSTO - VALE == D("-16.76")      # o mesmo prejuízo que o app mostrou antes de recusar


async def test_so_administrador_usa_o_vale_com_motivo_e_sem_passar_do_total(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    for papel in (UserRole.MANAGER, UserRole.SELLER, UserRole.CASHIER):
        hp = await _user(async_session, t_id, papel)
        r = await test_client.post(f"{API}/sales/", headers=hp, json=_corpo(p, va))
        assert r.status_code == 400 and "Só o administrador usa o Vale-compras" in r.text, (papel, r.text)
    for motivo in (None, "", " a "):
        r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, motivo=motivo))
        assert r.status_code == 400 and "motivo do Vale-compras" in r.text, (motivo, r.text)
    r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, vale=D("200.00")))
    assert r.status_code == 400 and "não pode passar do total" in r.text, r.text
    # nenhuma recusa gravou venda, pagamento nem tirou peça
    async_session.expire_all()
    assert (await async_session.execute(select(Sale).where(Sale.tenant_id == t_id))).scalars().all() == []
    assert await _estoque(async_session, va.id) == 10
    res = await _resultado(test_client, h)
    assert D(str(res["vouchers_total"])) == 0 and res["vouchers_count"] == 0

    # o vale pode cobrir a venda toda (a cliente não paga nada): a peça custou, o vale é a perda
    r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, vale=PRECO))
    assert r.status_code == 201, r.text
    assert await _pagamentos(async_session, r.json()["id"]) == [(PaymentMethod.VOUCHER, PRECO, MOTIVO)]
    res = await _resultado(test_client, h)
    assert D(str(res["vouchers_total"])) == PRECO and D(str(res["net_profit"])) == PRECO - CUSTO - PRECO == -CUSTO


async def test_devolucao_abate_o_vale_na_proporcao_do_que_voltou(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, qtd=2))
    assert r.status_code == 201, r.text
    sale_id, item_id = r.json()["id"], r.json()["items"][0]["id"]
    total = PRECO * 2
    res = await _resultado(test_client, h)
    assert D(str(res["vouchers_total"])) == VALE and D(str(res["net_profit"])) == total - CUSTO * 2 - VALE

    # volta 1 das 2 peças: metade da venda, então metade do vale (R$ 50,00) deixa de ser custo
    r = await test_client.post(f"{API}/returns/{sale_id}", headers=h, json={"reason": "Não serviu", "items": [{"sale_item_id": item_id, "quantity": 1}]})
    assert r.status_code == 201, r.text
    voltou = D(str(r.json()["total_refund"]))
    assert voltou == PRECO
    res = await _resultado(test_client, h)
    vale_esperado = VALE - VALE * voltou / total
    assert vale_esperado == D("50.00") and D(str(res["vouchers_total"])) == vale_esperado
    assert D(str(res["revenue"])) == total - voltou and D(str(res["cmv"])) == CUSTO
    assert D(str(res["net_profit"])) == (total - voltou) - CUSTO - vale_esperado == D("33.24")

    # volta a outra: o vale some por inteiro e a venda inteira zera
    r = await test_client.post(f"{API}/returns/{sale_id}", headers=h, json={"reason": "Não serviu", "items": [{"sale_item_id": item_id, "quantity": 1}]})
    assert r.status_code == 201, r.text
    res = await _resultado(test_client, h)
    assert D(str(res["vouchers_total"])) == 0 and D(str(res["revenue"])) == 0 and D(str(res["cmv"])) == 0 and D(str(res["net_profit"])) == 0


async def test_detalhe_da_venda_mostra_o_vale_e_o_lucro_depois_do_vale_batendo_com_o_resultado(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    s = (await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, qtd=2))).json()
    sale_id, item_id = s["id"], s["items"][0]["id"]
    total = PRECO * 2

    d = (await test_client.get(f"{API}/sales/{sale_id}", headers=h)).json()
    assert D(str(d["total_profit"])) == total - CUSTO * 2                          # lucro das vendas, antes do vale
    assert D(str(d["voucher_amount"])) == VALE
    assert D(str(d["profit_after_voucher"])) == total - CUSTO * 2 - VALE            # o mesmo número que o Resultado do mês fecha
    assert D(str(d["profit_after_voucher"])) == D(str((await _resultado(test_client, h))["net_profit"]))
    # a margem depois do vale é do mesmo jeito que a margem de sempre: lucro sobre o que a venda rendeu
    assert d["profit_margin_after_voucher_percent"] == round(float(total - CUSTO * 2 - VALE) / float(total) * 100, 2)
    assert d["profit_margin_percent"] > d["profit_margin_after_voucher_percent"]

    # volta metade: o vale que ainda vale é a metade e o lucro depois do vale continua batendo com o Resultado
    assert (await test_client.post(f"{API}/returns/{sale_id}", headers=h, json={"reason": "Não serviu", "items": [{"sale_item_id": item_id, "quantity": 1}]})).status_code == 201
    d = (await test_client.get(f"{API}/sales/{sale_id}", headers=h)).json()
    assert D(str(d["voucher_amount"])) == D("50.00")
    assert D(str(d["profit_after_voucher"])) == D(str((await _resultado(test_client, h))["net_profit"])) == D("33.24")

    # venda sem vale não tem os dois campos
    s2 = (await test_client.post(f"{API}/sales/", headers=h, json={
        "payment_method": "pix", "items": [{"product_id": p.id, "variant_id": vb.id, "quantity": 1, "unit_price": str(PRECO)}],
        "payments": [{"amount": str(PRECO), "payment_method": "pix"}]})).json()
    d2 = (await test_client.get(f"{API}/sales/{s2['id']}", headers=h)).json()
    assert d2["voucher_amount"] is None and d2["profit_after_voucher"] is None
    assert d2["profit_margin_after_voucher_percent"] is None


async def test_cancelar_a_venda_tira_o_vale_do_resultado(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    sale_id = (await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va))).json()["id"]
    assert D(str((await _resultado(test_client, h))["vouchers_total"])) == VALE
    r = await test_client.post(f"{API}/sales/{sale_id}/cancel", headers=h, params={"reason": "Lançada errado"})
    assert r.status_code == 200, r.text
    res = await _resultado(test_client, h)
    assert D(str(res["vouchers_total"])) == 0 and res["vouchers_count"] == 0 and D(str(res["net_profit"])) == 0


async def test_quem_nao_e_admin_ve_o_vale_dentro_de_gastos_da_loja_e_o_lucro_nao_muda(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a=str(PRECO), custo=float(CUSTO))
    assert (await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va))).status_code == 201
    adm = await _resultado(test_client, h)
    gerente = await _user(async_session, t_id, UserRole.MANAGER)
    ger = await _resultado(test_client, gerente)
    assert D(str(adm["vouchers_total"])) == VALE and D(str(adm["total_expenses"])) == 0
    assert D(str(ger["vouchers_total"])) == 0 and ger["vouchers_count"] == 0 and D(str(ger["total_expenses"])) == VALE
    assert D(str(ger["net_profit"])) == D(str(adm["net_profit"])) == D("-16.76")


async def test_financeiro_vale_nao_entra_dinheiro_e_a_conta_continua_fechando(test_client, async_session, test_user):
    t_id, h, p, va, ids = await _loja(test_client, async_session, test_user)

    def ponte(rec):
        return {ln["key"]: ln["amount"] for ln in rec["bridge"]["lines"]}

    # peça de R$ 100,00: R$ 30,00 em Vale-compras e R$ 70,00 no PIX. Só os R$ 70,00 entram em conta.
    r = await test_client.post(f"{API}/sales/", headers=h, json=_corpo(p, va, preco=D("100.00"), vale=D("30.00")))
    assert r.status_code == 201, r.text
    sale_id, item_id = r.json()["id"], r.json()["items"][0]["id"]
    rec = await _rec(test_client, h)
    b = rec["bridge"]
    assert b["sold"] == 100.0 and ponte(rec)["vouchers"] == -30.0
    assert b["change_in_accounts"] == 70.0 and b["residual"] == 0 and b["status"] == "ok", b
    assert rec["status"] == "ok" and rec["difference"] == 0

    # devolve a peça: o PIX volta (R$ 70,00), o vale não é dinheiro e a ponte continua sem sobra
    r = await test_client.post(f"{API}/returns/{sale_id}", headers=h, json={"reason": "Não serviu", "items": [{"sale_item_id": item_id, "quantity": 1}]})
    assert r.status_code == 201, r.text
    rec = await _rec(test_client, h)
    b = rec["bridge"]
    assert b["change_in_accounts"] == 0.0 and b["residual"] == 0 and b["status"] == "ok", b
    assert ponte(rec)["vouchers"] == -30.0 and ponte(rec)["noncash_refunds"] == 30.0
