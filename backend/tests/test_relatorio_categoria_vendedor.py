"""Relatório de vendas: categoria que fecha zerada some da lista, e vendedor que só fez troca aparece com a troca.

Caso real (18/12/2026, loja de produção):
- "Shorts R$ 0,00 · 0 peças · 0% da receita · lucro R$ 0,00": peça vendida e devolvida por inteiro no mesmo período.
- "Victor R$ 64,95 · 0 vendas · ticket médio R$ 0,00": venda de troca. Soma na receita do vendedor (peças novas que o cliente
  levou), mas não conta como venda, porque a troca continua a venda original.
O esperado é calculado AQUI, em Decimal, sem ler a regra do app."""
from decimal import Decimal as D

import pytest

from app.services.sales_report_pdf_service import ticket_do_vendedor, vendas_e_trocas
from tests.test_lot_costs import _limpa_loja_1  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)
from tests.test_short_codes import _user
from tests.test_troca import _cenario, _vender

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def _relatorio(c, h):
    r = await c.get(f"{API}/reports/sales", headers=h, params={"period": "this_month"})
    assert r.status_code == 200, r.text
    return r.json()


async def _devolve(c, h, sale_id, item_id, qtd=1, **item):
    r = await c.post(f"{API}/returns/{sale_id}", headers=h, json={
        "reason": "Cliente desistiu", "items": [{"sale_item_id": item_id, "quantity": qtd, **item}]})
    assert r.status_code == 201, r.text
    return r.json()


async def test_categoria_que_vendeu_e_devolveu_tudo_some_da_lista_e_a_conta_continua_fechando(test_client, async_session, test_user):
    _, h, p1, va1, _vb1 = await _cenario(async_session, test_user)          # categoria do "Shorts"
    _, _, p2, va2, _vb2 = await _cenario(async_session, test_user)          # outra categoria, que fica com venda
    s1, i1 = await _vender(test_client, h, p1, va1, 1, "100.00")
    await _vender(test_client, h, p2, va2, 2, "100.00")

    antes = await _relatorio(test_client, h)
    assert sorted(c["pieces"] for c in antes["by_category"]) == [1, 2]       # as duas categorias vendem
    assert float(antes["total_revenue"]) == 300.0

    await _devolve(test_client, h, s1, i1, 1)                                # o "Shorts" volta inteiro
    depois = await _relatorio(test_client, h)
    assert [c["pieces"] for c in depois["by_category"]] == [2], depois["by_category"]   # sumiu a linha de 0 peça
    cat = depois["by_category"][0]
    assert float(cat["revenue"]) == 200.0 and float(cat["percentage"]) == 100.0
    # a conta fecha: o que sobrou na lista é a receita líquida do período
    assert D(str(depois["total_revenue"])) == sum(D(str(c["revenue"])) for c in depois["by_category"]) == D("200.00")


async def test_categoria_devolvida_sem_voltar_ao_estoque_continua_na_lista_porque_deu_prejuizo(test_client, async_session, test_user):
    """Peça com defeito (restock=False): zerou peças e receita, mas o custo dela ficou. Esconder a linha esconderia o prejuízo."""
    _, h, p1, va1, _vb1 = await _cenario(async_session, test_user, custo=40)
    _, _, p2, va2, _vb2 = await _cenario(async_session, test_user, custo=40)
    s1, i1 = await _vender(test_client, h, p1, va1, 1, "100.00")
    await _vender(test_client, h, p2, va2, 1, "100.00")
    await _devolve(test_client, h, s1, i1, 1, restock=False)
    rep = await _relatorio(test_client, h)
    zerada = [c for c in rep["by_category"] if c["pieces"] == 0]
    assert len(zerada) == 1, rep["by_category"]
    assert float(zerada[0]["revenue"]) == 0.0 and float(zerada[0]["profit"]) == -40.0
    assert D(str(rep["total_profit"])) == sum(D(str(c["profit"])) for c in rep["by_category"])   # lucro das linhas = lucro do período


async def test_vendedor_que_so_fez_troca_aparece_com_a_troca_e_sem_ticket_medio(test_client, async_session, test_user):
    from app.models.user import UserRole
    t_id, admin, p, va, vb = await _cenario(async_session, test_user)
    s, i = await _vender(test_client, admin, p, va, 5, "100.00")            # venda do admin
    gerente = await _user(async_session, t_id, UserRole.MANAGER)             # outra pessoa faz a troca
    corpo = await _devolve(test_client, gerente, s, i, 1, replacement_variant_id=vb.id)
    assert corpo["exchange_sale_id"] and float(corpo["net_amount"]) == 0.0

    rep = await _relatorio(test_client, admin)
    linhas = {(v["sales"], v["exchanges"]): v for v in rep["by_seller"]}
    assert set(linhas) == {(1, 0), (0, 1)}, rep["by_seller"]
    admin_, gerente_ = linhas[(1, 0)], linhas[(0, 1)]
    # esperado à parte: venda 500; devolução de 100 abate de quem vendeu; a troca (peça nova de 100) soma em quem trocou
    assert D(str(admin_["revenue"])) == D("400.00")
    assert D(str(gerente_["revenue"])) == D("100.00")
    assert float(gerente_["average_ticket"]) == 0.0                          # receita por venda: sem venda, não há ticket
    assert D(str(rep["total_revenue"])) == D("500.00") == sum(D(str(v["revenue"])) for v in rep["by_seller"])
    assert rep["total_sales"] == 1                                           # a troca não vira uma segunda venda

    # PDF: a coluna Vendas diz a troca, o ticket sem venda vira traço, e o PDF sai
    assert vendas_e_trocas(gerente_["sales"], gerente_["exchanges"]) == "0 + 1 troca"
    assert vendas_e_trocas(admin_["sales"], admin_["exchanges"]) == "1"
    assert ticket_do_vendedor(gerente_["sales"], gerente_["average_ticket"]) == "-"
    assert ticket_do_vendedor(admin_["sales"], admin_["average_ticket"]) == "R$ 400,00"
    pdf = await test_client.get(f"{API}/reports/sales/pdf", headers=admin, params={"period": "this_month"})
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"


async def test_texto_da_coluna_vendas_do_pdf():
    assert vendas_e_trocas(110, 0) == "110"
    assert vendas_e_trocas(19, 2) == "19 + 2 trocas"
    assert vendas_e_trocas(0, 1) == "0 + 1 troca"
    assert vendas_e_trocas(None, None) == "0"                                # servidor ou arquivo antigo sem o campo
    assert ticket_do_vendedor(0, 0) == "-" and ticket_do_vendedor(2, 50) == "R$ 50,00"
    assert "—" not in vendas_e_trocas(1, 1) and "(s)" not in vendas_e_trocas(1, 1)
