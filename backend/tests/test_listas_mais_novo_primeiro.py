"""Regra do Victor (21/12/2026): toda lista do app vem do mais novo para o mais antigo.

Cada teste cria 3 registros em que o MAIS ANTIGO vem primeiro em ordem alfabética ("Aaa" antigo, "Zzz" novo), então a ordem
de A a Z e a ordem do mais novo para o mais antigo são opostas e o teste só passa se a lista seguir a data.
"""
import itertools
from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.security import create_access_token, get_password_hash

pytestmark = pytest.mark.asyncio
_seq = itertools.count(1)
D = Decimal


@pytest.fixture(autouse=True)
async def _limpa_loja_1(async_session):
    """Apaga o que cada teste criou na loja 1 (o banco de teste é compartilhado)."""
    from sqlalchemy import delete, func, or_
    from app.models.base import BaseModel

    tabelas = [t for t in reversed(BaseModel.metadata.sorted_tables) if "id" in t.c and "tenant_id" in t.c]
    antes = {}
    for t in tabelas:
        antes[t.name] = (await async_session.execute(select(func.coalesce(func.max(t.c.id), 0)))).scalar()
    yield
    await async_session.rollback()
    soltas = {"stock_entries", "entry_items", "inventory", "products", "product_variants"}
    for t in tabelas:
        dono = or_(t.c.tenant_id == 1, t.c.tenant_id.is_(None)) if t.name in soltas else (t.c.tenant_id == 1)
        await async_session.execute(delete(t).where(dono, t.c.id > antes[t.name]))
    await async_session.commit()


def _h(user):
    return {"Authorization": f"Bearer {create_access_token(data={'sub': str(user.id)})}"}


def _dias(n):
    return datetime.utcnow() - timedelta(days=n)


def _tag():
    return f"zz{next(_seq)}t"


# antigo "Aaa", meio "Mmm", novo "Zzz": A a Z e mais novo primeiro são ordens opostas
def _nomes(tag):
    return [f"{tag} Aaa", f"{tag} Mmm", f"{tag} Zzz"], [f"{tag} Zzz", f"{tag} Mmm", f"{tag} Aaa"]


async def test_produtos_do_mais_novo_para_o_mais_antigo(test_client, async_session, test_user):
    from app.models.category import Category
    from app.models.product import Product
    from app.models.product_variant import ProductVariant

    tag = _tag()
    cat = Category(name=f"Cat {tag}", slug=f"cat-{tag}", tenant_id=test_user.tenant_id)
    async_session.add(cat)
    await async_session.flush()
    for nome, dias in zip(_nomes(tag)[0], (30, 20, 10)):
        p = Product(name=nome, category_id=cat.id, tenant_id=test_user.tenant_id, base_price=D("50"), created_at=_dias(dias))
        async_session.add(p)
        await async_session.flush()
        async_session.add(ProductVariant(product_id=p.id, sku=f"S-{next(_seq)}-{tag}", price=D("50"), tenant_id=test_user.tenant_id))
    await async_session.commit()
    esperado = _nomes(tag)[1]
    h = _h(test_user)
    for url in (f"/api/v1/products/?search={tag}", f"/api/v1/products/?category_id={cat.id}"):
        r = await test_client.get(url, headers=h)
        assert r.status_code == 200, r.text
        assert [x["name"] for x in r.json() if x["name"].startswith(tag)] == esperado, url


