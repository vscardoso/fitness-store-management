"""Condicional com o MESMO pagamento do PDV: várias formas, parcelas, crediário, pontos, desconto e troco.

Garantia que o Victor exigiu (07/12/2026): as peças que NÃO ficaram com a cliente voltam ao estoque, exatamente uma vez, e
se o pagamento for recusado NADA fica gravado (envio continua enviado, peças reservadas, sem venda, sem perda), de modo que
tentar de novo depois do erro não devolve peça em dobro. A conservação por camada FIFO é conferida pelo oráculo do estresse.
"""
from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select

from tests.test_condicional import (  # noqa: F401  (fixtures autouse e auxiliares)
    URL, _cenario, _cliente, _criar, _devolver, _enviar, _estoque, _item, _limpa_vendas_e_envios, _upd,
)
from tests.test_estresse_condicional import confere
from tests.test_estresse_cenarios import foto
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)

pytestmark = pytest.mark.asyncio
D = Decimal


@pytest.fixture(autouse=True)
async def _limpa_extras(async_session):
    """Crediário, pontos e desconto por forma criados aqui não podem sobrar na loja 1 (compartilhada entre os testes)."""
    from app.models.loyalty import LoyaltyEntry
    from app.models.payment_discount import PaymentDiscount
    from app.models.receivable import Receivable
    modelos = [Receivable, LoyaltyEntry, PaymentDiscount]
    antes = {m: (await async_session.execute(select(func.coalesce(func.max(m.id), 0)))).scalar() for m in modelos}
    yield
    await async_session.rollback()
    for m in modelos:
        await async_session.execute(delete(m).where(m.id > antes[m]))
    await async_session.commit()


def _dec(x):
    return D(str(x))


async def _venda_e_pagamentos(db, sid):
    from app.models.sale import Payment, Sale
    db.expire_all()
    venda = (await db.execute(select(Sale).where(Sale.notes.like(f"%Condicional #{sid}%")))).scalar_one_or_none()
    if venda is None:
        return None, []
    pagos = (await db.execute(select(Payment).where(Payment.sale_id == venda.id).order_by(Payment.id))).scalars().all()
    return venda, [(str(getattr(p.payment_method, "value", p.payment_method)), _dec(p.amount), p.installments) for p in pagos]


async def _envio(client, h, sid):
    r = await client.get(f"{URL}/{sid}", headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _montar(test_client, async_session, test_user, *, estoque=10, custo=40, preco="100.00", qtd=5):
    ids, h = await _cenario(async_session, test_user, estoque=estoque, custo=custo, preco=preco)
    cid = await _cliente(test_client, h)
    s = await _criar(test_client, h, cid, [_item(ids, qtd, preco)])
    await _enviar(test_client, h, s["id"])
    assert await _estoque(async_session, ids.v) == estoque - qtd, "as peças do envio precisam estar reservadas"
    return ids, h, cid, s


async def _nada_mudou(test_client, async_session, h, ids, s, antes, *, reservadas):
    """O envio continua enviado, as peças continuam reservadas e nenhuma venda, perda ou ponto nasceu."""
    from app.models.customer import Customer
    from app.models.expense import Expense
    assert await foto(async_session, [ids.v]) == antes
    assert await _estoque(async_session, ids.v) == reservadas
    envio = await _envio(test_client, h, s["id"])
    assert envio["status"] == "SENT"
    for it in envio["items"]:
        assert (it["quantity_kept"], it["quantity_returned"], it["quantity_damaged"], it["quantity_lost"]) == (0, 0, 0, 0)
    venda, _ = await _venda_e_pagamentos(async_session, s["id"])
    assert venda is None, "uma venda ficou gravada mesmo com o pagamento recusado"
    perdas = (await async_session.execute(select(func.count(Expense.id)).where(
        Expense.description.like(f"%envio condicional #{s['id']}%")))).scalar()
    assert perdas == 0, "uma perda ficou gravada mesmo com o pagamento recusado"
    c = (await async_session.execute(select(Customer).where(Customer.id == envio["customer_id"]))).scalar_one()
    assert float(c.total_spent or 0) == 0 and (c.total_purchases or 0) == 0
    await confere(async_session, [ids.v])


# ─────────────────────────── o que ficou, o que voltou, o que se perdeu ───────────────────────────

async def test_duas_formas_de_pagamento_e_o_que_nao_ficou_volta_ao_estoque(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)           # 10 em estoque, 5 reservadas
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2, ret=2, dam=1)], payments=[
        {"payment_method": "cash", "amount": 80},
        {"payment_method": "credit_card", "amount": 120, "installments": 3},
    ])
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["status"] == "COMPLETED_PARTIAL_SALE"
    assert j["sale_id"] and j["sale_number"].startswith("VENDA-CS-")
    # só as 2 devolvidas voltam: as 2 que ficaram viraram venda e a danificada não volta
    assert await _estoque(async_session, ids.v) == 7
    venda, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert _dec(venda.total_amount) == D("200.00") and str(getattr(venda.status, "value", venda.status)) == "completed"
    assert pagos == [("cash", D("80.00"), 1), ("credit_card", D("120.00"), 3)]
    await confere(async_session, [ids.v])


