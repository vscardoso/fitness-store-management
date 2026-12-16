"""Código curto da etiqueta (#0001...) e PDF das etiquetas."""
import itertools
import subprocess
import tempfile
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select

from app.core.security import create_access_token, get_password_hash
from app.models.catalog_counter import CatalogCounter
from app.models.category import Category
from app.models.product import Product
from app.models.product_variant import ProductVariant
from app.models.store import Store
from app.models.user import User, UserRole
from app.services.short_code_service import format_short_code, parse_short_code, qr_payload

pytestmark = pytest.mark.asyncio
_seq = itertools.count(1)


@pytest.fixture(autouse=True)
def _tenant_de_verdade():
    """O conftest força a loja 1 em toda rota; aqui vale a loja do usuário logado."""
    from app.api.deps import get_current_tenant_id
    from app.main import app
    guardado = app.dependency_overrides.pop(get_current_tenant_id, None)
    yield
    if guardado is not None:
        app.dependency_overrides[get_current_tenant_id] = guardado
D = Decimal


async def _loja(db):
    n = next(_seq)
    store = Store(name=f"Loja Código {n}", slug=f"loja-codigo-{n}", subdomain=f"codigo-{n}", is_default=False, is_active=True)
    db.add(store)
    await db.flush()
    cat = Category(name=f"Cat {n}", slug=f"cat-codigo-{n}", tenant_id=store.id)
    db.add(cat)
    await db.flush()
    return store.id, cat.id


async def _produto(db, tenant_id, cat_id, nome="Legging", grade=(("Preto", "M"),), sku=True, preco="89.90"):
    n = next(_seq)
    p = Product(name=f"{nome} {n}", category_id=cat_id, tenant_id=tenant_id, base_price=D(preco))
    db.add(p)
    await db.flush()
    vs = []
    for i, (cor, tam) in enumerate(grade):
        v = ProductVariant(product_id=p.id, sku=f"SKU-{n}-{i}-{tenant_id}" if sku else None, color=cor, size=tam,
                           price=D(preco), tenant_id=tenant_id)
        db.add(v)
        vs.append(v)
    await db.flush()
    return p, vs


async def _user(db, tenant_id, role):
    n = next(_seq)
    u = User(email=f"etq.{role.value}.{n}@example.com", full_name="Pessoa", hashed_password=get_password_hash("Senha1234"),
             role=role, tenant_id=tenant_id, is_active=True)
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return {"Authorization": "Bearer " + create_access_token(data={"sub": str(u.id)}), "X-Tenant-Id": str(tenant_id)}


def _sem_override():
    """Chamar dentro do teste: a fixture test_client volta a forçar a loja 1 depois das autouse."""
    from app.api.deps import get_current_tenant_id
    from app.main import app
    app.dependency_overrides.pop(get_current_tenant_id, None)


# ── funções puras ─────────────────────────────────────────────────────────────

def test_formato_e_leitura():
    assert format_short_code(7) == "#0007" and format_short_code(12345) == "#12345" and format_short_code(None) is None
    assert qr_payload(123) == "PV#0123"
    for s in ("PV#0123", "pv#0123", "#0123", "0123", "123", " #123 "):
        assert parse_short_code(s) == 123, s
    for s in ("", None, "abc", "#", "0", "PV#", "12a", "7891234567890123"):
        assert parse_short_code(s) is None, s


# ── numeração ─────────────────────────────────────────────────────────────────

async def test_variacao_nova_ganha_numero_em_ordem_por_loja(async_session):
    db = async_session
    t1, c1 = await _loja(db)
    t2, c2 = await _loja(db)
    _, a = await _produto(db, t1, c1, grade=(("Preto", "P"), ("Preto", "M"), ("Preto", "G")))
    _, b = await _produto(db, t2, c2)
    _, c = await _produto(db, t1, c1)
    await db.commit()
    assert [v.short_code for v in a] == [1, 2, 3]  # grade em ordem: P, M, G
    assert [v.short_code for v in c] == [4]
    assert [v.short_code for v in b] == [1]       # outra loja começa do 1


