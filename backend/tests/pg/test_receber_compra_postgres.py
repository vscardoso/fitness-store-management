"""
Receber compra paga da gaveta, com pedidos simultâneos, no Postgres de verdade: a gaveta (R$ 100) nunca paga mais compras do que tem.
Cinco compras de R$ 60 ao mesmo tempo: só UMA passa, as outras são recusadas e nada fica gravado pela metade.

Rodar:
  TEST_PG_URL=postgresql+asyncpg://postgres@127.0.0.1:55432/postgres pytest tests/pg/test_receber_compra_postgres.py -p no:cacheprovider --no-cov
Cria e apaga o banco `provador_receber_compra_test` (use SÓ um Postgres local descartável).
"""
import asyncio
import os
import uuid
from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import urlparse

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

PG_URL = os.getenv("TEST_PG_URL")
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not PG_URL, reason="defina TEST_PG_URL para testar no Postgres"),
]
DB = "provador_receber_compra_test"
MES_PASSADO = (date.today().replace(day=1) - timedelta(days=1)).replace(day=1)


def _url(db: str) -> str:
    u = urlparse(PG_URL.replace("+asyncpg", ""))
    assert u.hostname in ("localhost", "127.0.0.1"), "teste só roda em Postgres local"
    auth = f"{u.username}@" if u.username else ""
    return f"postgresql+asyncpg://{auth}{u.hostname}:{u.port or 5432}/{db}"


