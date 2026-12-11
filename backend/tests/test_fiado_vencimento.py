"""Crediário: mudar o vencimento de UMA parcela em aberto (a cliente negociou outra data).

Regras provadas aqui: só parcela em aberto ou parcial; valor, recebimento e as outras parcelas não mudam; o "vencido"
acompanha a data nova; data inválida, igual à de hoje na parcela ou além de 2 anos é recusada; só gerente ou admin;
cada mudança deixa UM registro no histórico com o dia antigo e o novo, e recusa não deixa registro."""
import json
from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.core.security import create_access_token, get_password_hash
from app.models.audit_log import AuditLog
from app.models.user import User, UserRole
from tests.test_fiado import _aberto, _cliente, _venda
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse: limpa a loja 1 depois de cada teste)
from tests.test_stock_check import _n
from tests.test_troca import _cenario

pytestmark = pytest.mark.asyncio
API = "/api/v1/receivables"
ACAO = "RECEIVABLE_DUE_DATE_CHANGED"


def _iso(d: date) -> str:
    return d.isoformat()


async def _antigo(client, h, cid, valores_e_dias):
    """Crediário antigo (sem venda): uma parcela por (valor, dias a partir de hoje). Devolve as parcelas em ordem de vencimento."""
    hoje = date.today()
    r = await client.post(f"{API}/opening", headers=h, json={"customer_id": cid, "installments": [
        {"amount": v, "due_date": _iso(hoje + timedelta(days=d))} for v, d in valores_e_dias]})
    assert r.status_code == 200, r.text
    return (await _aberto(client, h, cid))["items"]


async def _logs(db, t_id):
    db.expire_all()
    return (await db.execute(select(AuditLog).where(AuditLog.tenant_id == t_id, AuditLog.action == ACAO)
                             .order_by(AuditLog.id))).scalars().all()


async def _papel(db, t_id, papel):
    u = User(email=f"venc.{papel.value}{next(_n)}@example.com", full_name=f"Pessoa {papel.value}",
             hashed_password=get_password_hash("Senha1234"), role=papel, is_active=True, tenant_id=t_id)
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return {"Authorization": f"Bearer {create_access_token(data={'sub': str(u.id)})}"}