async def test_catalogo_sem_sku_nao_ganha_numero(async_session):
    db = async_session
    t, c = await _loja(db)
    _, vs = await _produto(db, t, c, sku=False)
    await db.commit()
    assert vs[0].short_code is None
    _, ws = await _produto(db, t, c)
    await db.commit()
    assert ws[0].short_code == 1  # catálogo não gastou número


async def test_rollback_devolve_o_numero(async_session):
    db = async_session
    t, c = await _loja(db)
    _, a = await _produto(db, t, c)
    await db.commit()
    assert a[0].short_code == 1
    await _produto(db, t, c)  # gravou no flush, mas a operação falha
    await db.rollback()
    _, b = await _produto(db, t, c)
    await db.commit()
    assert b[0].short_code == 2  # sem buraco
    counter = (await db.execute(select(CatalogCounter).where(CatalogCounter.tenant_id == t))).scalar_one()
    assert counter.next_short_code == 3


async def test_variacao_sem_tenant_pega_a_loja_do_produto(async_session):
    db = async_session
    t, c = await _loja(db)
    p = Product(name="Top", category_id=c, tenant_id=t, base_price=D("50"))
    db.add(p)
    await db.flush()
    v = ProductVariant(product_id=p.id, sku=f"SEMTENANT-{t}", color="Azul", size="P", price=D("50"))
    db.add(v)
    await db.commit()
    assert (v.tenant_id, v.short_code) == (t, 1)


