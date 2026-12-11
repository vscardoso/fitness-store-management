"""Crediário: receber escolhendo EM QUAIS parcelas o dinheiro entra (caso da Érika, 10/12/2026).

Ela pagou parcelas de DUAS compras, mas o app só sabia abater das mais antigas (uma compra só). Provado aqui: o recebimento da
cliente continua abatendo por vencimento quando não há escolha; com `allocations` o dinheiro entra exatamente nas parcelas
marcadas, de compras diferentes, com valor parcial permitido; qualquer parcela que não sirva recusa o recebimento INTEIRO
(tudo ou nada); o histórico guarda a escolha; a lista devolve o número da venda para a tela distinguir as compras."""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.models.audit_log import AuditLog
from app.models.receivable import ReceivablePayment
from tests.test_fiado import _aberto, _cliente, _venda
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse: limpa a loja 1 depois de cada teste)
from tests.test_troca import _cenario

pytestmark = pytest.mark.asyncio
API = "/api/v1/receivables"


async def _duas_compras(test_client, h, p, va, cid):
    """Compra A: 3 parcelas de 100,00 (semanais, vencem primeiro). Compra B: 2 parcelas de 50,00 (mensais, vencem depois)."""
    hoje = date.today()
    a = await _venda(test_client, h, p, va, cid, [{"amount": "300.00", "payment_method": "on_account", "installments": 3,
                                                   "first_due_date": (hoje + timedelta(days=7)).isoformat(), "interval_days": 7}],
                     qtd=3, preco="100.00")
    assert a.status_code in (200, 201), a.text
    b = await _venda(test_client, h, p, va, cid, [{"amount": "100.00", "payment_method": "on_account", "installments": 2,
                                                   "first_due_date": (hoje + timedelta(days=60)).isoformat(), "interval_days": 30}])
    assert b.status_code in (200, 201), b.text
    itens = (await _aberto(test_client, h, cid))["items"]
    por_venda = {}
    for i in itens:
        por_venda.setdefault(i["sale_id"], []).append(i)
    assert len(por_venda) == 2, itens
    (_, pa), (_, pb) = sorted(por_venda.items(), key=lambda kv: kv[1][0]["due_date"])
    assert [x["installments_total"] for x in pa] == [3, 3, 3] and [x["installments_total"] for x in pb] == [2, 2]
    return pa, pb


def _estado(itens):
    return {i["id"]: (i["received_amount"], i["status"]) for i in itens}


async def _todas(client, h, cid):
    """Todas as parcelas da cliente (a lista padrão só traz as em aberto: a paga some)."""
    r = await client.get(f"{API}?customer_id={cid}&status=all", headers=h)
    assert r.status_code == 200, r.text
    return _estado(r.json()["items"])


