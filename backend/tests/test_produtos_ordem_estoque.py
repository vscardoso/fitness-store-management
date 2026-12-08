"""Lista de Produtos (Victor, 08/12/2026): produto zerado vai SEMPRE para o fim, não por acaso de ordem alfabética.
Ordem de `GET /products/grouped?sort=stock`: com estoque (A a Z), depois esgotado (vendeu e zerou), depois só catálogo
(zerado que nunca vendeu). A ordem vale na lista inteira e na paginação (zerado da página 1 não aparece antes de um com
estoque da página 2). Sem `sort` continua A a Z, como os seletores de produto esperam."""
import pytest

from tests.test_lot_costs import _limpa_loja_1, _loja_api, _lote, _produto  # noqa: F401  (fixture autouse)
from tests.test_relatorio_vendas_pdf import _limpa_vendas  # noqa: F401  (fixture autouse)

pytestmark = pytest.mark.asyncio
API = "/api/v1"


async def _vender(client, h, p, v, qtd):
    r = await client.post(f"{API}/sales/", headers=h, json={
        "payment_method": "cash", "items": [{"product_id": p.id, "variant_id": v.id, "quantity": qtd, "unit_price": "100.00"}],
        "payments": [{"amount": str(100 * qtd), "payment_method": "cash"}]})
    assert r.status_code in (200, 201), r.text


async def _cenario(db, test_user, client):
    """Quatro produtos cujos nomes embaralham a ordem alfabética em relação ao estoque."""
    t_id, token, cat = await _loja_api(db, test_user)
    h = {"Authorization": f"Bearer {token}"}
    catalogo, vc = await _produto(db, t_id, cat, "Aaa Só catálogo", "100.00")        # nunca teve entrada
    esgotado, ve = await _produto(db, t_id, cat, "Bbb Esgotado por venda", "100.00")
    com, vm = await _produto(db, t_id, cat, "Ccc Com estoque", "100.00")
    com2, vz = await _produto(db, t_id, cat, "Zzz Também com estoque", "100.00")
    await _lote(db, t_id, [(ve, esgotado, 2, 40), (vm, com, 3, 40), (vz, com2, 5, 40)])
    await db.commit()
    await _vender(client, h, esgotado, ve, 2)                                        # esgotou POR VENDA
    return h, {"catalogo": catalogo.id, "esgotado": esgotado.id, "com": com.id, "com2": com2.id}


async def _todos(client, h, **params):
    r = await client.get(f"{API}/products/grouped", headers=h, params={"limit": 500, **params})
    assert r.status_code == 200, r.text
    return r.json()


def _grupo(p):
    if p["total_stock"] > 0:
        return 0
    return 1 if p["has_sales"] else 2


async def test_sort_stock_poe_zerados_no_fim(test_client, async_session, test_user):
    h, ids = await _cenario(async_session, test_user, test_client)

    por_nome = [p["id"] for p in await _todos(test_client, h) if p["id"] in ids.values()]
    assert por_nome == [ids["catalogo"], ids["esgotado"], ids["com"], ids["com2"]]       # padrão: A a Z, como antes

    lista = await _todos(test_client, h, sort="stock")
    meus = [p["id"] for p in lista if p["id"] in ids.values()]
    assert meus == [ids["com"], ids["com2"], ids["esgotado"], ids["catalogo"]]          # estoque, esgotado, só catálogo
    # na loja inteira (não só nos quatro): nunca um grupo "melhor" depois de um "pior"
    grupos = [_grupo(p) for p in lista]
    assert grupos == sorted(grupos)


async def test_sort_stock_vale_na_paginacao(test_client, async_session, test_user):
    h, ids = await _cenario(async_session, test_user, test_client)
    inteira = [p["id"] for p in await _todos(test_client, h, sort="stock")]

    paginas, skip = [], 0
    while True:
        pagina = await _todos(test_client, h, sort="stock", limit=2, skip=skip)
        if not pagina:
            break
        paginas.extend(p["id"] for p in pagina)
        skip += 2
    assert paginas == inteira                                    # mesma ordem, página a página, sem repetir nem pular
    assert len(set(paginas)) == len(paginas)


async def test_sort_invalido_e_recusado(test_client, async_session, test_user):
    h, _ = await _cenario(async_session, test_user, test_client)
    r = await test_client.get(f"{API}/products/grouped", headers=h, params={"sort": "preco"})
    assert r.status_code == 422