async def test_script_numera_as_antigas_em_ordem_de_criacao(async_session, test_engine, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.orm import sessionmaker
    import scripts.short_codes_backfill as script

    db = async_session
    t, c = await _loja(db)
    p1, vs = await _produto(db, t, c, grade=(("Preto", "P"), ("Preto", "M")))
    p2, ws = await _produto(db, t, c)
    await db.commit()
    ids = [v.id for v in vs + ws]
    for v in vs + ws:  # simula variações de antes do código existir
        v.short_code = None
        v.product_code = None
        v.variant_number = None
    await db.execute(Product.__table__.update().where(Product.id.in_([p1.id, p2.id])).values(code_number=None))
    await db.execute(CatalogCounter.__table__.delete().where(CatalogCounter.tenant_id == t))
    await db.commit()

    maker = sessionmaker(test_engine, class_=AsyncSession, expire_on_commit=False)
    monkeypatch.setattr(script, "async_session_maker", maker)
    await script.main(apply=False, only_store=t)
    db.expire_all()
    rows = (await db.execute(select(ProductVariant.short_code).where(ProductVariant.id.in_(ids)))).scalars().all()
    assert rows == [None, None, None]  # simulação não grava
    await script.main(apply=True, only_store=t)
    db.expire_all()
    rows = (await db.execute(select(ProductVariant.id, ProductVariant.short_code).where(ProductVariant.id.in_(ids)).order_by(ProductVariant.id))).all()
    assert [r.short_code for r in rows] == [1, 2, 3]
    codes = (await db.execute(select(ProductVariant.id, ProductVariant.product_code, ProductVariant.variant_number)
                              .where(ProductVariant.id.in_(ids)).order_by(ProductVariant.id))).all()
    assert [(r.product_code, r.variant_number) for r in codes] == [(1, 1), (1, 2), (2, 1)]   # produto 1: P=1, M=2; produto 2: 1
    await script.main(apply=True, only_store=t)  # idempotente
    db.expire_all()
    again = (await db.execute(select(ProductVariant.short_code).where(ProductVariant.id.in_(ids)).order_by(ProductVariant.id))).scalars().all()
    assert again == [1, 2, 3]
    _, novo = await _produto(db, t, c)
    await db.commit()
    assert novo[0].short_code == 4  # contador continua de onde o script parou


# ── busca pelo código ─────────────────────────────────────────────────────────

async def test_busca_por_sku_e_por_id_respondem(test_client, async_session):
    """Antes as duas davam 500 (categoria carregada fora do contexto assíncrono)."""
    _sem_override()
    t, c = await _loja(async_session)
    _, vs = await _produto(async_session, t, c)
    await async_session.commit()
    sku, vid = vs[0].sku, vs[0].id
    h = await _user(async_session, t, UserRole.CASHIER)
    for url in (f"/api/v1/product-variants/sku/{sku}", f"/api/v1/product-variants/{vid}"):
        r = await test_client.get(url, headers=h)
        assert r.status_code == 200, (url, r.text)
        assert r.json()["category_name"] and r.json()["short_code"] == 1


async def test_busca_pelo_codigo_so_na_propria_loja(test_client, async_session):
    _sem_override()
    db = async_session
    t1, c1 = await _loja(db)
    t2, c2 = await _loja(db)
    p, vs = await _produto(db, t1, c1, nome="Legging Busca", grade=(("Verde", "M"),))
    await db.commit()
    h1 = await _user(db, t1, UserRole.CASHIER)
    h2 = await _user(db, t2, UserRole.CASHIER)
    if True:
        for code in ("PV%230001", "%230001", "0001", "1"):  # o app manda o # codificado (encodeURIComponent)
            r = await test_client.get(f"/api/v1/product-variants/short-code/{code}", headers=h1)
            assert r.status_code == 200, (code, r.text)
            assert r.json()["id"] == vs[0].id and r.json()["short_code"] == 1 and r.json()["product_name"] == p.name
        r = await test_client.get("/api/v1/product-variants/short-code/PV%230001", headers=h2)
        assert r.status_code == 404  # o #0001 da loja 2 não existe
        r = await test_client.get("/api/v1/product-variants/short-code/abc", headers=h1)
        assert r.status_code == 404


# ── PDF ───────────────────────────────────────────────────────────────────────

def _run_pdf_tool(cmd: list, content: bytes, tail: tuple = ()) -> str:
    """Grava o PDF e chama a ferramenta (poppler). Fecha o arquivo antes: no Windows ele não abre duas vezes."""
    import os
    fd, path = tempfile.mkstemp(suffix=".pdf")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(content)
        return subprocess.run([*cmd, path, *tail], capture_output=True, text=True, check=True).stdout
    finally:
        os.remove(path)


def _pdf_text(content: bytes) -> str:
    # -enc UTF-8: o pdftotext do Windows (xpdf) sai em Latin-1 e derrubava a leitura do Python (texto vinha None); o do poppler já é UTF-8
    return _run_pdf_tool(["pdftotext", "-enc", "UTF-8", "-layout"], content, ("-",))


def _pages(content: bytes) -> int:
    try:
        info = _run_pdf_tool(["pdfinfo"], content)
        return int(next(line.split()[-1] for line in info.splitlines() if line.startswith("Pages:")))
    except FileNotFoundError:  # sem pdfinfo (Windows): uma quebra de página (FF) por página, via pdftotext
        return _run_pdf_tool(["pdftotext", "-enc", "UTF-8"], content, ("-",)).count(chr(12))


async def test_pdf_das_pecas(test_client, async_session):
    _sem_override()
    db = async_session
    t, c = await _loja(db)
    p, vs = await _produto(db, t, c, nome="Legging Cirrê", grade=(("Verde Militar", "M"), ("Preto", "GG")), preco="89.90")
    await db.commit()
    h = await _user(db, t, UserRole.SELLER)
    if True:
        body = {"items": [{"variant_id": vs[0].id, "quantity": 3}, {"variant_id": vs[1].id, "quantity": 14}], "layout": "a4", "width_mm": 50, "height_mm": 60}
        r = await test_client.post("/api/v1/labels/pdf", json=body, headers=h)
        assert r.status_code == 200, r.text
        assert r.headers["content-type"] == "application/pdf" and r.content.startswith(b"%PDF")
        assert _pages(r.content) == 2  # 17 etiquetas, 12 por folha (50x60 com o espaço mínimo de corte)
        text = _pdf_text(r.content)
        m, gg = vs[0].display_code, vs[1].display_code
        assert {m, gg} == {"#001-1", "#001-2"}      # produto 1 da loja; variações 1 e 2 (Preto antes de Verde na grade)
        assert text.count(m) == 3 and text.count(gg) == 14
        assert "R$ 89,90" in text and "Verde Militar" in text and "Legging Cirrê" in text
        for proibido in ("SKU-", "Entrada", "custo", "Custo"):
            assert proibido not in text  # nada interno na etiqueta da cliente

        body = {"items": [{"variant_id": vs[0].id, "quantity": 3}, {"variant_id": vs[1].id, "quantity": 15}],
                "layout": "a4", "start_position": 12, "width_mm": 50, "height_mm": 60}  # folha já usada: começa na última posição
        r = await test_client.post("/api/v1/labels/pdf", json=body, headers=h)
        assert _pages(r.content) == 3  # 18 etiquetas: 1 na primeira folha, 12 na segunda, 5 na terceira

        body = {"items": [{"variant_id": vs[0].id, "quantity": 4}], "layout": "roll"}
        r = await test_client.post("/api/v1/labels/pdf", json=body, headers=h)
        assert _pages(r.content) == 4  # rolo: uma por página


def _mediabox_mm(content: bytes) -> list[tuple[float, float]]:
    """Tamanho de cada página em mm, lido do próprio PDF."""
    import re
    out = []
    for m in re.finditer(rb"/MediaBox\s*\[\s*([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s+([\d.\-]+)\s*\]", content):
        x0, y0, x1, y1 = (float(g) for g in m.groups())
        out.append((round((x1 - x0) / 72 * 25.4, 1), round((y1 - y0) / 72 * 25.4, 1)))
    return out


async def test_pdf_tamanhos_6x5_5x6_e_grade_da_folha(test_client, async_session):
    _sem_override()
    db = async_session
    t, c = await _loja(db)
    _, vs = await _produto(db, t, c, nome="Bermuda", grade=(("Bege", "G"),), preco="89.90")
    await db.commit()
    h = await _user(db, t, UserRole.SELLER)
    vid = vs[0].id
    r = await test_client.get("/api/v1/labels/sizes", headers=h)
    assert r.status_code == 200
    tam = {x["id"]: x for x in r.json()}
    assert (tam["50x40"]["width_mm"], tam["50x40"]["height_mm"], tam["50x40"]["per_sheet"]) == (50, 40, 18)
    assert (tam["47x42"]["width_mm"], tam["47x42"]["height_mm"], tam["47x42"]["per_sheet"]) == (47, 42, 24)
    assert (tam["50x45"]["width_mm"], tam["50x45"]["height_mm"], tam["50x45"]["per_sheet"]) == (50, 45, 18)
    assert (tam["60x50"]["width_mm"], tam["60x50"]["height_mm"], tam["60x50"]["per_sheet"]) == (60, 50, 15)
    assert (tam["50x60"]["width_mm"], tam["50x60"]["height_mm"], tam["50x60"]["per_sheet"]) == (50, 60, 12)
    assert (tam["65x55"]["width_mm"], tam["65x55"]["height_mm"], tam["65x55"]["per_sheet"]) == (65, 55, 15)
    assert (tam["55x65"]["width_mm"], tam["55x65"]["height_mm"], tam["55x65"]["per_sheet"]) == (55, 65, 12)
    url = "/api/v1/labels/pdf"
    # padrão = 5 x 4 cm (5 de largura, 4 de altura): uma por página com o tamanho exato (arquivo para a gráfica)
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 3}], "layout": "roll"}, headers=h)
    assert r.status_code == 200 and _mediabox_mm(r.content) == [(50.0, 40.0)] * 3
    for w, hh in ((47, 42), (50, 45), (60, 50), (50, 60), (65, 55), (55, 65), (45, 35)):   # em pé, as antigas e uma medida livre
        r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 2}], "layout": "roll", "width_mm": w, "height_mm": hh}, headers=h)
        assert r.status_code == 200 and _mediabox_mm(r.content) == [(float(w), float(hh))] * 2, (w, hh)
    # folha A4: 50x40 cabem 18; 19 etiquetas = 2 folhas; começando na posição 18, 2 etiquetas = 2 folhas
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 19}], "layout": "a4"}, headers=h)
    assert _pages(r.content) == 2 and set(_mediabox_mm(r.content)) == {(210.0, 297.0)}
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 18}], "layout": "a4"}, headers=h)
    assert _pages(r.content) == 1
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 2}], "layout": "a4", "start_position": 18}, headers=h)
    assert r.status_code == 200 and _pages(r.content) == 2
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 1}], "layout": "a4", "start_position": 19}, headers=h)
    assert r.status_code == 400 and "1 a 18" in r.json()["detail"]
    r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 16}], "layout": "a4", "width_mm": 65, "height_mm": 55}, headers=h)
    assert _pages(r.content) == 2   # 65x55: 15 por folha
    # medidas pequenas e grandes no limite: o desenho cabe e o texto sai inteiro
    for w, hh in ((30, 30), (100, 100), (50, 40), (47, 42), (50, 45), (60, 50), (50, 60)):
        r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 1}], "layout": "roll", "width_mm": w, "height_mm": hh}, headers=h)
        txt = _pdf_text(r.content)
        assert r.status_code == 200 and "R$ 89,90" in txt and "Bege" in txt, (w, hh)
    # medida absurda é recusada com mensagem, sem 500
    for w, hh in ((10, 50), (60, 500)):
        r = await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 1}], "width_mm": w, "height_mm": hh}, headers=h)
        assert r.status_code in (400, 422), r.text
    text = _pdf_text((await test_client.post(url, json={"items": [{"variant_id": vid, "quantity": 1}], "layout": "roll"}, headers=h)).content)
    assert "R$ 89,90" in text and "Bege" in text