async def test_sem_escolha_continua_abatendo_das_mais_antigas(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    pa, pb = await _duas_compras(test_client, h, p, va, cid)

    r = await test_client.post(f"{API}/receive", headers=h, json={"customer_id": cid, "amount": "150.00", "payment_method": "pix"})
    assert r.status_code == 200, r.text
    est = await _todas(test_client, h, cid)
    # a regra de sempre: tudo da compra A (mais antiga), nada da B
    assert est[pa[0]["id"]] == (100.0, "paid") and est[pa[1]["id"]] == (50.0, "partial")
    assert est[pb[0]["id"]] == (0.0, "open") and est[pb[1]["id"]] == (0.0, "open")


async def test_escolhe_parcelas_de_duas_compras_e_o_resto_nao_muda(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    pa, pb = await _duas_compras(test_client, h, p, va, cid)

    # ela pagou a 1ª e a 2ª parcela da compra A e a 1ª da compra B (100 + 100 + 50)
    corpo = {"customer_id": cid, "amount": "250.00", "payment_method": "pix", "received_on": date.today().isoformat(),
             "allocations": [{"receivable_id": pa[0]["id"], "amount": "100.00"}, {"receivable_id": pa[1]["id"], "amount": "100.00"},
                             {"receivable_id": pb[0]["id"], "amount": "50.00"}]}
    r = await test_client.post(f"{API}/receive", headers=h, json=corpo)
    assert r.status_code == 200, r.text
    assert r.json()["received"] == 250.0
    assert sorted(r.json()["receivables"]) == sorted([pa[0]["id"], pa[1]["id"], pb[0]["id"]])

    est = await _todas(test_client, h, cid)
    assert est[pa[0]["id"]] == (100.0, "paid") and est[pa[1]["id"]] == (100.0, "paid") and est[pb[0]["id"]] == (50.0, "paid")
    assert est[pa[2]["id"]] == (0.0, "open") and est[pb[1]["id"]] == (0.0, "open")     # as não escolhidas ficam como estavam

    # o dinheiro é um recebimento por parcela, na forma e no dia certos
    pagos = (await test_client.get(f"{API}/{pb[0]['id']}/payments", headers=h)).json()
    assert [(x["amount"], x["payment_method"]) for x in pagos] == [(50.0, "pix")]


async def test_valor_parcial_numa_parcela_escolhida(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    pa, pb = await _duas_compras(test_client, h, p, va, cid)
    r = await test_client.post(f"{API}/receive", headers=h, json={"customer_id": cid, "payment_method": "cash", "allocations": [
        {"receivable_id": pb[1]["id"], "amount": "20.00"}, {"receivable_id": pa[0]["id"], "amount": "0.06"}]})
    assert r.status_code == 200, r.text          # sem `amount`: vale a soma das parcelas
    assert r.json()["received"] == 20.06
    est = await _todas(test_client, h, cid)
    assert est[pb[1]["id"]] == (20.0, "partial") and est[pa[0]["id"]] == (0.06, "partial")


@pytest.mark.parametrize("quebra", ["valor_diferente", "passa_da_parcela", "repetida", "vazia", "item_invalido", "forma",
                                    "valor_zero", "outra_cliente", "parcela_ja_paga", "muitas"])
async def test_recusa_nao_recebe_nada(test_client, async_session, test_user, quebra):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    outra = await _cliente(async_session, t_id, nome="Outra Cliente")
    pa, pb = await _duas_compras(test_client, h, p, va, cid)
    # a parcela da OUTRA cliente (crediário antigo) e uma parcela já paga da primeira
    r = await test_client.post(f"{API}/opening", headers=h, json={"customer_id": outra, "amount": "80.00", "due_date": (date.today() + timedelta(days=3)).isoformat()})
    assert r.status_code == 200, r.text
    alheia = (await _aberto(test_client, h, outra))["items"][0]
    r = await test_client.post(f"{API}/receive", headers=h, json={"customer_id": cid, "receivable_id": pa[2]["id"], "amount": "100.00", "payment_method": "cash"})
    assert r.status_code == 200, r.text
    antes = (await _todas(test_client, h, cid)) | (await _todas(test_client, h, outra))
    n_pag_antes = len((await async_session.execute(select(ReceivablePayment))).scalars().all())

    boa = {"receivable_id": pa[0]["id"], "amount": "100.00"}
    # `amount` bate com a soma em todos os casos (menos `valor_diferente`): assim só a regra do caso pode recusar
    casos = {
        "valor_diferente": {"amount": "99.00", "allocations": [boa]},
        "passa_da_parcela": {"amount": "150.01", "allocations": [{"receivable_id": pb[0]["id"], "amount": "50.01"}, boa]},
        "repetida": {"amount": "110.00", "allocations": [boa, {"receivable_id": pa[0]["id"], "amount": "10.00"}]},
        "vazia": {"amount": "10.00", "allocations": []},
        "item_invalido": {"amount": "100.00", "allocations": [boa, "texto"]},
        "forma": {"amount": "100.00", "allocations": [boa], "payment_method": "cheque"},
        "valor_zero": {"amount": "100.00", "allocations": [boa, {"receivable_id": pb[0]["id"], "amount": "0"}]},
        "outra_cliente": {"amount": "110.00", "allocations": [boa, {"receivable_id": alheia["id"], "amount": "10.00"}]},
        "parcela_ja_paga": {"amount": "110.00", "allocations": [boa, {"receivable_id": pa[2]["id"], "amount": "10.00"}]},
        "muitas": {"amount": "0.31", "allocations": [{"receivable_id": pb[0]["id"], "amount": "0.01"}] * 31},
    }
    corpo = {"customer_id": cid, "payment_method": "pix", **casos[quebra]}
    r = await test_client.post(f"{API}/receive", headers=h, json=corpo)
    assert r.status_code in (400, 404, 409), (quebra, r.status_code, r.text)

    # nada mudou: nem a parcela boa (tudo ou nada) nem os recebimentos gravados
    depois = (await _todas(test_client, h, cid)) | (await _todas(test_client, h, outra))
    assert depois == antes, quebra
    async_session.expire_all()
    assert len((await async_session.execute(select(ReceivablePayment))).scalars().all()) == n_pag_antes, quebra


async def test_deixa_um_registro_no_historico_com_a_escolha(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    pa, pb = await _duas_compras(test_client, h, p, va, cid)
    corpo = {"customer_id": cid, "amount": "150.00", "payment_method": "pix", "allocations": [
        {"receivable_id": pa[0]["id"], "amount": "100.00"}, {"receivable_id": pb[0]["id"], "amount": "50.00"}]}
    r = await test_client.post(f"{API}/receive", headers=h, json=corpo)
    assert r.status_code == 200, r.text
    async_session.expire_all()
    logs = (await async_session.execute(select(AuditLog).where(AuditLog.tenant_id == t_id, AuditLog.action == "RECEIVABLE_RECEIVED"))).scalars().all()
    assert len(logs) == 1
    detalhe = json.loads(logs[0].detail)
    assert detalhe["corpo"]["amount"] == "150.00"
    assert [(a["receivable_id"], a["amount"]) for a in detalhe["corpo"]["allocations"]] == [(pa[0]["id"], "100.00"), (pb[0]["id"], "50.00")]


async def test_lista_devolve_o_numero_da_venda_e_nulo_no_crediario_antigo(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    pa, pb = await _duas_compras(test_client, h, p, va, cid)
    assert pa[0]["sale_number"] and pb[0]["sale_number"] and pa[0]["sale_number"] != pb[0]["sale_number"]
    assert {x["sale_number"] for x in pa} == {pa[0]["sale_number"]}
    antigo = await _cliente(async_session, t_id, nome="Cliente Antiga")
    r = await test_client.post(f"{API}/opening", headers=h, json={"customer_id": antigo, "amount": "40.00", "due_date": (date.today() + timedelta(days=5)).isoformat()})
    assert r.status_code == 200, r.text
    item = (await _aberto(test_client, h, antigo))["items"][0]
    assert item["sale_id"] is None and item["sale_number"] is None