async def test_todas_voltam_sem_pagamento_e_o_estoque_fica_inteiro(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], ret=5)])
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "RETURNED_NO_SALE" and r.json()["sale_id"] is None
    assert await _estoque(async_session, ids.v) == 10
    await confere(async_session, [ids.v])


# ─────────────────────────── formas de pagamento iguais às do PDV ───────────────────────────

async def test_cartao_parcelado_grava_as_parcelas_no_credito(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[
        {"payment_method": "credit_card", "amount": 200, "installments": 4}])
    assert r.status_code == 200, r.text
    _, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert pagos == [("credit_card", D("200.00"), 4)]      # antes virava um método "installments" sem número de parcelas


async def test_fiado_cria_as_parcelas_a_receber_da_cliente(test_client, async_session, test_user):
    from app.models.receivable import Receivable
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    primeiro = date.today() + timedelta(days=10)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[
        {"payment_method": "on_account", "amount": 200, "installments": 2,
         "first_due_date": primeiro.isoformat(), "interval_days": 15}])
    assert r.status_code == 200, r.text
    venda, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert pagos == [("on_account", D("200.00"), 2)]
    parcelas = (await async_session.execute(select(Receivable).where(Receivable.sale_id == venda.id).order_by(Receivable.installment_number))).scalars().all()
    assert [(p.customer_id, _dec(p.amount), p.due_date, p.status) for p in parcelas] == [
        (cid, D("100.00"), primeiro, "open"), (cid, D("100.00"), primeiro + timedelta(days=15), "open")]


async def test_dinheiro_acima_do_total_vira_troco_e_grava_so_o_que_ficou(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[{"payment_method": "cash", "amount": 250}])
    assert r.status_code == 200, r.text
    _, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert pagos == [("cash", D("200.00"), 1)]


async def test_pontos_da_cliente_pagam_parte_e_nao_geram_ponto_novo(test_client, async_session, test_user):
    from app.models.customer import Customer
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    r = await test_client.post(f"/api/v1/customers/{cid}/loyalty/adjust", headers=h, json={"points": 500, "note": "Saldo de teste"})
    assert r.status_code == 200, r.text                      # 500 pontos = R$ 50,00 (cada ponto vale R$ 0,10)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[
        {"payment_method": "loyalty_points", "amount": 50}, {"payment_method": "pix", "amount": 150}])
    assert r.status_code == 200, r.text
    _, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert pagos == [("loyalty_points", D("50.00"), 1), ("pix", D("150.00"), 1)]
    async_session.expire_all()
    c = (await async_session.execute(select(Customer).where(Customer.id == cid))).scalar_one()
    assert float(c.loyalty_points) == 15.0, "gastou 500 e ganhou 15 (1 a cada R$ 10 dos R$ 150 pagos em PIX)"


async def test_pontos_acima_do_saldo_recusa_e_nada_fica_gravado(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)
    antes = await foto(async_session, [ids.v])
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2, ret=3)], payments=[
        {"payment_method": "loyalty_points", "amount": 50}, {"payment_method": "pix", "amount": 150}])
    assert r.status_code == 400, r.text
    await _nada_mudou(test_client, async_session, h, ids, s, antes, reservadas=5)


async def test_desconto_geral_reduz_o_total_e_o_pagamento_confere(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], discount_amount=20,
                        payments=[{"payment_method": "pix", "amount": 180}])
    assert r.status_code == 200, r.text
    venda, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert (_dec(venda.subtotal), _dec(venda.discount_amount), _dec(venda.total_amount)) == (D("200.00"), D("20.00"), D("180.00"))
    assert pagos == [("pix", D("180.00"), 1)]


async def test_desconto_que_leva_abaixo_do_custo_e_recusado_e_nada_fica_gravado(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)           # custo R$ 40 por peça
    antes = await foto(async_session, [ids.v])
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=1, ret=4)], discount_amount=70,
                        payments=[{"payment_method": "cash", "amount": 30}])
    assert r.status_code == 400, r.text
    assert "custo" in r.text.lower()
    await _nada_mudou(test_client, async_session, h, ids, s, antes, reservadas=5)


async def test_desconto_da_forma_de_pagamento_vale_igual_ao_pdv(test_client, async_session, test_user):
    from app.models.payment_discount import PaymentDiscount
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    async_session.add(PaymentDiscount(tenant_id=ids.t, payment_method="pix", discount_percentage=D("10"), is_active=True))
    await async_session.commit()
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[{"payment_method": "pix", "amount": 180}])
    assert r.status_code == 200, r.text
    venda, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert _dec(venda.total_amount) == D("180.00") and _dec(venda.discount_amount) == D("20.00")
    assert pagos == [("pix", D("180.00"), 1)]