async def test_pdf_recusas_e_permissao(test_client, async_session):
    _sem_override()
    db = async_session
    t, c = await _loja(db)
    t2, c2 = await _loja(db)
    _, vs = await _produto(db, t, c)
    _, outra = await _produto(db, t2, c2)
    _, cat = await _produto(db, t, c, sku=False)
    await db.commit()
    seller = await _user(db, t, UserRole.SELLER)
    cashier = await _user(db, t, UserRole.CASHIER)
    vid, outra_id, cat_id = vs[0].id, outra[0].id, cat[0].id
    if True:
        url = "/api/v1/labels/pdf"
        one = {"items": [{"variant_id": vid, "quantity": 1}]}
        assert (await test_client.post(url, json=one, headers=cashier)).status_code == 403
        assert (await test_client.post(url, json={"items": [{"variant_id": outra_id, "quantity": 1}]}, headers=seller)).status_code == 400
        assert (await test_client.post(url, json={"items": [{"variant_id": cat_id, "quantity": 1}]}, headers=seller)).status_code == 400
        many = {"items": [{"variant_id": vid, "quantity": 200}] * 4}
        assert (await test_client.post(url, json=many, headers=seller)).status_code == 400  # 800 > 600
        assert (await test_client.post(url, json={**one, "start_position": 19}, headers=seller)).status_code == 400  # 50x40: 18 por folha
        assert (await test_client.post(url, json={**one, "layout": "zpl"}, headers=seller)).status_code == 422


