"""Resumo da lista de vendas: vem do servidor com a mesma conta do início (money_ledger), não da soma das vendas que a
tela já carregou (50 por vez). Devolução parcial abate só o que voltou; venda cancelada fica de fora."""
from datetime import date, timedelta

import pytest

from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _config
from tests.test_estorno_consistencia import _venda

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def test_resumo_do_periodo_conta_devolucao_e_ignora_cancelada(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)          # preço 100
    await _config(async_session, t_id, allow_money_refund=True, return_window_days=7)
    hoje = date.today()
    params = {"start_date": (hoje - timedelta(days=1)).isoformat(), "end_date": hoje.isoformat()}

    sale_id, item_id = await _venda(test_client, h, p, va, 3)            # R$ 300
    outra, _ = await _venda(test_client, h, p, va, 1)                    # R$ 100
    cancelada, _ = await _venda(test_client, h, p, va, 1)                # R$ 100, depois cancelada
    assert (await test_client.post(f"{API}/sales/{cancelada}/cancel?reason=teste", headers=h)).status_code == 200
    r = await test_client.post(f"{API}/returns/{sale_id}", headers=h, json={
        "reason": "não serviu", "items": [{"sale_item_id": item_id, "quantity": 1}]})
    assert r.status_code == 201, r.text

    s = (await test_client.get(f"{API}/sales/period-summary", params=params, headers=h)).json()
    assert s["gross_sales"] == 400 and s["refunds"] == 100 and s["revenue"] == 300
    assert s["sales_count"] == 2 and s["returns_count"] == 1
    assert s["average_ticket"] == 150 and s["pieces_sold"] == 3



async def test_resumo_recusa_periodo_invertido(test_client, test_user, async_session):
    t_id, h, *_ = await _cenario(async_session, test_user)
    r = await test_client.get(f"{API}/sales/period-summary", params={"start_date": "2026-12-08", "end_date": "2026-12-01"}, headers=h)
    assert r.status_code == 400