async def test_muda_so_a_data_da_parcela_e_deixa_registro(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    email = test_user.email          # lido antes: `_logs` expira a sessão e o objeto não carrega mais
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    first = hoje + timedelta(days=7)
    r = await _venda(test_client, h, p, va, cid, [{"amount": "100.00", "payment_method": "on_account", "installments": 3,
                                                   "first_due_date": _iso(first), "interval_days": 7}])
    assert r.status_code in (200, 201), r.text
    antes = await _aberto(test_client, h, cid)
    p1, p2, p3 = antes["items"]

    # negociou: a 2ª parcela passa para daqui a 30 dias
    novo = hoje + timedelta(days=30)
    r = await test_client.patch(f"{API}/{p2['id']}/due-date", headers=h, json={"due_date": _iso(novo)})
    assert r.status_code == 200, r.text
    assert r.json() == {"receivable_id": p2["id"], "old_due_date": p2["due_date"], "due_date": _iso(novo)}

    depois = await _aberto(test_client, h, cid)
    por_n = {i["installment_number"]: i for i in depois["items"]}
    assert por_n[2]["due_date"] == _iso(novo)
    # o resto da parcela e das outras não mudou (valor, status, recebido, datas)
    for n, antigo in ((1, p1), (2, p2), (3, p3)):
        for campo in ("amount", "outstanding", "received_amount", "status", "installment_number"):
            assert por_n[n][campo] == antigo[campo], (n, campo)
    assert por_n[1]["due_date"] == p1["due_date"] and por_n[3]["due_date"] == p3["due_date"]
    assert depois["summary"]["open_total"] == antes["summary"]["open_total"] == 100.0

    # a lista fica em ordem de vencimento com a data nova (a 2ª agora é a última)
    assert [i["installment_number"] for i in depois["items"]] == [1, 3, 2]

    # histórico: um registro, com quem fez e o dia de antes e de depois
    (log,) = await _logs(async_session, t_id)
    d = json.loads(log.detail)
    assert d["antes"] == {"due_date": p2["due_date"]} and d["depois"] == {"due_date": _iso(novo)}
    assert log.entity_id == p2["id"] and log.user_email == email


async def test_vencida_deixa_de_ser_vencida_com_a_data_nova_e_volta_se_for_para_o_passado(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    (parcela,) = await _antigo(test_client, h, cid, [("50", -5)])
    assert parcela["overdue"] is True
    s = (await _aberto(test_client, h, cid))["summary"]
    assert (s["overdue_total"], s["due_this_week"]) == (50.0, 0)

    # negociou para daqui a 3 dias: sai do vencido e entra em "vence em 7 dias"
    r = await test_client.patch(f"{API}/{parcela['id']}/due-date", headers=h, json={"due_date": _iso(hoje + timedelta(days=3))})
    assert r.status_code == 200, r.text
    d = await _aberto(test_client, h, cid)
    assert d["items"][0]["overdue"] is False
    assert (d["summary"]["overdue_total"], d["summary"]["due_this_week"], d["summary"]["open_total"]) == (0, 50.0, 50.0)
    assert (await test_client.get(f"{API}?status=overdue&customer_id={cid}", headers=h)).json()["items"] == []

    # corrigir para uma data passada é permitido (lançamento errado): volta a ser vencida
    r = await test_client.patch(f"{API}/{parcela['id']}/due-date", headers=h, json={"due_date": _iso(hoje - timedelta(days=2))})
    assert r.status_code == 200, r.text
    d = await _aberto(test_client, h, cid)
    assert d["items"][0]["overdue"] is True and d["summary"]["overdue_total"] == 50.0
    assert len(await _logs(async_session, t_id)) == 2


async def test_parcela_parcialmente_paga_pode_mudar_e_o_recebido_continua(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    (parcela,) = await _antigo(test_client, h, cid, [("100", 2)])
    r = await test_client.post(f"{API}/receive", headers=h, json={"customer_id": cid, "amount": "40", "payment_method": "cash"})
    assert r.status_code == 200, r.text
    parcial = (await _aberto(test_client, h, cid))["items"][0]
    assert (parcial["status"], parcial["received_amount"], parcial["outstanding"]) == ("partial", 40.0, 60.0)

    r = await test_client.patch(f"{API}/{parcela['id']}/due-date", headers=h, json={"due_date": _iso(hoje + timedelta(days=20))})
    assert r.status_code == 200, r.text
    depois = (await _aberto(test_client, h, cid))["items"][0]
    assert (depois["status"], depois["received_amount"], depois["outstanding"], depois["due_date"]) == (
        "partial", 40.0, 60.0, _iso(hoje + timedelta(days=20)))
    assert len(depois["payments"]) == 1


async def test_recusas_nao_mudam_nada_e_nao_deixam_registro(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    a, b = await _antigo(test_client, h, cid, [("30", 5), ("30", 10)])
    url = f"{API}/{a['id']}/due-date"

    # mesma data
    r = await test_client.patch(url, headers=h, json={"due_date": a["due_date"]})
    assert r.status_code == 409 and "já é a data" in r.json()["detail"], r.text
    # data inválida, vazia, ausente
    for corpo in ({"due_date": "31/12/2026"}, {"due_date": "2026-02-30"}, {"due_date": ""}, {"due_date": None}, {}):
        r = await test_client.patch(url, headers=h, json=corpo)
        assert r.status_code == 400 and "Novo vencimento" in r.json()["detail"], (corpo, r.text)
    # além de 2 anos (erro de digitação do ano)
    r = await test_client.patch(url, headers=h, json={"due_date": _iso(date(hoje.year + 3, hoje.month, 1))})
    assert r.status_code == 400 and "2 anos" in r.json()["detail"], r.text
    # perto do limite ainda passa
    r = await test_client.patch(url, headers=h, json={"due_date": _iso(hoje + timedelta(days=700))})
    assert r.status_code == 200, r.text
    # parcela que não existe
    r = await test_client.patch(f"{API}/999999/due-date", headers=h, json={"due_date": _iso(hoje)})
    assert r.status_code == 404, r.text

    # b não foi tocada; a só tem a mudança do limite
    itens = {i["id"]: i for i in (await _aberto(test_client, h, cid))["items"]}
    assert itens[b["id"]]["due_date"] == b["due_date"]
    assert itens[a["id"]]["due_date"] == _iso(hoje + timedelta(days=700))
    # recusa não deixa registro: só a mudança que deu certo
    assert len(await _logs(async_session, t_id)) == 1


async def test_parcela_paga_ou_cancelada_nao_muda(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    paga, cancelada, aberta = await _antigo(test_client, h, cid, [("20", 1), ("20", 2), ("20", 3)])
    r = await test_client.post(f"{API}/receive", headers=h, json={"receivable_id": paga["id"], "amount": "20", "payment_method": "pix"})
    assert r.status_code == 200, r.text
    assert (await test_client.post(f"{API}/{cancelada['id']}/cancel", headers=h)).status_code == 200

    for rec in (paga, cancelada):
        r = await test_client.patch(f"{API}/{rec['id']}/due-date", headers=h, json={"due_date": _iso(hoje + timedelta(days=40))})
        assert r.status_code == 409 and "em aberto" in r.json()["detail"], (rec["id"], r.text)
    assert await _logs(async_session, t_id) == []

    # desfazendo o recebimento a parcela volta a ser em aberto e então pode mudar
    pay = (await test_client.get(f"{API}/{paga['id']}/payments", headers=h)).json()[0]
    assert (await test_client.delete(f"{API}/payments/{pay['id']}", headers=h)).status_code == 200
    r = await test_client.patch(f"{API}/{paga['id']}/due-date", headers=h, json={"due_date": _iso(hoje + timedelta(days=40))})
    assert r.status_code == 200, r.text
    assert aberta["status"] == "open"


async def test_so_gerente_ou_admin_muda_o_vencimento(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cid = await _cliente(async_session, t_id)
    hoje = date.today()
    (parcela,) = await _antigo(test_client, h, cid, [("30", 5)])
    url = f"{API}/{parcela['id']}/due-date"
    corpo = {"due_date": _iso(hoje + timedelta(days=15))}

    for papel in (UserRole.CASHIER, UserRole.SELLER):
        r = await test_client.patch(url, headers=await _papel(async_session, t_id, papel), json=corpo)
        assert r.status_code == 403, (papel, r.text)
    assert (await _aberto(test_client, h, cid))["items"][0]["due_date"] == parcela["due_date"]
    assert await _logs(async_session, t_id) == []

    r = await test_client.patch(url, headers=await _papel(async_session, t_id, UserRole.MANAGER), json=corpo)
    assert r.status_code == 200, r.text
    assert (await _aberto(test_client, h, cid))["items"][0]["due_date"] == corpo["due_date"]