async def test_pdf_da_entrada_uma_por_peca_e_numera_antigas(test_client, async_session):
    _sem_override()
    from datetime import date
    from app.models.entry_item import EntryItem
    from app.models.stock_entry import StockEntry

    db = async_session
    t, c = await _loja(db)
    p, vs = await _produto(db, t, c, nome="Short Saia", grade=(("Preto", "P"), ("Preto", "M")))
    await db.commit()
    vs[1].short_code = None  # variação antiga, ainda sem número
    entry = StockEntry(entry_code=f"ENT-{t}", entry_date=date.today(), entry_type="local", supplier_name="Fornecedor Teste", tenant_id=t, total_cost=D("0"))
    db.add(entry)
    await db.flush()
    for v, q in ((vs[0], 2), (vs[1], 3)):
        db.add(EntryItem(entry_id=entry.id, product_id=p.id, variant_id=v.id, quantity_received=q, quantity_remaining=q,
                         unit_cost=D("30"), tenant_id=t))
    await db.commit()
    h = await _user(db, t, UserRole.MANAGER)
    v1_id, entry_id = vs[1].id, entry.id
    if True:
        r = await test_client.post(f"/api/v1/labels/pdf/entry/{entry_id}", json={"layout": "roll"}, headers=h)
        assert r.status_code == 200, r.text
        assert _pages(r.content) == 5
        assert f'etiquetas-ENT-{t}.pdf' in r.headers["content-disposition"]
        db.expire_all()
        num = (await db.execute(select(ProductVariant.short_code).where(ProductVariant.id == v1_id))).scalar_one()
        assert num == 3  # numerada agora e gravada (1 e 2 já eram da grade)
        text = _pdf_text(r.content)
        assert text.count("#001-1") == 2 and text.count("#001-2") == 3
        r = await test_client.post("/api/v1/labels/pdf/entry/999999", json={}, headers=h)
        assert r.status_code == 400


