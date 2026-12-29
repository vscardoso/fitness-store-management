"""Planilha do relatório de vendas: a soma das linhas é a mesma da tela, com desconto, troca, devolução, dois meios e cancelada no meio."""
import io
from datetime import date
from decimal import Decimal as D

import pytest
from openpyxl import load_workbook

from app.models.user import UserRole
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)
from tests.test_troca import _cenario, _vender

pytestmark = pytest.mark.asyncio
XLSX, TELA = "/api/v1/reports/sales/xlsx", "/api/v1/reports/sales"


def _abas(r):
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats") and ".xlsx" in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Vendas", "Devoluções", "Resumo"]
    return wb


def _c(v):
    return D(str(v)).quantize(D("0.01"))


async def test_a_planilha_fecha_com_a_tela(test_client, async_session, test_user):
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    cli = await test_client.post("/api/v1/customers/", headers=h, json={"full_name": "=SOMA(A1) Cliente", "phone": "34999990000"})
    assert cli.status_code in (200, 201), cli.text
    base = {"items": [{"product_id": p.id, "variant_id": va.id, "quantity": 2, "unit_price": "100.00"}]}
    dois = await test_client.post("/api/v1/sales/", headers=h, json={
        **base, "customer_id": cli.json()["id"], "discount_amount": "20.00", "payment_method": "cash",
        "payments": [{"amount": "130.00", "payment_method": "cash"}, {"amount": "50.00", "payment_method": "pix"}]})
    assert dois.status_code in (200, 201), dois.text
    trocada, item = await _vender(test_client, h, p, va, 3, "100.00")
    cancelada, _ = await _vender(test_client, h, p, vb, 1, "100.00")
    assert (await test_client.post(f"/api/v1/sales/{cancelada}/cancel?reason=teste", headers=h)).status_code == 200
    r = await test_client.post(f"/api/v1/returns/{trocada}", headers=h, json={"reason": "Tamanho", "items": [
        {"sale_item_id": item, "quantity": 1, "replacement_variant_id": vb.id}]})
    assert r.status_code == 201, r.text
    r = await test_client.post(f"/api/v1/returns/{trocada}", headers=h, json={
        "reason": "Defeito", "refund_method": "cash", "items": [{"sale_item_id": item, "quantity": 1}]})
    assert r.status_code == 201, r.text

    tela = (await test_client.get(TELA, headers=h, params={"period": "today"})).json()
    wb = _abas(await test_client.get(XLSX, headers=h, params={"period": "today"}))
    vendas = list(wb["Vendas"].iter_rows(values_only=True))
    linhas, soma = vendas[1:-1], vendas[-1]
    assert [x[2] for x in linhas] == ["Troca", "Venda", "Venda"]                   # do mais novo para o mais antigo, sem a cancelada
    assert sum(_c(x[9]) for x in linhas) == _c(soma[9]) == D("580.00")             # 180 + 300 + 100 da troca
    assert all(_c(x[7]) - _c(x[8]) == _c(x[9]) for x in linhas)
    dois_meios = linhas[2]
    assert dois_meios[3] == "=SOMA(A1) Cliente" and wb["Vendas"]["D4"].data_type == "s", "nome não vira fórmula"
    assert dois_meios[6] == "Dinheiro R$ 130,00 + PIX R$ 50,00" and _c(dois_meios[8]) == D("20.00")
    assert linhas[0][6] == "Peça devolvida na troca" and linhas[1][6] == "Dinheiro"
    volta = list(wb["Devoluções"].iter_rows(values_only=True))
    assert [x[2] for x in volta[1:-1]] == ["Devolução", "Troca"] and _c(volta[-1][6]) == D("200.00")

    resumo = {r[0]: r[1] for r in wb["Resumo"].iter_rows(min_row=2, values_only=True)}
    assert resumo["Vendas feitas (trocas não contam)"] == tela["total_sales"] == 2
    receita = _c(resumo["Receita (vendas menos o que voltou)"])
    assert receita == _c(tela["total_revenue"]) == _c(soma[9]) - _c(volta[-1][6])
    assert _c(resumo["Lucro das vendas (receita menos custo)"]) == _c(tela["total_profit"])
    assert -_c(resumo["Custo das peças vendidas"]) == _c(tela["total_cost"])
    for aba in wb:                                                                 # cabeçalho centralizado e com quebra em toda aba
        assert all(c.alignment.horizontal == "center" and c.alignment.vertical == "center" and c.alignment.wrap_text for c in aba[1])


async def test_datas_escolhidas_periodo_vazio_e_papeis(test_client, async_session, test_user):
    from tests.test_short_codes import _user
    t_id, h, p, va, vb = await _cenario(async_session, test_user)
    await _vender(test_client, h, p, va, 1, "100.00")
    hoje = date.today().isoformat()
    wb = _abas(await test_client.get(XLSX, headers=h, params={"start_date": hoje, "end_date": hoje}))
    assert wb["Vendas"].max_row == 3
    wb = _abas(await test_client.get(XLSX, headers=h, params={"start_date": "2020-01-01", "end_date": "2020-01-31"}))
    assert wb["Vendas"].max_row == 2 and wb["Vendas"]["A2"].value == "Soma" and wb["Vendas"]["J2"].value == 0
    assert (await test_client.get(XLSX, headers=h, params={"start_date": hoje})).status_code == 400
    assert (await test_client.get(XLSX)).status_code in (401, 403)
    for papel, esperado in ((UserRole.SELLER, 403), (UserRole.CASHIER, 403), (UserRole.MANAGER, 200)):
        assert (await test_client.get(XLSX, headers=await _user(async_session, t_id, papel))).status_code == esperado
