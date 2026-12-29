"""
Dashboard API endpoints.

Fornece estatísticas e métricas para o dashboard do app mobile.
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select, func, case, Integer, and_
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Dict, Any, Optional
from decimal import Decimal
from datetime import date, timedelta
from enum import Enum
from zoneinfo import ZoneInfo

from app.core.dashboard_cache import _cache_get, _cache_set, invalidate_dashboard_cache

from app.core.database import get_db
from app.core.timezone import today_brazil, get_day_range_utc, get_period_range_utc
from app.api.deps import get_current_tenant_id, get_current_active_user
from app.models.product import Product
from app.models.category import Category
from app.models.entry_item import EntryItem
from app.models.inventory import Inventory
from app.models.customer import Customer
from app.models.sale import Sale, SaleItem, SaleStatus
from app.models.sale_return import SaleReturn, ReturnItem
from app.models.user import User
from app.models.stock_entry import StockEntry, EntryType

router = APIRouter()

class PeriodFilter(str, Enum):
    """Filtros de período predefinidos para o dashboard."""
    TODAY = "today"
    YESTERDAY = "yesterday"
    LAST_7_DAYS = "last_7_days"      # hoje mais os 6 dias anteriores
    LAST_15_DAYS = "last_15_days"    # hoje mais os 14 dias anteriores
    THIS_MONTH = "this_month"
    LAST_30_DAYS = "last_30_days"
    LAST_2_MONTHS = "last_2_months"
    LAST_3_MONTHS = "last_3_months"
    LAST_6_MONTHS = "last_6_months"
    THIS_YEAR = "this_year"
    CUSTOM = "custom"                # duas datas escolhidas (start_date e end_date)


MAX_CUSTOM_PERIOD_DAYS = 366


def custom_period_label(start: date, end: date) -> str:
    """"15/12/2026", "01/12 a 15/12/2026" ou "20/12/2025 a 10/01/2026": o que a tela mostra de um período escolhido."""
    if start == end:
        return start.strftime("%d/%m/%Y")
    if start.year == end.year:
        return f"{start.strftime('%d/%m')} a {end.strftime('%d/%m/%Y')}"
    return f"{start.strftime('%d/%m/%Y')} a {end.strftime('%d/%m/%Y')}"


def get_period_dates(
    period: PeriodFilter, start_date: Optional[date] = None, end_date: Optional[date] = None,
) -> tuple[date, date]:
    """Retorna (start_date, end_date) baseado no filtro de período.

    IMPORTANTE: Usa timezone brasileiro (America/Sao_Paulo) para determinar
    "hoje", garantindo que o dia vire à meia-noite local, não UTC.

    `start_date` e `end_date` só valem em `custom`: a data final no futuro vira hoje, a inicial tem que vir antes
    e cabe no máximo 1 ano por vez (as mesmas regras do calendário do app).
    """
    today = today_brazil()

    if period == PeriodFilter.TODAY:
        start = end = today
    elif period == PeriodFilter.YESTERDAY:
        start = end = today - timedelta(days=1)
    elif period == PeriodFilter.LAST_7_DAYS:
        start = today - timedelta(days=6)
        end = today
    elif period == PeriodFilter.LAST_15_DAYS:
        start = today - timedelta(days=14)
        end = today
    elif period == PeriodFilter.CUSTOM:
        if start_date is None or end_date is None:
            raise HTTPException(status_code=422, detail="Informe a data inicial e a data final.")
        if start_date > today:
            raise HTTPException(status_code=422, detail="A data inicial ainda não chegou.")
        start, end = start_date, min(end_date, today)
        if start > end:
            raise HTTPException(status_code=422, detail="A data inicial vem depois da data final.")
        if (end - start).days > MAX_CUSTOM_PERIOD_DAYS:
            raise HTTPException(status_code=422, detail="Escolha no máximo 1 ano por vez.")
    elif period == PeriodFilter.THIS_MONTH:
        start = date(today.year, today.month, 1)
        end = today
    elif period == PeriodFilter.LAST_30_DAYS:
        start = today - timedelta(days=30)
        end = today
    elif period == PeriodFilter.LAST_2_MONTHS:
        # Início de 2 meses atrás
        month = today.month - 2
        year = today.year
        if month <= 0:
            month += 12
            year -= 1
        start = date(year, month, 1)
        end = today
    elif period == PeriodFilter.LAST_3_MONTHS:
        month = today.month - 3
        year = today.year
        if month <= 0:
            month += 12
            year -= 1
        start = date(year, month, 1)
        end = today
    elif period == PeriodFilter.LAST_6_MONTHS:
        month = today.month - 6
        year = today.year
        if month <= 0:
            month += 12
            year -= 1
        start = date(year, month, 1)
        end = today
    elif period == PeriodFilter.THIS_YEAR:
        start = date(today.year, 1, 1)
        end = today
    else:
        # Default: este mês
        start = date(today.year, today.month, 1)
        end = today

    return start, end


def pct_change(current: float, previous: float, ndigits: int = 2) -> Optional[float]:
    """Variação % contra o período anterior; None quando o anterior foi zero ou negativo (não há base:
    mostrar "+100%" depois de um dia sem venda engana. O app esconde o selo quando vem None)."""
    if previous is None or previous <= 0:
        return None
    return round((current - previous) / previous * 100, ndigits)


def get_previous_period_dates(start: date, end: date) -> tuple[date, date]:
    """Calcula o período anterior de mesma duração para comparação."""
    duration = (end - start).days + 1
    prev_end = start - timedelta(days=1)
    prev_start = prev_end - timedelta(days=duration - 1)
    return prev_start, prev_end



def _entry_extra_costs_subquery():
    """Por entrada: despesas do lote já rateadas nos itens (quantidade x custo extra por peça)."""
    return (
        select(
            EntryItem.entry_id.label("entry_id"),
            func.coalesce(func.sum(EntryItem.quantity_received * EntryItem.extra_unit_cost), 0).label("extra"),
        )
        .where(EntryItem.is_active == True)  # noqa: E712
        .group_by(EntryItem.entry_id)
        .subquery()
    )


@router.get("/stats", response_model=Dict[str, Any])
async def get_dashboard_stats(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Retorna estatísticas do dashboard com rastreabilidade completa.

    Métricas calculadas com base em EntryItems para garantir precisão:
    - Valor investido em estoque (custo real de compra)
    - Valor potencial (receita se vender tudo)
    - Margem média
    - Quantidade total em estoque
    - Produtos com estoque baixo
    - Total de clientes
    - Vendas do dia
    """
    _ck = f"stats:{tenant_id}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    # 1. Estatísticas de Estoque (baseadas em Entry Items)
    # Valor investido = soma de (quantity_remaining * unit_cost) de todos entry_items
    # Garantir que só conta itens de entradas ativas (StockEntry.is_active == True)
    from app.models.stock_entry import StockEntry
    entry_items_query = (
        select(
            func.coalesce(func.sum(EntryItem.quantity_remaining * EntryItem.landed_unit_cost), 0).label("invested_value"),
            func.coalesce(func.sum(EntryItem.quantity_remaining), 0).label("total_quantity"),
        )
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            StockEntry.is_active == True,
            EntryItem.quantity_remaining > 0,
        )
    )

    result = await db.execute(entry_items_query)
    stock_stats = result.first()
    invested_value = float(stock_stats.invested_value) if stock_stats.invested_value else 0.0
    total_quantity = int(stock_stats.total_quantity) if stock_stats.total_quantity else 0

    # 2. Valor potencial (receita se vender todo o estoque)
    # Para cada produto, pegar o preço de venda e multiplicar pela quantidade restante
    # Usar base_price ou preço da variante (não podemos usar a property Product.price em SQL)
    from app.models.product_variant import ProductVariant
    
    potential_revenue_query = (
        select(
            func.coalesce(
                func.sum(EntryItem.quantity_remaining * func.coalesce(ProductVariant.price, Product.base_price, 0)), 0
            ).label("potential_revenue")
        )
        .select_from(EntryItem)
        .join(Product, EntryItem.product_id == Product.id)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .outerjoin(ProductVariant, EntryItem.variant_id == ProductVariant.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            StockEntry.is_active == True,
            EntryItem.quantity_remaining > 0,
            Product.is_active == True,
        )
    )

    result = await db.execute(potential_revenue_query)
    potential_revenue_row = result.first()
    potential_revenue = float(potential_revenue_row.potential_revenue) if potential_revenue_row.potential_revenue else 0.0

    # 3. Margem média
    average_margin = 0.0
    if potential_revenue > 0:
        # margem sobre o preço de venda (lucro / venda), não markup sobre o custo
        average_margin = ((potential_revenue - invested_value) / potential_revenue) * 100

    # 4. Total de produtos VINCULADOS A ENTRADAS (com estoque)
    # Conta apenas produtos que têm entry_items ativos com quantidade > 0
    # Produtos com estoque: precisam ter entry_item com quantidade >0, entrada ativa e produto não ser catálogo
    products_with_entries_query = (
        select(func.count(func.distinct(EntryItem.product_id)))
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .join(Product, EntryItem.product_id == Product.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            StockEntry.is_active == True,
            EntryItem.quantity_remaining > 0,
            Product.is_active == True,
            Product.tenant_id == tenant_id,
        )
    )
    result = await db.execute(products_with_entries_query)
    total_products = result.scalar() or 0

    # 4.0.1 Total de SKUs em estoque (conta produto+variação separadamente)
    # Se um produto tem 3 tamanhos (P/M/G), conta como 3 SKUs
    skus_subq = (
        select(
            EntryItem.product_id,
            func.coalesce(EntryItem.variant_id, 0).label("vid"),
        )
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .join(Product, EntryItem.product_id == Product.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            StockEntry.is_active == True,
            EntryItem.quantity_remaining > 0,
            Product.is_active == True,
            Product.tenant_id == tenant_id,
        )
        .distinct()
        .subquery()
    )
    skus_count_query = select(func.count()).select_from(skus_subq)
    result = await db.execute(skus_count_query)
    total_skus = result.scalar() or 0

    # 4.1 Total de produtos cadastrados ativos (independente de ter estoque)
    products_registered_query = select(func.count(Product.id)).where(
        Product.tenant_id == tenant_id,
        Product.is_active == True,
    )
    result = await db.execute(products_registered_query)
    total_products_registered = result.scalar() or 0

    # 5. Produtos com estoque baixo (somente produtos com EntryItems — exclui órfãos)
    low_stock_query = (
        select(func.count(func.distinct(Inventory.product_id)))
        .join(Product, Inventory.product_id == Product.id)
        .where(
            Inventory.tenant_id == tenant_id,
            Inventory.quantity <= Inventory.min_stock,
            Inventory.quantity > 0,
            Product.is_active == True,
            Product.id.in_(
                select(EntryItem.product_id).where(
                    EntryItem.tenant_id == tenant_id,
                    EntryItem.is_active == True,
                ).scalar_subquery()
            ),
        )
    )
    result = await db.execute(low_stock_query)
    low_stock_count = result.scalar() or 0

    # 5.1 Sem estoque = esgotou por VENDA (zerado que nunca vendeu é só catálogo e não conta)
    from app.services.stock_rules import sold_products_subquery
    out_of_stock_count = int((await db.execute(
        select(func.count(Product.id)).where(
            Product.tenant_id == tenant_id, Product.is_active == True,  # noqa: E712
            Product.id.in_(sold_products_subquery(tenant_id).scalar_subquery()),
            Product.id.not_in(
                select(EntryItem.product_id).join(StockEntry, EntryItem.entry_id == StockEntry.id).where(
                    EntryItem.tenant_id == tenant_id, EntryItem.is_active == True,  # noqa: E712
                    StockEntry.is_active == True, EntryItem.quantity_remaining > 0,  # noqa: E712
                    EntryItem.product_id.is_not(None),
                ).scalar_subquery()
            ),
        )
    )).scalar() or 0)

    # 6. Total de clientes
    customers_query = select(func.count(Customer.id)).where(
        Customer.tenant_id == tenant_id,
        Customer.is_active == True,
    )
    result = await db.execute(customers_query)
    total_customers = result.scalar() or 0

    # 7. Vendas de hoje (usar timezone brasileiro com range UTC!)
    today = today_brazil()
    yesterday = today - timedelta(days=1)

    # Receita, custo e lucro pela conta única (app/services/money_ledger.py): líquidos de devolução, venda
    # cancelada fora, devolução abate no dia em que aconteceu.
    from app.services.money_ledger import period_totals
    _today = await period_totals(db, tenant_id, today, today)
    _yday = await period_totals(db, tenant_id, yesterday, yesterday)
    _all = await period_totals(db, tenant_id, None, None)

    total_sales_today = float(_today.revenue)
    sales_count_today = _today.sales_count
    cmv_today = float(_today.cost)
    profit_today = float(_today.profit)
    margin_today = _today.margin_percent
    total_sales_yesterday = float(_yday.revenue)
    sales_count_yesterday = _yday.sales_count

    sales_trend_percent = pct_change(total_sales_today, total_sales_yesterday)

    average_ticket = _today.average_ticket

    total_sales_all = float(_all.revenue)
    sales_count_all = _all.sales_count
    total_cmv = float(_all.cost)
    realized_profit = float(_all.profit)
    realized_margin_percent = _all.margin_percent

    # Retornar todas as estatísticas
    _result = {
        "stock": {
            "invested_value": invested_value,
            "potential_revenue": potential_revenue,
            "potential_profit": potential_revenue - invested_value,
            "average_margin_percent": round(average_margin, 2),
            "total_quantity": total_quantity,
            "total_products": total_products,  # produtos (base) com estoque ativo
            "total_skus": total_skus,  # SKUs distintos (produto+variação) com estoque
            "products_registered": total_products_registered,  # todos produtos ativos
            "low_stock_count": low_stock_count,
            "out_of_stock_count": out_of_stock_count,  # esgotou por venda (zerado que nunca vendeu não conta)
        },
        "sales": {
            "total_today": total_sales_today,
            "gross_today": float(_today.gross_sales),      # vendido hoje, antes de descontar devolução
            "refunds_today": float(_today.refunds),        # devolvido hoje (de qualquer venda, inclusive de dias antes)
            "count_today": sales_count_today,
            "average_ticket": average_ticket,
            "profit_today": profit_today,
            "cmv_today": cmv_today,
            "margin_today": round(margin_today, 2),
            "total_yesterday": total_sales_yesterday,
            "count_yesterday": sales_count_yesterday,
            "trend_percent": sales_trend_percent,
            "total_all": total_sales_all,
            "count_all": sales_count_all,
            "total_cmv": total_cmv,
            "realized_profit": realized_profit,
            "realized_margin_percent": round(realized_margin_percent, 2),
        },
        "customers": {
            "total": total_customers,
        },
        "metadata": {
            "calculated_at": str(today),
            "traceability_enabled": True,
            "note": "Valores calculados com base em EntryItems para rastreabilidade completa",
        },
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/inventory/valuation", response_model=Dict[str, Any])
async def get_inventory_valuation(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Valoração do estoque separada por custo e preço de venda, com breakdown por categoria.

    - cost_value: soma (unit_cost * quantity_remaining)
    - retail_value: soma (variant.price ou base_price * quantity_remaining)
    - potential_margin: retail - cost
    - by_category: lista com custo/venda/margem por categoria
    """
    _ck = f"inventory_valuation:{tenant_id}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    from app.models.stock_entry import StockEntry
    from app.models.product_variant import ProductVariant

    # Total por custo
    total_cost_q = (
        select(
            func.coalesce(func.sum(EntryItem.quantity_remaining * EntryItem.landed_unit_cost), 0).label("cost_value")
        )
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
        )
    )
    res = await db.execute(total_cost_q)
    cost_value = float(res.scalar() or 0.0)

    # Total por preço de venda (usar variante ou base_price)
    total_retail_q = (
        select(
            func.coalesce(func.sum(EntryItem.quantity_remaining * func.coalesce(ProductVariant.price, Product.base_price, 0)), 0).label("retail_value")
        )
        .select_from(EntryItem)
        .join(Product, EntryItem.product_id == Product.id)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .outerjoin(ProductVariant, EntryItem.variant_id == ProductVariant.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
            Product.is_active == True,
            Product.tenant_id == tenant_id,
        )
    )
    res = await db.execute(total_retail_q)
    retail_value = float(res.scalar() or 0.0)

    # Breakdown por categoria (custo, venda, margem)
    by_category_q = (
        select(
            Category.id.label("category_id"),
            Category.name.label("category_name"),
            func.coalesce(func.sum(EntryItem.quantity_remaining * EntryItem.landed_unit_cost), 0).label("cost_value"),
            func.coalesce(func.sum(EntryItem.quantity_remaining * func.coalesce(ProductVariant.price, Product.base_price, 0)), 0).label("retail_value"),
        )
        .select_from(EntryItem)
        .join(Product, EntryItem.product_id == Product.id)
        .join(Category, Product.category_id == Category.id)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .outerjoin(ProductVariant, EntryItem.variant_id == ProductVariant.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
            Product.is_active == True,
            Product.tenant_id == tenant_id,
            Category.is_active == True,
        )
        .group_by(Category.id, Category.name)
        .order_by(Category.name.asc())
    )
    res = await db.execute(by_category_q)
    by_category_rows = res.fetchall()
    by_category = []
    for row in by_category_rows:
        c = float(row.cost_value or 0.0)
        r = float(row.retail_value or 0.0)
        by_category.append({
            "category_id": row.category_id,
            "category_name": row.category_name,
            "cost_value": c,
            "retail_value": r,
            "potential_margin": r - c,
        })

    _result = {
        "cost_value": cost_value,
        "retail_value": retail_value,
        "potential_margin": retail_value - cost_value,
        "by_category": by_category,
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/inventory/health", response_model=Dict[str, Any])
async def get_inventory_health(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Saúde do estoque: cobertura em dias, baixo estoque, aging e giro (proxy).
    """
    _ck = f"inventory_health:{tenant_id}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    from datetime import date, timedelta
    from app.models.stock_entry import StockEntry

    # Quantidade disponível total
    total_qty_q = (
        select(func.coalesce(func.sum(EntryItem.quantity_remaining), 0))
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
        )
    )
    res = await db.execute(total_qty_q)
    total_available_qty = int(res.scalar() or 0)

    # Média diária de vendas (quantidade) nos últimos 30 dias
    today = today_brazil()
    start_date = today - timedelta(days=30)
    # Converter para range UTC
    health_start_utc, health_end_utc = get_period_range_utc(start_date, today)
    sales_qty_q = (
        select(func.coalesce(func.sum(SaleItem.quantity), 0))
        .select_from(SaleItem)
        .join(Sale, SaleItem.sale_id == Sale.id)
        .where(
            Sale.tenant_id == tenant_id,
            Sale.is_active == True,
            Sale.created_at >= health_start_utc,
            Sale.created_at <= health_end_utc,
        )
    )
    res = await db.execute(sales_qty_q)
    total_sold_last_30 = int(res.scalar() or 0)
    
    # Subtrair devoluções do período
    returns_qty_q = (
        select(func.coalesce(func.sum(ReturnItem.quantity_returned), 0))
        .select_from(ReturnItem)
        .join(SaleReturn, ReturnItem.return_id == SaleReturn.id)
        .where(
            SaleReturn.tenant_id == tenant_id,
            SaleReturn.status == "completed",
            SaleReturn.is_active == True,
            SaleReturn.created_at >= health_start_utc,
            SaleReturn.created_at <= health_end_utc,
            ReturnItem.is_active == True,
        )
    )
    res = await db.execute(returns_qty_q)
    total_returned_last_30 = int(res.scalar() or 0)
    total_sold_last_30 = max(0, total_sold_last_30 - total_returned_last_30)
    
    avg_daily_sold = total_sold_last_30 / 30.0 if total_sold_last_30 > 0 else 0.0

    coverage_days = (total_available_qty / avg_daily_sold) if avg_daily_sold > 0 else None

    # Baixo estoque (somente produtos com EntryItems — exclui órfãos)
    low_stock_q = (
        select(func.count(func.distinct(Inventory.product_id)))
        .join(Product, Inventory.product_id == Product.id)
        .where(
            Inventory.tenant_id == tenant_id,
            Inventory.quantity <= Inventory.min_stock,
            Inventory.quantity > 0,
            Product.is_active == True,
            Product.id.in_(
                select(EntryItem.product_id).where(
                    EntryItem.tenant_id == tenant_id,
                    EntryItem.is_active == True,
                ).scalar_subquery()
            ),
        )
    )
    res = await db.execute(low_stock_q)
    low_stock_count = int(res.scalar() or 0)

    # Aging: percentuais de quantidade por faixas de tempo da entrada
    # Buckets: <=30, 31-60, 61-90, >90 dias
    # Calcular por quantidade (quantity_remaining)
    
    # Detectar banco de dados e usar sintaxe apropriada
    db_dialect = db.bind.dialect.name
    
    if db_dialect == 'postgresql':
        # PostgreSQL: usar date_part e age
        entry_age_days = func.date_part('day', func.age(func.date(today), StockEntry.entry_date))
    else:
        # SQLite: usar julianday para calcular diferença em dias
        entry_age_days = func.cast(
            func.julianday(func.date(today)) - func.julianday(StockEntry.entry_date),
            Integer
        )
    
    bucket_case = case(
        (entry_age_days <= 30, '0-30'),
        (entry_age_days <= 60, '31-60'),
        (entry_age_days <= 90, '61-90'),
        else_='90+'
    )
    aging_q = (
        select(
            bucket_case.label('bucket'),
            func.coalesce(func.sum(EntryItem.quantity_remaining), 0).label('qty')
        )
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
        )
        .group_by(bucket_case)
    )
    res = await db.execute(aging_q)
    aging_rows = res.fetchall()
    aging = {"0-30": 0, "31-60": 0, "61-90": 0, "90+": 0}
    total_qty = 0
    for row in aging_rows:
        q = int(row.qty or 0)
        aging[row.bucket] = q
        total_qty += q
    aging_percent = {
        k: (round((v / total_qty) * 100, 2) if total_qty > 0 else 0.0)
        for k, v in aging.items()
    }

    # Giro (proxy): custo das vendas nos últimos 30 dias / custo atual do estoque
    invested_q = (
        select(func.coalesce(func.sum(EntryItem.quantity_remaining * EntryItem.landed_unit_cost), 0))
        .select_from(EntryItem)
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(
            EntryItem.tenant_id == tenant_id,
            EntryItem.is_active == True,
            EntryItem.quantity_remaining > 0,
            StockEntry.is_active == True,
        )
    )
    res = await db.execute(invested_q)
    invested_value = float(res.scalar() or 0.0)

    # Custo das vendas 30d via sale_sources (JSON) - iterar no service
    # Buscar itens vendidos nas últimas 30d e somar total_cost das fontes
    items_q = (
        select(SaleItem.sale_sources)
        .select_from(SaleItem)
        .join(Sale, SaleItem.sale_id == Sale.id)
        .where(
            Sale.tenant_id == tenant_id,
            Sale.is_active == True,
            Sale.created_at >= health_start_utc,
            Sale.created_at <= health_end_utc,
        )
    )
    res = await db.execute(items_q)
    rows = res.fetchall()
    cost_of_sales_30d = 0.0
    for (sources,) in rows:
        if isinstance(sources, list):
            for src in sources:
                cost_of_sales_30d += float(src.get("total_cost", 0.0) or 0.0)

    turnover_30d = (cost_of_sales_30d / invested_value) if invested_value > 0 else None

    # Score de saúde (simples, ponderado)
    score = 100.0
    # Penalizar cobertura baixa (<7 dias)
    if coverage_days is not None and coverage_days < 7:
        score -= 20
    # Penalizar aging alto (>50% acima de 90 dias)
    if aging_percent.get("90+", 0) >= 50:
        score -= 20
    # Penalizar baixo estoque
    if low_stock_count > 0:
        score -= min(20, low_stock_count * 2)
    # Penalizar giro muito baixo
    if turnover_30d is not None and turnover_30d < 0.2:
        score -= 20
    score = max(0.0, min(100.0, score))

    _result = {
        "coverage_days": coverage_days,
        "low_stock_count": low_stock_count,
        "aging": aging_percent,
        "turnover_30d": turnover_30d,
        "health_score": round(score, 1),
        "period": {
            "from": str(start_date),
            "to": str(today),
        },
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/sales/monthly", response_model=Dict[str, Any])
async def get_monthly_sales_stats(
    period: Optional[PeriodFilter] = Query(
        default=PeriodFilter.THIS_MONTH,
        description="Filtro de período predefinido"
    ),
    start_date: Optional[date] = Query(default=None, description="Só com period=custom: primeira data (AAAA-MM-DD)"),
    end_date: Optional[date] = Query(default=None, description="Só com period=custom: última data (AAAA-MM-DD)"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Retorna estatísticas de vendas do período selecionado.

    **Filtros disponíveis:**
    - today, yesterday, last_7_days, last_15_days: dias corridos, contando hoje
    - custom: de start_date até end_date (no máximo 1 ano)
    - this_month: Mês atual (padrão)
    - last_30_days: Últimos 30 dias
    - last_2_months: Últimos 2 meses
    - last_3_months: Últimos 3 meses
    - last_6_months: Últimos 6 meses
    - this_year: Este ano

    **Retorno:**
    - total: total de vendas do período
    - count: quantidade de vendas
    - profit: lucro realizado (vendas - CMV)
    - average_ticket: ticket médio
    - margin_percent: margem de lucro (%)
    - cmv: custo das mercadorias vendidas
    - comparison: comparação com período anterior
    """
    start_date, end_date = get_period_dates(period, start_date, end_date)   # antes do cache: data inválida dá 422 sempre
    _ck = f"sales_monthly:{tenant_id}:{period}:{start_date}:{end_date}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    prev_start, prev_end = get_previous_period_dates(start_date, end_date)

    # Conta única (app/services/money_ledger.py): antes este cartão somava até venda cancelada
    from app.services.money_ledger import period_totals
    cur = await period_totals(db, tenant_id, start_date, end_date)
    prv = await period_totals(db, tenant_id, prev_start, prev_end)
    total, count, cmv = float(cur.revenue), cur.sales_count, float(cur.cost)
    profit, margin_percent, average_ticket = float(cur.profit), cur.margin_percent, cur.average_ticket
    prev_total, prev_count, prev_cmv = float(prv.revenue), prv.sales_count, float(prv.cost)
    prev_profit = float(prv.profit)

    # Calcular variações percentuais
    total_change = pct_change(total, prev_total)
    count_change = pct_change(count, prev_count)
    profit_change = pct_change(profit, prev_profit)

    # Labels para período
    period_labels = {
        PeriodFilter.TODAY: "Hoje",
        PeriodFilter.YESTERDAY: "Ontem",
        PeriodFilter.LAST_7_DAYS: "Últimos 7 dias",
        PeriodFilter.LAST_15_DAYS: "Últimos 15 dias",
        PeriodFilter.THIS_MONTH: "Este Mês",
        PeriodFilter.LAST_30_DAYS: "Últimos 30 dias",
        PeriodFilter.LAST_2_MONTHS: "Últimos 2 meses",
        PeriodFilter.LAST_3_MONTHS: "Últimos 3 meses",
        PeriodFilter.LAST_6_MONTHS: "Últimos 6 meses",
        PeriodFilter.THIS_YEAR: "Este Ano",
        PeriodFilter.CUSTOM: custom_period_label(start_date, end_date),
    }

    _result = {
        # Dados do período atual
        "total": total,
        "count": count,
        "profit": profit,
        "average_ticket": average_ticket,
        "margin_percent": round(margin_percent, 2),
        "cmv": cmv,

        # Compatibilidade com versão anterior
        "total_month": total,
        "count_month": count,
        "profit_month": profit,
        "average_ticket_month": average_ticket,
        "margin_percent_month": round(margin_percent, 2),
        "cmv_month": cmv,

        # Comparação com período anterior
        "comparison": {
            "prev_total": prev_total,
            "prev_count": prev_count,
            "prev_profit": prev_profit,
            "total_change_percent": total_change,
            "count_change_percent": count_change,
            "profit_change_percent": profit_change,
        },

        # Metadados do período
        "period": {
            "filter": period.value,
            "label": period_labels.get(period, "Período"),
            "from": str(start_date),
            "to": str(end_date),
        },
        "previous_period": {
            "from": str(prev_start),
            "to": str(prev_end),
        },
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/sales/daily", response_model=Dict[str, Any])
async def get_daily_sales(
    days: int = Query(default=7, ge=1, le=30, description="Quantidade de dias"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Retorna vendas dos últimos N dias para gráfico.

    **Retorno:**
    - daily: lista com data, total, count, profit, margin
    - totals: soma do período
    - best_day: dia com maior venda
    """
    _ck = f"sales_daily:{tenant_id}:{days}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    today = today_brazil()
    start_date = today - timedelta(days=days - 1)

    # Conta única (app/services/money_ledger.py): devolução abate no dia em que aconteceu (o dia pode ficar negativo)
    from app.services.money_ledger import period_totals
    led = await period_totals(db, tenant_id, start_date, today)
    daily_data = []
    for i in range(days):
        date = start_date + timedelta(days=i)
        d = led.days.get(date)
        total = float(d.revenue) if d else 0.0
        cmv = float(d.cost) if d else 0.0
        profit = total - cmv
        daily_data.append({
            "date": date.isoformat(),
            "day_name": date.strftime("%a"),  # Mon, Tue, Wed...
            "day_short": date.strftime("%d/%m"),  # 15/02
            "total": round(total, 2),
            "count": d.sales if d else 0,
            "cmv": round(cmv, 2),
            "profit": round(profit, 2),
            "margin_percent": round((profit / total * 100) if total > 0 else 0.0, 1),
        })

    # Calcular totais (já ajustados com devoluções)
    total_sum = sum(d["total"] for d in daily_data)
    count_sum = sum(d["count"] for d in daily_data)
    profit_sum = sum(d["profit"] for d in daily_data)
    cmv_sum = sum(d["cmv"] for d in daily_data)

    # Melhor dia
    best_day = max(daily_data, key=lambda x: x["total"]) if daily_data else None

    _result = {
        "daily": daily_data,
        "totals": {
            "total": round(total_sum, 2),
            "count": count_sum,
            "profit": round(profit_sum, 2),
            "cmv": round(cmv_sum, 2),
            "average_per_day": round(total_sum / days, 2),
        },
        "best_day": best_day,
        "period": {
            "days": days,
            "from": start_date.isoformat(),
            "to": today.isoformat(),
        },
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/top-products", response_model=Dict[str, Any])
async def get_top_products(
    period: Optional[PeriodFilter] = Query(
        default=PeriodFilter.THIS_MONTH,
        description="Filtro de periodo"
    ),
    limit: int = Query(default=5, ge=1, le=20),
    start_date: Optional[date] = Query(default=None, description="Só com period=custom: primeira data (AAAA-MM-DD)"),
    end_date: Optional[date] = Query(default=None, description="Só com period=custom: última data (AAAA-MM-DD)"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Retorna os produtos mais vendidos do período (por faturamento).
    
    NOTA: Considera devoluções - subtrai itens devolvidos das vendas.

    **Retorno:**
    - products: lista com id, nome, quantidade, receita, lucro, margem
    """
    start_date, end_date = get_period_dates(period, start_date, end_date)
    _ck = f"top_products:{tenant_id}:{period}:{limit}:{start_date}:{end_date}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    period_start_utc, period_end_utc = get_period_range_utc(start_date, end_date)

    # Conta única (money_ledger): valor pago (desconto da venda rateado), devolução abate no período em que
    # aconteceu, custo das peças que voltaram abate; devolvida por inteiro some.
    from app.services.money_ledger import period_by_product
    ledger = await period_by_product(db, tenant_id, start_date, end_date)
    products = []
    for r in ledger:
        if r["pieces_net"] <= 0 and r["revenue"] <= 0:
            continue
        products.append({
            "product_id": r["product_id"],
            "product_name": r["name"],
            "qty_sold": r["pieces_net"],
            "revenue": round(r["revenue"], 2),
            "cmv": round(r["cost"], 2),
            "profit": round(r["profit"], 2),
            "margin_percent": r["margin_percent"],
        })

    # Total do período para calcular participação %
    total_revenue = sum(p["revenue"] for p in products)

    for p in products:
        p["share_percent"] = round(
            (p["revenue"] / total_revenue * 100) if total_revenue > 0 else 0.0, 1
        )

    # Top por faturamento líquido
    products.sort(key=lambda x: x["revenue"], reverse=True)
    products = products[:limit]

    _result = {
        "products": products,
        "period": {
            "filter": period.value,
            "from": str(start_date),
            "to": str(end_date),
        },
    }
    _cache_set(_ck, _result)
    return _result


STAGNANT_DAYS = 30   # peça parada: em estoque há mais de 30 dias e sem nenhuma venda nos últimos 30 dias


async def _entry_sales_economics(db: AsyncSession, tenant_id: int) -> Dict[int, Dict[str, float]]:
    """Por entrada: peças líquidas vendidas, custo e receita REAIS (preço pelo qual vendeu, com o desconto da venda).

    Lê as camadas FIFO guardadas em cada item vendido (`sale_sources`: de qual item de entrada saiu cada peça, quantas
    voltaram numa devolução e o custo daquela camada). Só vendas válidas (concluída, parcialmente devolvida, devolvida).
    """
    rows = (await db.execute(
        select(SaleItem.quantity, SaleItem.subtotal, SaleItem.sale_sources, Sale.subtotal, Sale.total_amount,
               SaleItem.sale_discount_share)
        .join(Sale, Sale.id == SaleItem.sale_id)
        .where(SaleItem.tenant_id == tenant_id, SaleItem.is_active == True, Sale.is_active == True,  # noqa: E712
               Sale.status.in_((SaleStatus.COMPLETED, SaleStatus.PARTIALLY_REFUNDED, SaleStatus.REFUNDED)),
               SaleItem.sale_sources.isnot(None))
    )).all()
    item_ids: set = set()
    parsed = []
    for qty, item_subtotal, sources, sale_subtotal, sale_total, stored_share in rows:
        src = (sources or {}).get("sources") if isinstance(sources, dict) else None
        if not src or not qty:
            continue
        # parte do total da venda que cabe a este item (desconto geral e arredondamento já dentro)
        if stored_share is not None:   # parte do desconto geral gravada na venda (mesmo lucro em todas)
            share = float(item_subtotal or 0) - float(stored_share)
        else:
            ratio = float(sale_total) / float(sale_subtotal) if sale_subtotal and float(sale_subtotal) > 0 else 1.0
            share = float(item_subtotal or 0) * ratio
        parsed.append((int(qty), share, src))
        item_ids.update(int(x["entry_item_id"]) for x in src if x.get("entry_item_id") is not None)
    entry_of = {}
    if item_ids:
        entry_of = dict((await db.execute(
            select(EntryItem.id, EntryItem.entry_id).where(EntryItem.id.in_(item_ids))
        )).all())
    out: Dict[int, Dict[str, float]] = {}
    for qty, share, src in parsed:
        for x in src:
            net = int(x.get("quantity_taken", 0)) - int(x.get("quantity_returned", 0))
            entry_id = entry_of.get(int(x["entry_item_id"])) if x.get("entry_item_id") is not None else None
            if net <= 0 or entry_id is None:
                continue
            e = out.setdefault(entry_id, {"qty": 0.0, "cost": 0.0, "revenue": 0.0})
            e["qty"] += net
            e["cost"] += float(x.get("unit_cost", 0) or 0) * net
            e["revenue"] += share * net / qty
    return out


def _fifo_view_for(result: Dict[str, Any], user: User) -> Dict[str, Any]:
    """O cache guarda a visão do administrador. Quem não é admin não vê brinde: a peça dada entra em "saiu sem venda"."""
    from app.services.gift_service import is_admin_user
    if is_admin_user(user) or not result["sell_through"].get("gifts"):
        return result
    st = dict(result["sell_through"])
    st["other_out"] = st["other_out"] + st["gifts"]
    st["gifts"] = 0
    return {**result, "sell_through": st}


@router.get("/fifo-performance", response_model=Dict[str, Any])
async def get_fifo_performance(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Saúde do estoque, calculada só com VENDAS REAIS (antes tratava qualquer saída de peça como venda e valorizava pelo
    preço de tabela de hoje, o que inventava giro e lucro: baixa, perda e ajuste viravam "vendidos").

    - sell_through: peças líquidas vendidas (vendas válidas - devolvidas) / peças recebidas; `other_out` = peças que saíram
      do estoque por baixa, perda, ajuste ou exclusão (não são venda); `with_customer` = peças em condicional com a cliente
    - roi.avg_margin: margem real = lucro / valor vendido (a mesma conta do resto do app); `avg_roi` repete o valor
    - roi.negative_*: lotes vendidos com prejuízo (receita real menor que o custo das peças vendidas)
    - stagnant: peças paradas (em estoque há mais de 30 dias e sem venda nos últimos 30 dias)
    """
    _ck = f"fifo_perf:{tenant_id}"
    if (_cv := _cache_get(_ck)) is not None:
        return _fifo_view_for(_cv, current_user)
    from datetime import datetime, timezone
    from app.services.money_ledger import period_totals
    from app.services.stock_flow_service import pieces_with_customers

    # 1. Estoque comprado e o que sobrou (entradas e itens ativos)
    row = (await db.execute(
        select(
            func.coalesce(func.sum(EntryItem.quantity_received), 0),
            func.coalesce(func.sum(EntryItem.quantity_remaining), 0),
        )
        .select_from(EntryItem).join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(EntryItem.tenant_id == tenant_id, EntryItem.is_active == True, StockEntry.is_active == True)  # noqa: E712
    )).first()
    total_received, total_remaining = int(row[0] or 0), int(row[1] or 0)

    # 2. Peças líquidas vendidas (mesma conta do início e dos relatórios)
    ledger = await period_totals(db, tenant_id, None, None)
    # peça devolvida com DEFEITO não volta ao estoque: continua contando como vendida (o custo dela fica como prejuízo)
    defective = int((await db.execute(
        select(func.coalesce(func.sum(ReturnItem.quantity_returned), 0))
        .join(SaleReturn, SaleReturn.id == ReturnItem.return_id)
        .join(Sale, Sale.id == SaleReturn.sale_id)
        .where(SaleReturn.tenant_id == tenant_id, SaleReturn.is_active == True, SaleReturn.status == "completed",  # noqa: E712
               Sale.status != SaleStatus.CANCELLED, ReturnItem.is_active == True, ReturnItem.restock == False)  # noqa: E712
    )).scalar() or 0)
    net_sold = max(0, int(ledger.pieces_sold) - max(int(ledger.pieces_returned) - defective, 0))
    gifts_out = max(0, int(ledger.gift_pieces))      # peças dadas de brinde (líquidas): coluna própria, não é perda
    with_customer = await pieces_with_customers(db, tenant_id)   # condicional em aberto: a peça pode voltar, não é baixa nem perda
    other_out = max(0, total_received - total_remaining - net_sold - gifts_out - with_customer)
    sell_through_rate = round((net_sold / total_received * 100) if total_received > 0 else 0.0, 1)

    # 3. Margem real e lotes com prejuízo, a partir do que foi vendido de cada entrada
    econ = await _entry_sales_economics(db, tenant_id)
    entry_meta = {r.id: r for r in (await db.execute(
        select(StockEntry.id, StockEntry.entry_date, StockEntry.total_cost)
        .where(StockEntry.tenant_id == tenant_id, StockEntry.id.in_(list(econ.keys()) or [0]))
    )).all()}
    qty_by_entry = dict((await db.execute(
        select(EntryItem.entry_id, func.coalesce(func.sum(EntryItem.quantity_received), 0))
        .where(EntryItem.tenant_id == tenant_id, EntryItem.is_active == True)  # noqa: E712
        .group_by(EntryItem.entry_id)
    )).all())
    total_revenue = sum(e["revenue"] for e in econ.values())
    total_cost = sum(e["cost"] for e in econ.values())
    negative_roi_entries = []
    for entry_id, e in econ.items():
        meta = entry_meta.get(entry_id)
        if meta is None or e["cost"] <= 0:
            continue
        profit = e["revenue"] - e["cost"]
        if profit < 0:
            received = int(qty_by_entry.get(entry_id, 0)) or 1
            negative_roi_entries.append({
                "entry_id": entry_id,
                "entry_date": str(meta.entry_date),
                "total_cost": round(float(meta.total_cost or 0), 2),
                "cost_of_sold": round(e["cost"], 2),
                "estimated_revenue": round(e["revenue"], 2),
                "roi": round(profit / e["cost"] * 100, 1),
                "sell_through": round(e["qty"] / received * 100, 1),
            })
    negative_roi_entries.sort(key=lambda x: x["roi"])
    # margem = a mesma do Início (conta única, money_ledger)
    avg_margin = round(float(ledger.margin_percent), 1) if ledger.revenue > 0 else 0.0

    # 4. Peças paradas: em estoque há mais de 30 dias e sem venda nenhuma nos últimos 30 dias
    corte = date.today() - timedelta(days=STAGNANT_DAYS)
    vendidas_recentes = set((await db.execute(
        select(SaleItem.variant_id).join(Sale, Sale.id == SaleItem.sale_id)
        .where(SaleItem.tenant_id == tenant_id, SaleItem.is_active == True, Sale.is_active == True,  # noqa: E712
               Sale.status.in_((SaleStatus.COMPLETED, SaleStatus.PARTIALLY_REFUNDED, SaleStatus.REFUNDED)),
               Sale.created_at >= datetime.now(timezone.utc) - timedelta(days=STAGNANT_DAYS),
               SaleItem.variant_id.isnot(None))
    )).scalars().all())
    antigos = (await db.execute(
        select(EntryItem.variant_id, func.coalesce(func.sum(EntryItem.quantity_remaining), 0))
        .join(StockEntry, EntryItem.entry_id == StockEntry.id)
        .where(EntryItem.tenant_id == tenant_id, EntryItem.is_active == True, StockEntry.is_active == True,  # noqa: E712
               EntryItem.quantity_remaining > 0, StockEntry.entry_date <= corte)
        .group_by(EntryItem.variant_id)
    )).all()
    parados = [(v, int(q)) for v, q in antigos if v not in vendidas_recentes]

    _result = {
        "sell_through": {
            "rate": sell_through_rate,
            "total_received": total_received,
            "total_sold": net_sold,
            "total_remaining": total_remaining,
            "other_out": other_out,
            "with_customer": with_customer,
            "gifts": gifts_out,
        },
        "roi": {
            "avg_roi": avg_margin,
            "avg_margin": avg_margin,
            "negative_count": len(negative_roi_entries),
            "negative_entries": negative_roi_entries[:5],
        },
        "stagnant": {"units": sum(q for _, q in parados), "variants": len(parados), "days": STAGNANT_DAYS},
    }
    _cache_set(_ck, _result)
    return _fifo_view_for(_result, current_user)


@router.get("/sales/yoy", response_model=Dict[str, Any])
async def get_yoy_comparison(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Comparação Ano a Ano (YoY): mês a mês do ano atual vs ano anterior.

    **Retorno:**
    - months: lista com jan-dez, total atual e anterior
    - totals: soma anual atual vs anterior
    - change_percent: variação % total
    """
    _ck = f"sales_yoy:{tenant_id}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    today = today_brazil()
    current_year = today.year
    prev_year = current_year - 1

    # Buscar vendas mensais do ano atual (até o mês atual)
    current_year_start = date(current_year, 1, 1)
    current_year_end = today
    prev_year_start = date(prev_year, 1, 1)
    prev_year_end = date(prev_year, today.month, min(today.day, 28) if today.month == 2 else today.day)

    # Conta única (app/services/money_ledger.py): antes somava venda cancelada
    from app.services.money_ledger import period_totals

    def by_month(led):
        monthly = {}
        for day, d in led.days.items():
            m = monthly.setdefault(day.month, {"total": 0.0, "cmv": 0.0})
            m["total"] += float(d.revenue)
            m["cmv"] += float(d.cost)
        return monthly

    current_monthly = by_month(await period_totals(db, tenant_id, current_year_start, current_year_end))
    prev_monthly = by_month(await period_totals(db, tenant_id, prev_year_start, prev_year_end))

    month_names = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun",
                   "Jul", "Ago", "Set", "Out", "Nov", "Dez"]

    months = []
    for m in range(1, today.month + 1):
        curr = current_monthly.get(m, {"total": 0.0, "cmv": 0.0})
        prev = prev_monthly.get(m, {"total": 0.0, "cmv": 0.0})
        curr_total, curr_profit = curr["total"], curr["total"] - curr["cmv"]
        prev_total, prev_profit = prev["total"], prev["total"] - prev["cmv"]

        change = pct_change(curr_total, prev_total, 1)

        months.append({
            "month": m,
            "month_name": month_names[m - 1],
            "current_total": round(curr_total, 2),
            "current_profit": round(curr_profit, 2),
            "prev_total": round(prev_total, 2),
            "prev_profit": round(prev_profit, 2),
            "change_percent": change,
        })

    curr_year_total = sum(d["current_total"] for d in months)
    prev_year_total = sum(d["prev_total"] for d in months)
    curr_year_profit = sum(d["current_profit"] for d in months)
    prev_year_profit = sum(d["prev_profit"] for d in months)

    total_change = pct_change(curr_year_total, prev_year_total, 1)

    _result = {
        "months": months,
        "totals": {
            "current_year": current_year,
            "prev_year": prev_year,
            "current_total": round(curr_year_total, 2),
            "current_profit": round(curr_year_profit, 2),
            "prev_total": round(prev_year_total, 2),
            "prev_profit": round(prev_year_profit, 2),
            "total_change_percent": total_change,
        },
    }
    _cache_set(_ck, _result)
    return _result


@router.get("/purchases", response_model=Dict[str, Any])
async def get_period_purchases(
    period: Optional[PeriodFilter] = Query(
        default=PeriodFilter.THIS_MONTH,
        description="Filtro de periodo predefinido"
    ),
    start_date: Optional[date] = Query(default=None, description="Só com period=custom: primeira data (AAAA-MM-DD)"),
    end_date: Optional[date] = Query(default=None, description="Só com period=custom: última data (AAAA-MM-DD)"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """
    Retorna estatisticas de compras/entradas de estoque do periodo.

    **Metricas:**
    - total_invested: valor total investido em compras
    - entries_count: quantidade de entradas
    - items_count: quantidade de itens/produtos comprados
    - by_type: distribuicao por tipo de entrada (online, local)
    - comparison: comparacao com periodo anterior
    """
    start_date, end_date = get_period_dates(period, start_date, end_date)
    _ck = f"purchases:{tenant_id}:{period}:{start_date}:{end_date}"
    if (_cv := _cache_get(_ck)) is not None:
        return _cv

    prev_start, prev_end = get_previous_period_dates(start_date, end_date)

    # Compras do periodo atual. Peça que o fornecedor mandou em troca (EntryType.RETURN) já foi paga na compra original
    _extra = _entry_extra_costs_subquery()
    purchases_query = select(
        func.coalesce(func.sum(StockEntry.total_cost + func.coalesce(_extra.c.extra, 0)), 0).label("total_invested"),
        func.count(StockEntry.id).label("entries_count"),
    ).outerjoin(_extra, _extra.c.entry_id == StockEntry.id).where(
        StockEntry.tenant_id == tenant_id,
        StockEntry.entry_date >= start_date,
        StockEntry.entry_date <= end_date,
        StockEntry.is_active == True,
        StockEntry.entry_type != EntryType.RETURN,
    )

    result = await db.execute(purchases_query)
    stats = result.first()
    total_invested = float(stats.total_invested) if stats.total_invested else 0.0
    entries_count = int(stats.entries_count) if stats.entries_count else 0

    # Quantidade de itens comprados no periodo
    items_query = select(
        func.coalesce(func.sum(EntryItem.quantity_received), 0).label("items_count"),
    ).join(StockEntry, EntryItem.entry_id == StockEntry.id).where(
        StockEntry.tenant_id == tenant_id,
        StockEntry.entry_date >= start_date,
        StockEntry.entry_date <= end_date,
        StockEntry.is_active == True,
        StockEntry.entry_type != EntryType.RETURN,
        EntryItem.is_active == True,
    )

    result = await db.execute(items_query)
    items_count = int(result.scalar() or 0)

    # Distribuicao por tipo de entrada
    by_type_query = select(
        StockEntry.entry_type,
        func.coalesce(func.sum(StockEntry.total_cost + func.coalesce(_extra.c.extra, 0)), 0).label("total"),
        func.count(StockEntry.id).label("count"),
    ).outerjoin(_extra, _extra.c.entry_id == StockEntry.id).where(
        StockEntry.tenant_id == tenant_id,
        StockEntry.entry_date >= start_date,
        StockEntry.entry_date <= end_date,
        StockEntry.is_active == True,
        StockEntry.entry_type != EntryType.RETURN,
    ).group_by(StockEntry.entry_type)

    result = await db.execute(by_type_query)
    by_type_rows = result.fetchall()

    by_type = {}
    for row in by_type_rows:
        entry_type = row.entry_type.value if hasattr(row.entry_type, 'value') else str(row.entry_type)
        by_type[entry_type] = {
            "total": float(row.total or 0),
            "count": int(row.count or 0),
        }

    # Compras do periodo anterior (para comparacao)
    prev_purchases_query = select(
        func.coalesce(func.sum(StockEntry.total_cost + func.coalesce(_extra.c.extra, 0)), 0).label("total_invested"),
        func.count(StockEntry.id).label("entries_count"),
    ).outerjoin(_extra, _extra.c.entry_id == StockEntry.id).where(
        StockEntry.tenant_id == tenant_id,
        StockEntry.entry_date >= prev_start,
        StockEntry.entry_date <= prev_end,
        StockEntry.is_active == True,
        StockEntry.entry_type != EntryType.RETURN,
    )

    result = await db.execute(prev_purchases_query)
    prev_stats = result.first()
    prev_total = float(prev_stats.total_invested) if prev_stats.total_invested else 0.0
    prev_count = int(prev_stats.entries_count) if prev_stats.entries_count else 0

    # Calcular variacoes
    total_change = pct_change(total_invested, prev_total)
    count_change = pct_change(entries_count, prev_count)

    # Labels para tipo de entrada
    type_labels = {
        "online": "Online",
        "local": "Local",
        "initial": "Estoque Inicial",
        "adjustment": "Ajuste",
        "return": "Devolucao",
        "donation": "Doacao",
    }

    # Labels para periodo
    period_labels = {
        PeriodFilter.TODAY: "Hoje",
        PeriodFilter.YESTERDAY: "Ontem",
        PeriodFilter.LAST_7_DAYS: "Ultimos 7 dias",
        PeriodFilter.LAST_15_DAYS: "Ultimos 15 dias",
        PeriodFilter.THIS_MONTH: "Este Mes",
        PeriodFilter.LAST_30_DAYS: "Ultimos 30 dias",
        PeriodFilter.LAST_2_MONTHS: "Ultimos 2 meses",
        PeriodFilter.LAST_3_MONTHS: "Ultimos 3 meses",
        PeriodFilter.LAST_6_MONTHS: "Ultimos 6 meses",
        PeriodFilter.THIS_YEAR: "Este Ano",
        PeriodFilter.CUSTOM: custom_period_label(start_date, end_date),
    }

    _result = {
        # Dados do periodo atual
        "total_invested": total_invested,
        "entries_count": entries_count,
        "items_count": items_count,
        "average_per_entry": round(total_invested / entries_count, 2) if entries_count > 0 else 0.0,

        # Distribuicao por tipo
        "by_type": by_type,
        "type_labels": type_labels,

        # Comparacao com periodo anterior
        "comparison": {
            "prev_total": prev_total,
            "prev_count": prev_count,
            "total_change_percent": total_change,
            "count_change_percent": count_change,
        },

        # Metadados do periodo
        "period": {
            "filter": period.value,
            "label": period_labels.get(period, "Periodo"),
            "from": str(start_date),
            "to": str(end_date),
        },
    }
    _cache_set(_ck, _result)
    return _result
