"""
Listas do mais novo para o mais antigo no Postgres de verdade (o SQL puro de /products/grouped usa SELECT DISTINCT com ORDER BY,
que o Postgres trata de forma mais rígida que o SQLite).

Rodar:
  TEST_PG_URL=postgresql+asyncpg://postgres@127.0.0.1:55432/postgres pytest tests/pg/test_listas_ordem_postgres.py -p no:cacheprovider --no-cov
Cria e apaga o banco `provador_ordem_test` (use SÓ um Postgres local descartável).
"""
import os
from datetime import datetime, timedelta
from urllib.parse import urlparse

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

PG_URL = os.getenv("TEST_PG_URL")
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not PG_URL, reason="defina TEST_PG_URL para testar no Postgres"),
]
DB = "provador_ordem_test"


def _url(db: str) -> str:
    u = urlparse(PG_URL.replace("+asyncpg", ""))
    assert u.hostname in ("localhost", "127.0.0.1"), "teste só roda em Postgres local"
    auth = f"{u.username}@" if u.username else ""
    return f"postgresql+asyncpg://{auth}{u.hostname}:{u.port or 5432}/{db}"


@pytest.fixture(scope="module")
async def maker():
    from app.models.base import BaseModel
    import app.models  # noqa: F401
    import app.services.short_code_service  # noqa: F401  (registra o evento)

    root = create_async_engine(_url("postgres"), isolation_level="AUTOCOMMIT")
    async with root.connect() as c:
        await c.execute(text(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)"))
        await c.execute(text(f"CREATE DATABASE {DB}"))
    engine = create_async_engine(_url(DB), poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.run_sync(BaseModel.metadata.create_all)
    yield sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    await engine.dispose()
    async with root.connect() as c:
        await c.execute(text(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)"))
    await root.dispose()


def _dias(n):
    return datetime.utcnow() - timedelta(days=n)


async def test_listas_no_postgres_do_mais_novo_para_o_mais_antigo(maker):
    from app.api.v1.endpoints.products_grouped import list_grouped_products
    from app.models.category import Category
    from app.models.customer import Customer
    from app.models.product import Product
    from app.models.product_variant import ProductVariant
    from app.models.store import Store
    from app.models.supplier import Supplier
    from app.models.user import User, UserRole
    from app.repositories.customer_repository import CustomerRepository
    from app.repositories.product_repository import ProductRepository
    from app.repositories.supplier_repository import SupplierRepository
    from app.repositories.user_repository import UserRepository
    from app.services.supplier_service import SupplierService

    antigo, meio, novo = "Aaa", "Mmm", "Zzz"   # A a Z e mais novo primeiro são ordens opostas
    async with maker() as db:
        loja = Store(name="Loja Ordem", slug="loja-ordem", subdomain="loja-ordem", is_default=True, is_active=True)
        db.add(loja)
        await db.flush()
        t = loja.id
        cat = Category(name="Cat", slug="cat-ordem", tenant_id=t)
        db.add(cat)
        await db.flush()
        for nome, dias in ((antigo, 30), (meio, 20), (novo, 10)):
            p = Product(name=f"Peca {nome}", category_id=cat.id, tenant_id=t, base_price=50, created_at=_dias(dias))
            db.add(p)
            await db.flush()
            db.add(ProductVariant(product_id=p.id, sku=f"O-{nome}", price=50, tenant_id=t))
            db.add(Customer(full_name=f"Cli {nome}", phone="11999990000", tenant_id=t, created_at=_dias(dias)))
            db.add(Supplier(name=f"Forn {nome}", tenant_id=t, created_at=_dias(dias)))
            db.add(User(email=f"{nome.lower()}@ordem.test", full_name=f"Pessoa {nome}", hashed_password="x", role=UserRole.SELLER,
                        is_active=True, tenant_id=t, created_at=_dias(dias)))
        await db.commit()

    esperado = [novo, meio, antigo]
    async with maker() as db:
        # a rota SQL pura da tela Produtos, nos 3 modos
        for modo, ordem in (("recent", esperado), ("stock", esperado), ("name", [antigo, meio, novo])):
            r = await list_grouped_products(skip=0, limit=50, category_id=None, search="Peca", has_stock=False, sort=modo,
                                            tenant_id=t, db=db, current_user=None)
            assert [x["name"].split()[-1] for x in r] == ordem, modo
        # página 2 não repete nem troca a ordem
        p1 = await list_grouped_products(skip=0, limit=2, category_id=None, search="Peca", has_stock=False, sort="stock", tenant_id=t, db=db, current_user=None)
        p2 = await list_grouped_products(skip=2, limit=2, category_id=None, search="Peca", has_stock=False, sort="stock", tenant_id=t, db=db, current_user=None)
        assert [x["name"].split()[-1] for x in p1 + p2] == esperado

        # repositórios (SELECT DISTINCT do search, listas por categoria e padrão do BaseRepository)
        repo = ProductRepository(db)
        assert [p.name.split()[-1] for p in await repo.search("Peca", tenant_id=t)] == esperado
        assert [p.name.split()[-1] for p in await repo.get_by_category(cat.id, tenant_id=t)] == esperado
        assert [p.name.split()[-1] for p in await repo.get_multi(db, tenant_id=t)] == esperado
        assert [c.full_name.split()[-1] for c in await CustomerRepository(db).get_multi(db, tenant_id=t)] == esperado
        assert [c.full_name.split()[-1] for c in await CustomerRepository(db).search(db, "Cli", tenant_id=t)] == esperado
        assert [s.name.split()[-1] for s in await SupplierService(db).list_suppliers(tenant_id=t)] == esperado
        assert [u.full_name.split()[-1] for u in await UserRepository(db).get_by_tenant(t)] == esperado
