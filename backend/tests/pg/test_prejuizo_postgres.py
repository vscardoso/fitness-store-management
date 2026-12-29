"""Prejuízo de peça e planilha de vendas no Postgres, com pedidos ao mesmo tempo (o SQLite dos outros testes não tem trava de linha).

Rodar: TEST_PG_URL=postgresql+asyncpg://postgres@127.0.0.1:55432/postgres pytest tests/pg/test_prejuizo_postgres.py -p no:cacheprovider --no-cov
"""
import asyncio
import io
from datetime import date

from tests.pg.test_concorrencia_vendas_postgres import (  # noqa: F401
    _cliente_pg, _confere, _devolve, _estoque, _novo_envio, _post_venda, _prepara, _status, _venda_ok, _zera_limites, COND, pg, pytestmark,
)

API = "/api/v1/expenses"


def _perda(pg, p, v, qtd, **extra):  # noqa: F811
    return pg.client.post(f"{API}/stock-losses", headers=pg.h, json={
        "product_id": p.id, "variant_id": v.id, "quantity": qtd, "unit_cost": "40.00", "expense_date": date.today().isoformat(), **extra})


async def test_prejuizo_e_venda_disputam_a_ultima_peca(pg):  # noqa: F811
    for rodada in range(6):
        p, (v,) = await _prepara(pg, [(1, 40)])
        rs = await asyncio.gather(_perda(pg, p, v, 1), _post_venda(pg, p, v, 1))
        assert len([r for r in rs if r.status_code in (200, 201)]) == 1, f"rodada {rodada}: {_status(rs)} {[r.text[:120] for r in rs]}"
        assert all(r.status_code < 500 for r in rs), _status(rs)
        assert await _estoque(pg, v.id) == 0


async def test_desfazer_tres_vezes_ao_mesmo_tempo_devolve_uma_so(pg):  # noqa: F811
    for rodada in range(6):
        p, (v,) = await _prepara(pg, [(3, 30), (5, 40)])
        perda = (await _perda(pg, p, v, 6)).json()
        assert await _estoque(pg, v.id) == 2 and perda["stock_pieces_out"] == 6
        rs = await asyncio.gather(*[pg.client.delete(f"{API}/{perda['id']}", headers=pg.h) for _ in range(3)])
        assert all(r.status_code < 500 for r in rs), _status(rs)
        assert any(r.status_code == 204 for r in rs), _status(rs)
        assert await _estoque(pg, v.id) == 8, f"rodada {rodada}: {_status(rs)}"
        await _confere(pg, [v.id])


async def test_perdida_do_condicional_volta_e_saidas_ficam_limpas(pg):  # noqa: F811
    cid = await _cliente_pg(pg)
    p, (v,) = await _prepara(pg, [(5, 40)])
    env = (await _novo_envio(pg, cid, p, v, 3)).json()
    assert (await pg.client.put(f"{COND}/{env['id']}/mark-as-sent", headers=pg.h, json={})).status_code == 200
    r = await pg.client.put(f"{COND}/{env['id']}/process-return", headers=pg.h, json={"items": [{
        "id": env["items"][0]["id"], "quantity_kept": 0, "quantity_returned": 1, "quantity_damaged": 0, "quantity_lost": 2, "status": "SENT"}]})
    assert r.status_code == 200, r.text
    assert await _estoque(pg, v.id) == 3
    perdas = (await pg.client.get(f"{API}/stock-losses", headers=pg.h)).json()
    lid = next(x["id"] for x in perdas if f"condicional #{env['id']} " in x["description"])
    assert (await pg.client.get(f"{API}/{lid}", headers=pg.h)).json()["stock_pieces_out"] == 2
    assert (await pg.client.delete(f"{API}/{lid}", headers=pg.h)).status_code == 204
    assert await _estoque(pg, v.id) == 5
    s = await pg.client.get("/api/v1/stock-entries/removals", headers=pg.h)
    assert s.status_code == 200 and all(x.get("reason") != "perda" or x.get("variant_id") != v.id for x in s.json()["items"])


async def test_planilha_de_vendas_no_postgres(pg):  # noqa: F811
    from openpyxl import load_workbook
    p, (v,) = await _prepara(pg, [(9, 40)])
    sale, item = await _venda_ok(pg, p, v, 3)
    r = await _devolve(pg, sale, [{"sale_item_id": item, "quantity": 1}])
    assert r.status_code == 201, r.text
    hoje = {"period": "today"}
    tela = (await pg.client.get("/api/v1/reports/sales", headers=pg.h, params=hoje)).json()
    r = await pg.client.get("/api/v1/reports/sales/xlsx", headers=pg.h, params=hoje)
    assert r.status_code == 200, r.text
    wb = load_workbook(io.BytesIO(r.content))
    vendas, volta = (list(wb[a].iter_rows(values_only=True)) for a in ("Vendas", "Devoluções"))
    resumo = {a: b for a, b in wb["Resumo"].iter_rows(min_row=2, values_only=True)}
    receita = round(sum(float(x[9]) for x in vendas[1:-1]) - sum(float(x[6]) for x in volta[1:-1]), 2)
    assert receita == round(float(tela["total_revenue"]), 2) == round(float(resumo["Receita (vendas menos o que voltou)"]), 2)