async def test_codigo_produto_variacao_numera_e_incrementa(async_session):
    """#101-1: produto numerado por loja, variações 1, 2, 3 dentro do produto; nova variação continua a contagem."""
    from app.services.short_code_service import format_variant_code, parse_variant_code, variant_qr_payload
    assert format_variant_code(101, 1) == "#101-1" and format_variant_code(7, 12) == "#007-12" and format_variant_code(None, 1) is None
    assert variant_qr_payload(101, 2) == "PV#101-2"
    for s in ("PV#101-1", "pv#101-1", "#101-1", "101-1", " # 101 - 1 ", "007-2"):
        assert parse_variant_code(s) in ((101, 1), (7, 2)), s
    for s in ("", None, "101", "#0123", "101-", "-1", "0-1", "101-0", "a-b"):
        assert parse_variant_code(s) is None, s

    db = async_session
    t, c = await _loja(db)
    p1, a = await _produto(db, t, c, nome="Top Um", grade=(("Preto", "M"), ("Preto", "P"), ("Rosa", "G")))
    p2, b = await _produto(db, t, c, nome="Top Dois", grade=(("Azul", "M"),))
    await db.commit()
    assert [v.display_code for v in sorted(a, key=lambda v: v.variant_number)] == ["#001-1", "#001-2", "#001-3"]
    assert [v.size for v in sorted(a, key=lambda v: v.variant_number)][:2] == ["P", "M"]   # grade: P antes de M
    assert b[0].display_code == "#002-1"
    await db.refresh(p1)
    await db.refresh(p2)
    assert p1.code_number == 1 and p2.code_number == 2

    novo = ProductVariant(product_id=p1.id, sku=f"NOVO-{t}", color="Verde", size="GG", price=D("50"), tenant_id=t)
    db.add(novo)
    await db.commit()
    assert novo.display_code == "#001-4"                       # continua a contagem do produto
    outro = ProductVariant(product_id=p2.id, sku=f"NOVO2-{t}", color="Verde", size="M", price=D("50"), tenant_id=t)
    db.add(outro)
    await db.commit()
    assert outro.display_code == "#002-2"                      # produto 2 tem a sua contagem

    novo.is_active = False
    await db.commit()
    again = ProductVariant(product_id=p1.id, sku=f"NOVO3-{t}", color="Verde", size="XG", price=D("50"), tenant_id=t)
    db.add(again)
    await db.commit()
    assert again.display_code == "#001-5"                      # variação desativada não devolve o número


