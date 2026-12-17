"""Filtro de período do Início (dashboard): Hoje, Ontem, 7 e 15 dias e duas datas escolhidas no calendário.

Vendas do período, mais vendidos e compras usam a mesma conta de datas (`get_period_dates`). As datas de cada atalho
são conferidas aqui, à parte, com `timedelta`; o total do período vem de uma venda de R$ 100,00 feita hoje."""
from datetime import timedelta
from decimal import Decimal as D

import pytest

from app.core.timezone import today_brazil
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario

pytestmark = pytest.mark.asyncio
API = "/api/v1/dashboard"
DIA = timedelta(days=1)


async def _get(c, h, path, **params):
    return await c.get(f"{API}/{path}", headers=h, params=params)


async def _vende(c, h, p, v, preco="100.00"):
    r = await c.post("/api/v1/sales/", headers=h, json={
        "payment_method": "pix",
        "items": [{"product_id": p.id, "variant_id": v.id, "quantity": 1, "unit_price": preco}],
        "payments": [{"amount": preco, "payment_method": "pix"}]})
    assert r.status_code == 201, r.text


async def test_atalhos_dao_as_datas_certas_nas_tres_telas_do_inicio(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="100.00", custo=40.0)
    hoje = today_brazil()
    esperado = {
        "today": (hoje, hoje, "Hoje"),
        "yesterday": (hoje - DIA, hoje - DIA, "Ontem"),
        "last_7_days": (hoje - 6 * DIA, hoje, "Últimos 7 dias"),        # hoje e os 6 dias antes
        "last_15_days": (hoje - 14 * DIA, hoje, "Últimos 15 dias"),
        "last_30_days": (hoje - 30 * DIA, hoje, "Últimos 30 dias"),     # o de sempre: não mudou
        "this_month": (hoje.replace(day=1), hoje, "Este Mês"),
    }
    for chave, (de, ate, rotulo) in esperado.items():
        r = await _get(test_client, h, "sales/monthly", period=chave)
        assert r.status_code == 200, r.text
        per = r.json()["period"]
        assert (per["from"], per["to"], per["label"]) == (str(de), str(ate), rotulo), chave
        # o período anterior tem a mesma duração e termina na véspera
        dur = (ate - de).days + 1
        prev = r.json()["previous_period"]
        assert prev["to"] == str(de - DIA) and prev["from"] == str(de - DIA - (dur - 1) * DIA), chave
        for outra in ("purchases", "top-products"):
            r2 = await _get(test_client, h, outra, period=chave)
            assert r2.status_code == 200, r2.text
            assert (r2.json()["period"]["from"], r2.json()["period"]["to"]) == (str(de), str(ate)), (outra, chave)


async def test_total_de_hoje_ontem_e_sete_dias_bate_com_a_venda_feita_agora(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="100.00", custo=40.0)
    await _vende(test_client, h, p, va)
    hoje = today_brazil()

    async def total(**q):
        r = await _get(test_client, h, "sales/monthly", **q)
        assert r.status_code == 200, r.text
        return D(str(r.json()["total"])), r.json()["count"]

    assert await total(period="today") == (D("100.00"), 1)
    assert await total(period="yesterday") == (D("0"), 0)
    assert await total(period="last_7_days") == (D("100.00"), 1)
    assert await total(period="custom", start_date=str(hoje), end_date=str(hoje)) == (D("100.00"), 1)
    assert await total(period="custom", start_date=str(hoje - 10 * DIA), end_date=str(hoje - 5 * DIA)) == (D("0"), 0)
    # as datas de fora do dia não pegam a venda de hoje, mesmo no mês: ontem..ontem não tem nada
    assert await total(period="custom", start_date=str(hoje - DIA), end_date=str(hoje - DIA)) == (D("0"), 0)


async def test_datas_escolhidas_viram_o_rotulo_e_a_data_final_futura_vira_hoje(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="100.00", custo=40.0)
    hoje = today_brazil()

    r = await _get(test_client, h, "sales/monthly", period="custom", start_date=str(hoje), end_date=str(hoje))
    assert r.json()["period"]["label"] == hoje.strftime("%d/%m/%Y")           # um dia só: só a data

    de, ate = hoje - 10 * DIA, hoje - 5 * DIA
    r = await _get(test_client, h, "sales/monthly", period="custom", start_date=str(de), end_date=str(ate))
    per = r.json()["period"]
    assert (per["from"], per["to"]) == (str(de), str(ate))
    assert per["label"].endswith(ate.strftime("%d/%m/%Y")) and " a " in per["label"]
    if de.year == ate.year:
        assert per["label"] == f"{de.strftime('%d/%m')} a {ate.strftime('%d/%m/%Y')}"

    r = await _get(test_client, h, "top-products", period="custom", start_date=str(hoje - 3 * DIA), end_date=str(hoje + 5 * DIA))
    assert r.status_code == 200 and r.json()["period"]["to"] == str(hoje)      # futuro vira hoje: mostra o que valeu

    # mesmas datas em outra rodada: a chave do cache leva as datas, não devolve o período de antes
    r1 = await _get(test_client, h, "purchases", period="custom", start_date=str(de), end_date=str(ate))
    r2 = await _get(test_client, h, "purchases", period="custom", start_date=str(hoje - 2 * DIA), end_date=str(hoje))
    assert r1.json()["period"]["from"] == str(de) and r2.json()["period"]["from"] == str(hoje - 2 * DIA)


async def test_datas_erradas_dao_422_com_a_frase_certa(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user, price_a="100.00", custo=40.0)
    hoje = today_brazil()
    casos = [
        (dict(period="custom"), "Informe a data inicial e a data final."),
        (dict(period="custom", start_date=str(hoje)), "Informe a data inicial e a data final."),
        (dict(period="custom", start_date=str(hoje + DIA), end_date=str(hoje + 2 * DIA)), "A data inicial ainda não chegou."),
        (dict(period="custom", start_date=str(hoje), end_date=str(hoje - DIA)), "A data inicial vem depois da data final."),
        (dict(period="custom", start_date=str(hoje - 400 * DIA), end_date=str(hoje)), "Escolha no máximo 1 ano por vez."),
    ]
    for q, frase in casos:
        for caminho in ("sales/monthly", "purchases", "top-products"):
            r = await _get(test_client, h, caminho, **q)
            assert r.status_code == 422 and r.json()["detail"] == frase, (caminho, q, r.text)

    # exatamente 1 ano (366 dias entre as datas) ainda vale
    r = await _get(test_client, h, "sales/monthly", period="custom", start_date=str(hoje - 366 * DIA), end_date=str(hoje))
    assert r.status_code == 200, r.text
