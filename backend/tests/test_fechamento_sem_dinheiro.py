"""Fechamento, relatório do mês e extrato: pontos e Vale-compras não são dinheiro, e cada tela mostra só o que diz mostrar.

Achados da auditoria de 24/12/2026: o fechamento somava em "Entrou" as vendas pagas com pontos e Vale-compras, que não caem em
conta nenhuma: começo + entrou - saiu passava do "deveria ter" (R$ 256,77 no teste) e o relatório do mês dizia "a conta não bate".
O extrato de um banco mostrava as vendas da loja inteira. A tela de corrigir saldo prometia um pedido que não existia."""
from datetime import date
from decimal import Decimal as D

import pytest

from tests.test_fidelidade import _cliente, _config_fid, _programa_volta_ao_padrao, _venda  # noqa: F401  (fixture autouse)
from tests.test_financeiro_conta_fecha import _loja
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def _vende_de_tudo(client, db, h, p, va, t_id):
    """R$ 100 em dinheiro, R$ 100 no PIX, R$ 100 com R$ 30 de vale e R$ 100 com R$ 5 de pontos: entram 100 + 100 + 70 + 95."""
    await _config_fid(client, h, spend_per_point=10, point_value=0.50)
    cid = (await _cliente(db, t_id)).id
    for pagamentos in (
        [{"amount": "100", "payment_method": "cash"}],                                                 # 10 pontos = R$ 5,00
        [{"amount": "100", "payment_method": "pix"}],
        [{"amount": "70", "payment_method": "cash"}, {"amount": "30", "payment_method": "voucher", "payment_reference": "Sorteio"}],
        [{"amount": "95", "payment_method": "cash"}, {"amount": "5", "payment_method": "loyalty_points"}],
    ):
        r = await _venda(client, h, p, va, 1, cliente_id=cid, pagamentos=pagamentos)
        assert r.status_code in (200, 201), r.text


async def test_fechamento_e_relatorio_fecham_com_vale_e_pontos(test_client, async_session, test_user):
    t_id, h, p, va, _ids = await _loja(test_client, async_session, test_user)
    await _vende_de_tudo(test_client, async_session, h, p, va, t_id)
    hoje = date.today()
    f = (await test_client.get(f"{API}/finance/closings/{hoje.year}/{hoje.month}", headers=h)).json()
    vendas = {x["method"]: x["amount"] for x in f["entered"]["sales"]}
    assert vendas == {"cash": 265.0, "pix": 100.0}, "só a forma de pagamento que cai numa conta"
    assert f["entered"]["sales_no_money"] == 35.0
    # a conta que a pessoa faz com o papel na mão
    assert D(str(f["start_total"])) + D(str(f["entered"]["total"])) - D(str(f["left"]["total"])) == D(str(f["expected_total"]))
    assert f["check_ok"] is True

    m = (await test_client.get(f"{API}/reports/monthly", headers=h, params={"year": hoje.year, "month": hoje.month})).json()
    assert m["finance"]["check_ok"] is True and "não bate" not in str(m["attention"] if "attention" in m else m)


async def test_extrato_de_uma_conta_mostra_so_o_que_e_dela(test_client, async_session, test_user):
    t_id, h, p, va, ids = await _loja(test_client, async_session, test_user)
    await _vende_de_tudo(test_client, async_session, h, p, va, t_id)

    async def dia(**q):
        r = await test_client.get(f"{API}/finance/statement", headers=h, params=q)
        assert r.status_code == 200, r.text
        return r.json()["days"][0]

    todas = await dia()
    onde = {x["method"]: x["account"] for x in todas["by_method"]}
    assert onde["voucher"] == onde["loyalty_points"] == "não entra dinheiro"
    gaveta = await dia(account_id=ids["Gaveta"])
    assert gaveta["by_method"] == [] and gaveta["fiado_launched"] == [] and gaveta["net"] == 265.0


async def test_resumo_dos_pedidos_diz_se_ha_outro_administrador_para_aprovar(test_client, async_session, test_user):
    from app.models.user import UserRole
    from tests.test_short_codes import _user
    eu = test_user.id                                   # lido agora: depois do rollback o objeto expira
    t_id, h, *_ = await _loja(test_client, async_session, test_user)

    async def outros():
        return (await test_client.get(f"{API}/finance/approvals/summary", headers=h)).json()["others"]

    assert await outros() == 0
    await _user(async_session, t_id, UserRole.ADMIN)
    try:
        assert await outros() == 1
    finally:
        from sqlalchemy import update
        from app.models.user import User
        await async_session.rollback()
        await async_session.execute(update(User).where(User.tenant_id == t_id, User.id != eu).values(is_active=False))
        await async_session.commit()