async def test_produtos_agrupados_da_tela_de_produtos_do_mais_novo_para_o_mais_antigo(test_client, async_session, test_user):
    """A tela Produtos usa /products/grouped (sort=stock): o grupo de estoque continua, mas dentro dele vem o mais novo primeiro."""
    from app.models.category import Category
    from app.models.product import Product
    from app.models.product_variant import ProductVariant

    tag = _tag()
    cat = Category(name=f"Cat {tag}", slug=f"cat-{tag}", tenant_id=test_user.tenant_id)
    async_session.add(cat)
    await async_session.flush()
    for nome, dias in zip(_nomes(tag)[0], (30, 20, 10)):
        p = Product(name=nome, category_id=cat.id, tenant_id=test_user.tenant_id, base_price=D("50"), created_at=_dias(dias))
        async_session.add(p)
        await async_session.flush()
        async_session.add(ProductVariant(product_id=p.id, sku=f"G-{next(_seq)}-{tag}", price=D("50"), tenant_id=test_user.tenant_id))
    await async_session.commit()
    h = _h(test_user)
    nomes = lambda r: [x["name"] for x in r.json() if x["name"].startswith(tag)]
    padrao = await test_client.get(f"/api/v1/products/grouped?search={tag}", headers=h)
    estoque = await test_client.get(f"/api/v1/products/grouped?search={tag}&sort=stock", headers=h)
    az = await test_client.get(f"/api/v1/products/grouped?search={tag}&sort=name", headers=h)
    assert padrao.status_code == estoque.status_code == az.status_code == 200, (padrao.text, estoque.text, az.text)
    assert nomes(padrao) == _nomes(tag)[1]       # padrão: do mais novo para o mais antigo
    assert nomes(estoque) == _nomes(tag)[1]      # tela Produtos: mesmo grupo, mais novo primeiro
    assert nomes(az) == _nomes(tag)[0]           # A a Z só quando pedido de propósito


async def test_clientes_do_mais_novo_para_o_mais_antigo(test_client, async_session, test_user):
    from app.models.customer import Customer

    tag = _tag()
    for nome, dias in zip(_nomes(tag)[0], (30, 20, 10)):
        async_session.add(Customer(full_name=nome, phone="11999990000", tenant_id=test_user.tenant_id, created_at=_dias(dias)))
    await async_session.commit()
    h = _h(test_user)
    for url in ("/api/v1/customers/?limit=100", f"/api/v1/customers/?search={tag}"):
        r = await test_client.get(url, headers=h)
        assert r.status_code == 200, r.text
        assert [x["full_name"] for x in r.json() if x["full_name"].startswith(tag)] == _nomes(tag)[1], url


async def test_fornecedores_do_mais_novo_para_o_mais_antigo(test_client, async_session, test_user):
    from app.models.supplier import Supplier

    tag = _tag()
    for nome, dias in zip(_nomes(tag)[0], (30, 20, 10)):
        async_session.add(Supplier(name=nome, tenant_id=test_user.tenant_id, created_at=_dias(dias)))
    await async_session.commit()
    r = await test_client.get("/api/v1/suppliers", headers=_h(test_user))
    assert r.status_code == 200, r.text
    assert [x["name"] for x in r.json() if x["name"].startswith(tag)] == _nomes(tag)[1]


async def test_equipe_do_mais_novo_para_o_mais_antigo(test_client, async_session, test_user):
    from app.models.user import User, UserRole

    tag = _tag()
    for i, (nome, dias) in enumerate(zip(_nomes(tag)[0], (30, 20, 10))):
        async_session.add(User(email=f"{tag}{i}@example.com", full_name=nome, hashed_password=get_password_hash("Senha1234"),
                               role=UserRole.SELLER, is_active=True, tenant_id=test_user.tenant_id, created_at=_dias(dias)))
    await async_session.commit()
    r = await test_client.get("/api/v1/team?limit=100", headers=_h(test_user))
    assert r.status_code == 200, r.text
    assert [x["full_name"] for x in r.json()["items"] if x["full_name"].startswith(tag)] == _nomes(tag)[1]


async def test_notificacoes_do_mais_novo_para_o_mais_antigo_mesmo_as_ja_lidas(test_client, async_session, test_user):
    """Antes os não lidos vinham na frente: um aviso lido de hoje ficava abaixo de um não lido de semanas atrás."""
    from app.models.notification import AppNotification

    tag = _tag()
    # (título, dias atrás, lida): o mais antigo é o único não lido
    for titulo, dias, lida in ((f"{tag} antiga", 20, False), (f"{tag} meio", 10, True), (f"{tag} nova", 1, True)):
        async_session.add(AppNotification(tenant_id=test_user.tenant_id, kind="test_ordem", dedupe_key=f"{tag}:{titulo}",
                                          title=titulo, body="x", is_read=lida, created_at=_dias(dias)))
    await async_session.commit()
    r = await test_client.get("/api/v1/notifications/inbox", headers=_h(test_user))
    assert r.status_code == 200, r.text
    assert [x["title"] for x in r.json() if x["title"].startswith(tag)] == [f"{tag} nova", f"{tag} meio", f"{tag} antiga"]