async def test_busca_pelo_codigo_do_produto_e_variacao(test_client, async_session):
    _sem_override()
    db = async_session
    t, c = await _loja(db)
    p, vs = await _produto(db, t, c, nome="Busca Código", grade=(("Preto", "P"), ("Preto", "M")))
    await db.commit()
    h = await _user(db, t, UserRole.SELLER)
    alvo = next(v for v in vs if v.display_code == "#001-2")
    for code in ("PV%23001-2", "%23001-2", "001-2", "1-2"):
        r = await test_client.get(f"/api/v1/product-variants/short-code/{code}", headers=h)
        assert r.status_code == 200, (code, r.text)
        assert r.json()["id"] == alvo.id and r.json()["display_code"] == "#001-2"
    assert (await test_client.get("/api/v1/product-variants/short-code/001-9", headers=h)).status_code == 404


async def test_lista_agrupada_traz_o_codigo_da_etiqueta(test_client, async_session):
    """O PDV do notebook acha a peça lida pelo leitor (#001-2, PV#0123) na lista agrupada, sem ir ao servidor."""
    _sem_override()
    db = async_session
    t, c = await _loja(db)
    p, vs = await _produto(db, t, c, nome="Lista Agrupada", grade=(("Preto", "P"), ("Preto", "M")))
    await db.commit()
    h = await _user(db, t, UserRole.SELLER)
    r = await test_client.get("/api/v1/products/grouped", headers=h)
    assert r.status_code == 200, r.text
    grupo = next(g for g in r.json() if g["id"] == p.id)
    por_id = {v["id"]: v for v in grupo["variants"]}
    for v in vs:
        assert por_id[v.id]["display_code"] == v.display_code and por_id[v.id]["display_code"].startswith("#001-")
        assert por_id[v.id]["short_code"] == v.short_code


def test_folha_termica_10x15_traz_6_etiquetas_de_47x42_por_pagina():
    import re
    from decimal import Decimal
    from app.services.label_pdf_service import LabelData, build_pdf, sheet_grid
    assert sheet_grid(47, 42) == (2, 3)
    d = LabelData("Top", "Preto", "M", Decimal("89.9"), "#101-1", "PV#101-1")
    pdf = build_pdf([d] * 13, "sheet", 1, 47, 42)
    assert re.findall(rb"/MediaBox \[([^\]]*)\]", pdf)[0].split()[2:] == [b"283.4646", b"425.1969"]   # 100 x 150 mm
    assert len(re.findall(rb"/Type /Page\b(?!s)", pdf)) == 3                                          # 6 + 6 + 1
    import pytest
    with pytest.raises(ValueError):
        build_pdf([d], "sheet", 7, 47, 42)


def test_margem_da_etiqueta_nao_encosta_na_borda():
    """Foto da etiqueta impressa de 01/12/2026: com 3,6 mm o texto, o QR e os traços ficavam colados na borda (a impressora desloca
    ~1 mm e o corte arredondado come os cantos). Os traços entre as faixas começam e terminam na margem lateral."""
    import io
    import re
    from decimal import Decimal
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from app.services.label_pdf_service import LabelData, draw_label, label_padding_mm

    assert label_padding_mm(60, 50) == (5.6, 2.8)
    for w, h in ((60, 50), (50, 60), (65, 55), (50, 40)):
        pad, vpad = label_padding_mm(w, h)
        assert pad >= 4.4 and vpad >= 2.2, (w, h, pad, vpad)
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=(60 * mm, 50 * mm), pageCompression=0)
    draw_label(c, 0, 0, 60 * mm, 50 * mm, LabelData("Conjunto Ciclista Aberto", "Roxo", "G", Decimal("169.90"), "#028-3", "PV#028-3"))
    c.showPage()
    c.save()
    texto = buf.getvalue().decode("latin-1")
    linhas = re.findall(r"([\d.]+) (?P<y>[\d.]+) m\s+([\d.]+) (?P=y) l", texto)     # traço horizontal: "x1 y m x2 y l"
    linhas = [x for x in linhas if float(x[2]) - float(x[0]) > 100]     # só os traços largos (o quadrado do tamanho tem trechos curtos)
    assert len(linhas) == 3, linhas
    pt = 72 / 25.4
    for x1, _y, x2 in linhas:
        assert float(x1) >= 5.5 * pt - 0.5 and float(x2) <= (60 - 5.5) * pt + 0.5, (x1, x2)