@pytest.fixture(scope="module")
async def maker():
    from app.models.base import BaseModel
    from app.models.category import Category
    from app.models.store import Store
    from app.models.user import User, UserRole
    import app.models  # noqa: F401

    root = create_async_engine(_url("postgres"), isolation_level="AUTOCOMMIT")
    async with root.connect() as c:
        await c.execute(text(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)"))
        await c.execute(text(f"CREATE DATABASE {DB}"))
    engine = create_async_engine(_url(DB), poolclass=NullPool)
    async with engine.begin() as conn:
        await conn.run_sync(BaseModel.metadata.create_all)
    mk = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    async with mk() as s:
        s.add(Store(id=1, name="Loja 1", slug="loja-1", subdomain="loja-1", is_default=True, is_active=True))
        await s.flush()
        s.add(User(id=1, email="u1@example.com", full_name="Usuaria", hashed_password="x", role=UserRole.ADMIN,
                   is_active=True, tenant_id=1))
        s.add(Category(id=1, name="Blusas", slug="blusas", tenant_id=1, is_active=True))
        await s.commit()
    async with mk() as s:
        from app.services.finance_service import FinanceService
        user = await s.get(User, 1)
        await FinanceService(s).setup(1, user, {"start_date": MES_PASSADO.isoformat(), "cash_balance": "100",
                                                "banks": [{"name": "Banco", "balance": "1000"}]})
    yield mk
    await engine.dispose()
    async with root.connect() as c:
        await c.execute(text(f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)"))
    await root.dispose()


def _compra(conta, nome):
    return {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedor X"},
            "paid_account_id": conta,
            "items": [{"new_product": {"name": nome, "category_id": 1, "base_price": "50"}, "unit_cost": "20",
                       "lines": [{"color": "Preto", "size": "M", "quantity": 3}]}]}      # 3 x 20 = R$ 60


async def test_cinco_compras_ao_mesmo_tempo_nao_gastam_mais_que_a_gaveta(maker):
    from app.models.entry_item import EntryItem
    from app.models.stock_entry import StockEntry
    from app.models.user import User
    from app.services.finance_service import FinanceService
    from app.services.purchase_receive_service import PurchaseReceiveService

    async with maker() as s:
        gaveta = next(a for a in (await FinanceService(s).balances(1))["accounts"] if a["kind"] == "cash")["id"]

    async def uma(i):
        async with maker() as s:
            user = await s.get(User, 1)
            return await PurchaseReceiveService(s).receive(_compra(gaveta, f"Blusa Corrida {i}"), user, tenant_id=1)

    rs = await asyncio.gather(*(uma(i) for i in range(5)), return_exceptions=True)
    ok = [r for r in rs if isinstance(r, dict)]
    recusadas = [r for r in rs if isinstance(r, ValueError)]
    erros = [r for r in rs if not isinstance(r, (dict, ValueError))]
    assert not erros, erros
    assert len(ok) == 1 and len(recusadas) == 4, (len(ok), [str(r)[:80] for r in recusadas])
    assert all("A gaveta tem" in str(r) for r in recusadas), [str(r) for r in recusadas]

    async with maker() as s:
        saldo = next(a for a in (await FinanceService(s).balances(1))["accounts"] if a["id"] == gaveta)["balance"]
        assert Decimal(str(saldo)) == Decimal("40.00")                         # 100 - 60, nunca negativa
        entradas = (await s.execute(select(func.count()).select_from(StockEntry).where(StockEntry.tenant_id == 1))).scalar()
        itens = (await s.execute(select(func.count()).select_from(EntryItem).where(EntryItem.tenant_id == 1))).scalar()
        assert entradas == 1 and itens == 1                                    # as recusadas não deixaram nada gravado


async def test_compra_e_transferencia_ao_mesmo_tempo_nao_deixam_a_gaveta_negativa(maker, monkeypatch):
    """A gaveta tem R$ 100 (ou o que sobrou). Compra de R$ 60 e transferência de R$ 60 para o banco juntas: só uma pode passar.
    Sem a trava da loja na compra, as duas liam R$ 100 e a gaveta terminava em -R$ 20."""
    from app.models.stock_entry import StockEntry
    from app.models.user import User
    from app.services.finance_service import FinanceService
    from app.services import label_queue_service
    from app.services.purchase_receive_service import PurchaseReceiveService

    # janela da corrida, sem depender de sorte: a compra para no último passo (etiquetas), DEPOIS de conferir o saldo e
    # ANTES de gravar; a transferência só começa quando a compra chega ali
    original = label_queue_service.add_items
    no_ultimo_passo = asyncio.Event()

    async def lenta(*a, **kw):
        no_ultimo_passo.set()
        await asyncio.sleep(1.0)
        return await original(*a, **kw)
    monkeypatch.setattr(label_queue_service, "add_items", lenta)

    async with maker() as s:
        contas = (await FinanceService(s).balances(1))["accounts"]
        gaveta = next(a for a in contas if a["kind"] == "cash")
        banco = next(a for a in contas if a["kind"] == "bank")
        # deixa a gaveta com exatamente R$ 100 para esta rodada (o teste anterior gastou 60)
        falta = Decimal("100") - Decimal(str(gaveta["balance"]))
        if falta > 0:
            await FinanceService(s).transfer(1, await s.get(User, 1), {"from_account_id": banco["id"], "to_account_id": gaveta["id"], "amount": str(falta)})
    for rodada in range(3):
        no_ultimo_passo.clear()
        async with maker() as s:
            g = next(a for a in (await FinanceService(s).balances(1))["accounts"] if a["id"] == gaveta["id"])
            if Decimal(str(g["balance"])) < 100:
                await FinanceService(s).transfer(1, await s.get(User, 1), {"from_account_id": banco["id"], "to_account_id": gaveta["id"],
                                                                         "amount": str(Decimal("100") - Decimal(str(g["balance"])))})

        async def compra():
            async with maker() as s:
                return await PurchaseReceiveService(s).receive(_compra(gaveta["id"], f"Blusa Duo {rodada}-{uuid.uuid4().hex[:4]}"), await s.get(User, 1), tenant_id=1)

        async def transfere():
            await asyncio.wait_for(no_ultimo_passo.wait(), 20)    # começa quando a compra já conferiu o saldo
            async with maker() as s:
                return await FinanceService(s).transfer(1, await s.get(User, 1), {"from_account_id": gaveta["id"], "to_account_id": banco["id"], "amount": "60"})

        rs = await asyncio.gather(compra(), transfere(), return_exceptions=True)
        erros = [r for r in rs if isinstance(r, Exception) and not isinstance(r, ValueError)]
        assert not erros, f"rodada {rodada}: {erros}"
        async with maker() as s:
            g = next(a for a in (await FinanceService(s).balances(1))["accounts"] if a["id"] == gaveta["id"])
            assert Decimal(str(g["balance"])) >= 0, f"rodada {rodada}: gaveta ficou em {g['balance']} ({[str(r)[:60] for r in rs]})"
            assert sum(isinstance(r, dict) for r in rs) == 1, f"rodada {rodada}: as duas passaram ou nenhuma: {[str(r)[:60] for r in rs]}"
        # volta ao padrão para a próxima rodada: devolve o que a transferência levou, se levou


async def test_quatro_vendedoras_cadastrando_ao_mesmo_tempo_nao_se_atrapalham(maker):
    """Quatro pessoas lançam compras ao mesmo tempo, com o MESMO fornecedor novo, o mesmo dia (mesmo código de entrada) e produtos
    novos diferentes: todas passam, nenhuma sobra pela metade, só existe UM cadastro do fornecedor e cada entrada tem código próprio."""
    from app.models.entry_item import EntryItem
    from app.models.product import Product
    from app.models.stock_entry import StockEntry
    from app.models.supplier import Supplier
    from app.models.user import User
    from app.services.purchase_receive_service import PurchaseReceiveService

    def corpo(i):
        return {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedora Nova SP"},
                "items": [{"new_product": {"name": f"Perfume Simultaneo {i}", "category_id": 1, "base_price": "120"}, "unit_cost": "40",
                           "lines": [{"size": "30 ML", "quantity": 2}, {"size": "50 ML", "quantity": 3}]}]}

    async def uma(i):
        async with maker() as s:
            return await PurchaseReceiveService(s).receive(corpo(i), await s.get(User, 1), tenant_id=1)

    rs = await asyncio.gather(*(uma(i) for i in range(4)), return_exceptions=True)
    erros = [r for r in rs if not isinstance(r, dict)]
    assert not erros, erros
    codigos = [r["entry_code"] for r in rs]
    assert len(set(codigos)) == 4, codigos                                        # nenhum código de entrada repetido
    async with maker() as s:
        forn = (await s.execute(select(func.count()).select_from(Supplier).where(Supplier.tenant_id == 1, Supplier.name == "Fornecedora Nova SP"))).scalar()
        prods = (await s.execute(select(func.count()).select_from(Product).where(Product.tenant_id == 1, Product.name.like("Perfume Simultaneo %")))).scalar()
        itens = (await s.execute(select(func.coalesce(func.sum(EntryItem.quantity_received), 0)).select_from(EntryItem).join(Product, Product.id == EntryItem.product_id).where(Product.name.like("Perfume Simultaneo %")))).scalar()
        assert forn == 1 and prods == 4 and int(itens) == 4 * 5, (forn, prods, itens)
        assert all(r["total_pieces"] == 5 and r["total_cost"] == 200.0 for r in rs)
        sizes = (await s.execute(text("select distinct size from product_variants where product_id in (select id from products where name like 'Perfume Simultaneo %') order by size"))).scalars().all()
        assert sizes == ["30 ML", "50 ML"], sizes


async def test_tres_pessoas_lancando_na_mesma_entrada_ao_mesmo_tempo_somam_certo(maker):
    """Três pessoas acrescentam peças na MESMA entrada juntas: o total da entrada é a soma real dos itens (nada some) e todas passam."""
    from app.models.entry_item import EntryItem
    from app.models.stock_entry import StockEntry
    from app.models.user import User
    from app.services.purchase_receive_service import PurchaseReceiveService

    def corpo(i, entry_id=None):
        c = {"client_request_id": str(uuid.uuid4()), "entry_date": date.today().isoformat(), "supplier": {"name": "Fornecedora Mesma Entrada"},
             "items": [{"new_product": {"name": f"Perfume Mesma Entrada {i}", "category_id": 1, "base_price": "90"}, "unit_cost": "10",
                        "lines": [{"size": "50 ML", "quantity": i + 1}]}]}
        if entry_id:
            c["entry_id"] = entry_id
        return c

    async def uma(i, entry_id=None):
        async with maker() as s:
            return await PurchaseReceiveService(s).receive(corpo(i, entry_id), await s.get(User, 1), tenant_id=1)

    base = await uma(0)                                              # 1 peça a R$ 10
    rs = await asyncio.gather(*(uma(i, base["entry_id"]) for i in (1, 2, 3)), return_exceptions=True)   # +2, +3, +4 peças
    erros = [r for r in rs if not isinstance(r, dict)]
    assert not erros, erros
    async with maker() as s:
        e = (await s.execute(select(StockEntry).where(StockEntry.id == base["entry_id"]))).scalar_one()
        itens = (await s.execute(select(func.count(), func.coalesce(func.sum(EntryItem.quantity_received), 0)).where(EntryItem.entry_id == e.id, EntryItem.is_active == True))).one()  # noqa: E712
        assert int(itens[0]) == 4 and int(itens[1]) == 1 + 2 + 3 + 4, tuple(itens)
        assert Decimal(str(e.total_cost)) == Decimal("100.00"), e.total_cost          # 10 peças x R$ 10: nenhuma atualização se perdeu