async def test_app_antigo_com_so_a_forma_de_pagamento_continua_funcionando_ate_com_desconto_do_pix(test_client, async_session, test_user):
    from app.models.payment_discount import PaymentDiscount
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    async_session.add(PaymentDiscount(tenant_id=ids.t, payment_method="pix", discount_percentage=D("10"), is_active=True))
    await async_session.commit()
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payment_method="pix")
    assert r.status_code == 200, r.text
    venda, pagos = await _venda_e_pagamentos(async_session, s["id"])
    assert _dec(venda.total_amount) == D("180.00")
    assert pagos == [("pix", D("180.00"), 1)]


# ─────────────────────────── garantia: pagamento recusado não mexe em nada ───────────────────────────

async def test_pagamento_insuficiente_nao_grava_nada_e_tentar_de_novo_nao_devolve_em_dobro(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)           # 5 reservadas, 5 em estoque
    antes = await foto(async_session, [ids.v])
    upds = [_upd(s["items"][0], kept=2, ret=2, dam=1)]
    r = await _devolver(test_client, h, s["id"], upds, payments=[{"payment_method": "cash", "amount": 50}])
    assert r.status_code == 400, r.text
    assert "insuficiente" in r.text.lower()
    await _nada_mudou(test_client, async_session, h, ids, s, antes, reservadas=5)       # as 2 que iam voltar NÃO voltaram
    # a lojista corrige o pagamento e finaliza: as 2 voltam UMA vez só (5 + 2 = 7, nunca 9)
    r = await _devolver(test_client, h, s["id"], upds, payments=[{"payment_method": "cash", "amount": 200}])
    assert r.status_code == 200, r.text
    assert await _estoque(async_session, ids.v) == 7
    await confere(async_session, [ids.v])


async def test_varias_tentativas_recusadas_seguidas_nao_mexem_no_estoque(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)
    antes = await foto(async_session, [ids.v])
    upds = [_upd(s["items"][0], kept=1, ret=4)]
    for pagamentos in (
        [{"payment_method": "cash", "amount": 10}],                                   # insuficiente
        [{"payment_method": "pix", "amount": 150}],                                   # acima do total em PIX: troco só em dinheiro
        [{"payment_method": "credit_card", "amount": 100, "installments": 13}],      # parcelas demais: 422
        [{"payment_method": "on_account", "amount": 120}],                           # crediário acima do total
    ):
        r = await _devolver(test_client, h, s["id"], upds, payments=pagamentos)
        assert r.status_code in (400, 422), (pagamentos, r.text)
        await _nada_mudou(test_client, async_session, h, ids, s, antes, reservadas=5)
    r = await _devolver(test_client, h, s["id"], upds, payments=[{"payment_method": "pix", "amount": 100}])
    assert r.status_code == 200, r.text
    assert await _estoque(async_session, ids.v) == 9                                   # 5 + as 4 devolvidas
    await confere(async_session, [ids.v])


async def test_pagamento_sem_nenhuma_peca_que_ficou_recusa_antes_de_mexer(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)
    antes = await foto(async_session, [ids.v])
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], ret=5)], payments=[{"payment_method": "cash", "amount": 100}])
    assert r.status_code == 400, r.text
    assert "não há o que cobrar" in r.text
    await _nada_mudou(test_client, async_session, h, ids, s, antes, reservadas=5)


async def test_fiado_acima_do_total_e_recusado_sem_gravar_a_venda(test_client, async_session, test_user):
    from app.models.receivable import Receivable
    ids, h, cid, s = await _montar(test_client, async_session, test_user, qtd=2)
    antes_receb = (await async_session.execute(select(func.count(Receivable.id)))).scalar()
    r = await _devolver(test_client, h, s["id"], [_upd(s["items"][0], kept=2)], payments=[{"payment_method": "on_account", "amount": 250}])
    assert r.status_code == 400, r.text
    assert (await async_session.execute(select(func.count(Receivable.id)))).scalar() == antes_receb
    assert (await _venda_e_pagamentos(async_session, s["id"]))[0] is None


async def test_finalizar_duas_vezes_nao_devolve_estoque_nem_cobra_em_dobro(test_client, async_session, test_user):
    ids, h, cid, s = await _montar(test_client, async_session, test_user)
    upds = [_upd(s["items"][0], kept=2, ret=3)]
    pag = [{"payment_method": "pix", "amount": 200}]
    assert (await _devolver(test_client, h, s["id"], upds, payments=pag)).status_code == 200
    assert await _estoque(async_session, ids.v) == 8
    r = await _devolver(test_client, h, s["id"], upds, payments=pag)
    assert r.status_code == 400, r.text
    assert await _estoque(async_session, ids.v) == 8
    from app.models.sale import Sale
    n = (await async_session.execute(select(func.count(Sale.id)).where(Sale.notes.like(f"%Condicional #{s['id']}%")))).scalar()
    assert n == 1
    await confere(async_session, [ids.v])
