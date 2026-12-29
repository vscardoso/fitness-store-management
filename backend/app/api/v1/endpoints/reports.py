"""
Endpoints de relatórios.
"""
from app.core.timezone import br_day_end_utc, br_day_start_utc
from datetime import datetime, timedelta, date
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc, func, and_
from zoneinfo import ZoneInfo

from app.core.database import get_db
from app.api.deps import get_current_active_user, get_current_tenant_id, require_role
from app.models.user import UserRole
from app.models.user import User
from app.models.sale import Sale
from app.models.stock_entry import StockEntry
from app.models.conditional_shipment import ConditionalShipment
from app.models.customer import Customer
from app.services.report_service import ReportService
from app.core.timezone import to_brazil_tz
from app.schemas.report import (
    SalesReportResponse,
    CashFlowReportResponse,
    CustomersReportResponse,
)

router = APIRouter(prefix="/reports", tags=["Relatórios"])


def _enum_key(v) -> str:
    """Status/tipo vem como Enum ("completed") ou texto: vira a chave em maiúsculas dos rótulos ("COMPLETED")."""
    return str(getattr(v, "value", v)).upper()


@router.get(
    "/stock-check",
    summary="Conferência de estoque",
    description="Lista cada variação com a quantidade do sistema (sem custo nem preço), para conferir com a contagem física.",
)
async def get_stock_check_report(
    category_id: int | None = Query(None, description="Só uma categoria"),
    only_in_stock: bool = Query(False, description="Só variações com estoque no sistema"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    import json
    from fastapi.responses import Response
    from app.services.stock_check_service import StockCheckService
    data = await StockCheckService(db).report(tenant_id=tenant_id, category_id=category_id, only_in_stock=only_in_stock)
    # com dezenas de milhares de linhas o jsonable_encoder do FastAPI levava mais tempo que a consulta: serializa direto
    return Response(content=json.dumps(data, ensure_ascii=False, separators=(",", ":")), media_type="application/json")


class StockWriteoffLine(BaseModel):
    variant_id: int
    quantity: int = Field(..., gt=0, le=100000)
    delete_variation: bool = Field(False, description="Cadastro errado: exclui também a variação. Só se a baixa zera o estoque e ela nunca vendeu.")


class StockWriteoffRequest(BaseModel):
    reason: str = Field(..., description="perda, avaria, furto ou ajuste")
    note: str | None = Field(None, max_length=300)
    items: list[StockWriteoffLine] = Field(..., min_length=1, max_length=500)


@router.post(
    "/stock-check/writeoff",
    summary="Dar baixa no estoque pela conferência",
    description="Admin. Só funciona se a loja ligou a opção. Tudo ou nada; registra movimento com o motivo.",
)
async def stock_check_writeoff(
    body: StockWriteoffRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from app.services.stock_writeoff_service import StockWriteoffService, WriteoffDisabled, WriteoffError
    try:
        return await StockWriteoffService(db).apply(
            tenant_id=tenant_id, user_id=current_user.id, reason=body.reason, note=body.note,
            lines=[l.model_dump() for l in body.items],
        )
    except WriteoffDisabled as e:
        raise HTTPException(status_code=403, detail=str(e))
    except WriteoffError as e:
        raise HTTPException(status_code=400, detail=str(e))


def _custom_range(start_date: str | None, end_date: str | None):
    """Período escolhido (de, até): as duas datas juntas, a inicial não depois da final, no máximo 1 ano. A final no futuro vira hoje."""
    if not start_date and not end_date:
        return None
    from datetime import date as _date, timedelta as _td
    from app.core.timezone import today_brazil
    if not (start_date and end_date):
        raise HTTPException(status_code=400, detail="Informe a data inicial e a data final.")
    try:
        s, e = _date.fromisoformat(start_date[:10]), _date.fromisoformat(end_date[:10])
    except ValueError:
        raise HTTPException(status_code=400, detail="Data inválida (use AAAA-MM-DD).")
    if s > e:
        raise HTTPException(status_code=400, detail="A data inicial vem depois da data final.")
    e = min(e, today_brazil())
    if s > e:
        raise HTTPException(status_code=400, detail="A data inicial está no futuro.")
    if (e - s).days > 366:
        raise HTTPException(status_code=400, detail="Escolha no máximo 1 ano por vez.")
    return s, e


@router.get(
    "/sales",
    response_model=SalesReportResponse,
    summary="Relatório de vendas",
    description="Relatório completo de vendas com métricas, lucro, breakdown de pagamentos e top produtos"
)
async def get_sales_report(
    period: str = Query("this_month", description="Período: today, yesterday, last_7_days, last_15_days, this_month, last_30_days, last_2_months, last_3_months, last_6_months, this_year"),
    seller_id: int | None = Query(None, description="Filtrar por vendedor (opcional)"),
    start_date: str | None = Query(None, description="Período escolhido: data inicial AAAA-MM-DD (use junto com end_date)"),
    end_date: str | None = Query(None, description="Período escolhido: data final AAAA-MM-DD"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Relatório de vendas por período.

    Retorna:
    - Total de vendas
    - Quantidade de vendas
    - Ticket médio
    - CMV total (FIFO)
    - Lucro total
    - Margem de lucro
    - Breakdown por forma de pagamento
    - Top 10 produtos vendidos
    """
    service = ReportService()

    # Se for vendedor, forçar filtro por seller_id
    if current_user.role.value == "SELLER":
        seller_id = current_user.id

    custom = _custom_range(start_date, end_date)
    return await service.get_sales_report(
        db=db,
        tenant_id=tenant_id,
        period="custom" if custom else period,
        seller_id=seller_id,
        custom_range=custom,
    )


@router.get(
    "/sales/category",
    summary="Modelos vendidos numa categoria",
    description="Detalha uma linha de 'Vendas por categoria': quais modelos, cores e tamanhos saíram e quantas peças, líquidas do que voltou.",
)
async def get_sales_category_items(
    category: str = Query(..., min_length=1, max_length=120, description="Nome da categoria, como aparece em 'Vendas por categoria'"),
    period: str = Query("this_month", description="Mesmo período do relatório de vendas"),
    seller_id: int | None = Query(None, description="Filtrar por vendedor (opcional)"),
    start_date: str | None = Query(None, description="Período escolhido: data inicial AAAA-MM-DD (use junto com end_date)"),
    end_date: str | None = Query(None, description="Período escolhido: data final AAAA-MM-DD"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    if current_user.role.value == "SELLER":
        seller_id = current_user.id
    custom = _custom_range(start_date, end_date)
    return await ReportService().get_category_items(
        db=db, tenant_id=tenant_id, category=category.strip(), period="custom" if custom else period,
        seller_id=seller_id, custom_range=custom)


@router.get(
    "/sales/pdf",
    summary="Relatório de vendas em PDF",
    description="Mesmo conteúdo do relatório de vendas, em PDF gerado no servidor (usado pelo app web, que não tem arquivo local).",
)
async def get_sales_report_pdf(
    period: str = Query("this_month", description="Período: today, yesterday, last_7_days, last_15_days, this_month, last_30_days, last_2_months, last_3_months, last_6_months, this_year"),
    seller_id: int | None = Query(None, description="Filtrar por vendedor (opcional)"),
    link: bool = Query(False, description="true = devolve o link https do PDF em vez do arquivo"),
    start_date: str | None = Query(None, description="Período escolhido: data inicial AAAA-MM-DD (use junto com end_date)"),
    end_date: str | None = Query(None, description="Período escolhido: data final AAAA-MM-DD"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from app.services.pdf_delivery import pdf_response
    from app.services.sales_report_pdf_service import build_sales_report_pdf

    if current_user.role.value == "SELLER":
        seller_id = current_user.id
    custom = _custom_range(start_date, end_date)
    report = await ReportService().get_sales_report(db=db, tenant_id=tenant_id, period="custom" if custom else period,
                                                    seller_id=seller_id, custom_range=custom)
    name = f"relatorio-vendas-{custom[0].isoformat()}-a-{custom[1].isoformat()}.pdf" if custom else f"relatorio-vendas-{period}.pdf"
    return pdf_response(build_sales_report_pdf(report), name, link=link, tenant_id=tenant_id, no_store=True)


@router.get(
    "/sales/xlsx",
    summary="Relatório de vendas em planilha (Excel)",
    description="Uma linha por venda, as devoluções do período e o resumo. Mesmos números do relatório de vendas na tela.",
)
async def get_sales_report_xlsx(
    period: str = Query("this_month", description="Mesmo período do relatório de vendas"),
    seller_id: int | None = Query(None, description="Filtrar por vendedor (opcional)"),
    start_date: str | None = Query(None, description="Período escolhido: data inicial AAAA-MM-DD (use junto com end_date)"),
    end_date: str | None = Query(None, description="Período escolhido: data final AAAA-MM-DD"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from fastapi import Response
    from app.services.sales_report_xlsx_service import MIME, build_sales_report_xlsx, sales_report_rows

    if current_user.role.value == "SELLER":
        seller_id = current_user.id
    custom = _custom_range(start_date, end_date)
    d0, d1 = custom or tuple(d.date() for d in ReportService._get_period_dates(period))
    data = await sales_report_rows(db, tenant_id, d0, d1, seller_id=seller_id)
    name = f"vendas-{d0.isoformat()}.xlsx" if d0 == d1 else f"vendas-{d0.isoformat()}-a-{d1.isoformat()}.xlsx"
    return Response(content=build_sales_report_xlsx(data), media_type=MIME, headers={
        "Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})


async def _monthly_data(db: AsyncSession, tenant_id: int, user: User, year: int | None, month: int | None):
    from app.core.timezone import today_brazil
    from app.services.monthly_report_service import MonthlyReportError, MonthlyReportService

    today = today_brazil()
    try:
        return await MonthlyReportService(db).build(tenant_id, year or today.year, month or today.month, user)
    except MonthlyReportError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get(
    "/monthly",
    summary="Relatório mensal da loja (financeiro e analítico)",
    description="Resultado do mês contra o mês anterior, vendas, dinheiro nas contas, crediário, contas a pagar, estoque e pontos de atenção.",
)
async def get_monthly_report(
    year: int | None = Query(None, description="Ano (padrão: o atual)"),
    month: int | None = Query(None, ge=1, le=12, description="Mês de 1 a 12 (padrão: o atual)"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    return await _monthly_data(db, tenant_id, current_user, year, month)


@router.get(
    "/monthly/pdf",
    summary="Relatório mensal da loja em PDF",
)
async def get_monthly_report_pdf(
    year: int | None = Query(None),
    month: int | None = Query(None, ge=1, le=12),
    link: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from app.models.store import Store
    from app.services.monthly_report_pdf_service import build_monthly_report_pdf
    from app.services.pdf_delivery import pdf_response

    data = await _monthly_data(db, tenant_id, current_user, year, month)
    store = await db.get(Store, tenant_id)
    return pdf_response(build_monthly_report_pdf(data, getattr(store, "name", "") or ""),
                        f"relatorio-mensal-{data['year']}-{data['month']:02d}.pdf", link=link, tenant_id=tenant_id, no_store=True)


@router.get(
    "/stock-chain/pdf",
    summary="Estoque atual em PDF (entrada, fornecedor e produto)",
    description="Cada lote com peças restantes, agrupado por entrada (ordem do FIFO), com fornecedor, produto, cor, tamanho, código e custo.",
)
async def get_stock_chain_pdf(
    supplier_id: int | None = Query(None, description="Só um fornecedor (opcional)"),
    link: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from sqlalchemy import select as _select
    from app.services.pdf_delivery import pdf_response
    from app.models.store import Store
    from app.services.stock_chain_pdf_service import build_stock_chain_pdf, load_stock_chain

    entries = await load_stock_chain(db, tenant_id, supplier_id=supplier_id)
    store_name = (await db.execute(_select(Store.name).where(Store.id == tenant_id))).scalar() or ""
    return pdf_response(build_stock_chain_pdf(entries, store_name=store_name), "estoque-atual.pdf", link=link, tenant_id=tenant_id, no_store=True)


@router.get(
    "/cash-flow",
    response_model=CashFlowReportResponse,
    summary="Relatório de fluxo de caixa",
    description="Total de vendas por forma de pagamento no período"
)
async def get_cash_flow_report(
    period: str = Query("this_month", description="Período"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Relatório de fluxo de caixa (vendas por forma de pagamento).

    Retorna:
    - Total geral
    - Breakdown por payment_method (PIX, cartão, dinheiro, etc.)
    - Percentual de cada método
    """
    service = ReportService()

    return await service.get_cash_flow_report(
        db=db,
        tenant_id=tenant_id,
        period=period,
    )


@router.get(
    "/customers",
    response_model=CustomersReportResponse,
    summary="Relatório de clientes",
    description="Top clientes compradores e métricas de ticket médio"
)
async def get_customers_report(
    period: str = Query("this_month", description="Período"),
    limit: int = Query(10, ge=1, le=50, description="Quantidade de top clientes"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Relatório de clientes (top compradores).

    Retorna:
    - Total de clientes que compraram no período
    - Top N clientes por volume de compras
    - Ticket médio geral
    """
    service = ReportService()

    return await service.get_customers_report(
        db=db,
        tenant_id=tenant_id,
        period=period,
        limit=limit,
    )


@router.get(
    "/history",
    summary="Histórico unificado",
    description="Timeline com vendas, entradas de estoque e condicionais"
)
async def get_history(
    period: str = Query(
        "last_30_days",
        description="Período: today, last_7_days, last_30_days, last_3_months, this_year"
    ),
    event_type: Optional[str] = Query(
        None,
        description="Filtrar por tipo: sale, entry, conditional (null = todos)"
    ),
    limit: int = Query(50, ge=1, le=200, description="Quantidade de registros"),
    offset: int = Query(0, ge=0, description="Offset para paginação"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Histórico unificado de atividades da loja.

    Retorna uma timeline com:
    - Vendas realizadas
    - Entradas de estoque
    - Envios condicionais

    Ordenado por data mais recente primeiro.
    """
    tz = ZoneInfo("America/Sao_Paulo")
    today = datetime.now(tz).date()

    # Calcular período
    if period == "today":
        start_date = today
    elif period == "last_7_days":
        start_date = today - timedelta(days=6)      # 7 dias corridos contando hoje, como nos outros relatórios
    elif period == "last_30_days":
        start_date = today - timedelta(days=30)
    elif period == "last_3_months":
        start_date = today - timedelta(days=90)
    elif period == "this_year":
        start_date = today.replace(month=1, day=1)
    else:
        start_date = today - timedelta(days=30)

    end_date = today
    events = []

    try:
        # 1. Buscar VENDAS
        if event_type is None or event_type == "sale":
            sale_conditions = [
                Sale.is_active == True,
                Sale.created_at >= br_day_start_utc(start_date),
                Sale.created_at < br_day_end_utc(end_date),
            ]
            if tenant_id:
                sale_conditions.append(Sale.tenant_id == tenant_id)

            sales_query = (
                select(
                    Sale.id,
                    Sale.sale_number,
                    Sale.total_amount,
                    Sale.status,
                    Sale.customer_id,
                    Sale.created_at,
                    Customer.full_name.label('customer_name'),
                )
                .outerjoin(Customer, Sale.customer_id == Customer.id)
                .where(and_(*sale_conditions))
                .order_by(desc(Sale.created_at))
            )

            result = await db.execute(sales_query)
            sales = result.all()

            status_labels = {
                "COMPLETED": "Concluída",
                "PENDING": "Pendente",
                "CANCELLED": "Cancelada",
                "REFUNDED": "Devolvida",
                "PARTIALLY_REFUNDED": "Devolvida em parte",
            }
            for sale in sales:
                status = _enum_key(sale.status)
                when = to_brazil_tz(sale.created_at)
                events.append({
                    "id": f"sale_{sale.id}",
                    "type": "sale",
                    "type_label": "Venda",
                    "icon": "cart",
                    "color": "#10B981" if status == "COMPLETED" else "#F59E0B",
                    "title": f"Venda #{sale.sale_number}",
                    "subtitle": sale.customer_name or "Cliente não identificado",
                    "value": float(sale.total_amount),
                    "status": status_labels.get(status, status),
                    "timestamp": when.isoformat(),
                    "date": when.strftime("%d/%m/%Y"),
                    "time": when.strftime("%H:%M"),
                    "link_id": sale.id,
                    "link_type": "sale",
                })

        # 2. Buscar ENTRADAS DE ESTOQUE
        if event_type is None or event_type == "entry":
            entry_conditions = [
                StockEntry.is_active == True,
                func.date(StockEntry.entry_date) >= start_date,
                func.date(StockEntry.entry_date) <= end_date,
            ]
            if tenant_id:
                entry_conditions.append(StockEntry.tenant_id == tenant_id)

            entries_query = (
                select(StockEntry)
                .where(and_(*entry_conditions))
                .order_by(desc(StockEntry.entry_date))
            )

            result = await db.execute(entries_query)
            entries = result.scalars().all()

            entry_type_labels = {
                "TRIP": "Viagem",
                "ONLINE": "Online",
                "LOCAL": "Local",
                "INITIAL_INVENTORY": "Inventário Inicial",
                "ADJUSTMENT": "Ajuste",
                "RETURN": "Devolução",
                "DONATION": "Doação",
            }

            for entry in entries:
                events.append({
                    "id": f"entry_{entry.id}",
                    "type": "entry",
                    "type_label": "Entrada",
                    "icon": "cube",
                    "color": "#3B82F6",
                    "title": f"Entrada #{entry.entry_code}",
                    "subtitle": entry_type_labels.get(_enum_key(entry.entry_type), _enum_key(entry.entry_type)) + (f" - {entry.supplier_name}" if entry.supplier_name else ""),
                    "value": float(entry.total_cost) if entry.total_cost else 0,
                    "status": entry_type_labels.get(_enum_key(entry.entry_type), _enum_key(entry.entry_type)),
                    "timestamp": entry.entry_date.isoformat() if entry.entry_date else entry.created_at.isoformat(),
                    "date": entry.entry_date.strftime("%d/%m/%Y") if entry.entry_date else entry.created_at.strftime("%d/%m/%Y"),
                    "time": to_brazil_tz(entry.created_at).strftime("%H:%M"),
                    "link_id": entry.id,
                    "link_type": "entry",
                })

        # 3. Buscar CONDICIONAIS
        if event_type is None or event_type == "conditional":
            cond_conditions = [
                ConditionalShipment.is_active == True,
                ConditionalShipment.created_at >= br_day_start_utc(start_date),
                ConditionalShipment.created_at < br_day_end_utc(end_date),
            ]
            if tenant_id:
                cond_conditions.append(ConditionalShipment.tenant_id == tenant_id)

            conditionals_query = (
                select(
                    ConditionalShipment.id,
                    ConditionalShipment.status,
                    ConditionalShipment.customer_id,
                    ConditionalShipment.created_at,
                    ConditionalShipment.sent_at,
                    ConditionalShipment.deadline,
                    Customer.full_name.label('customer_name'),
                )
                .outerjoin(Customer, ConditionalShipment.customer_id == Customer.id)
                .where(and_(*cond_conditions))
                .order_by(desc(ConditionalShipment.created_at))
            )

            result = await db.execute(conditionals_query)
            conditionals = result.all()

            cond_status_labels = {
                "PENDING": "Pendente",
                "SENT": "Enviado",
                "RETURNED_NO_SALE": "Devolvido",
                "COMPLETED_PARTIAL_SALE": "Parcial",
                "COMPLETED_FULL_SALE": "Vendido",
                "OVERDUE": "Atrasado",
                "CANCELLED": "Cancelado",
            }

            cond_colors = {
                "PENDING": "#F59E0B",
                "SENT": "#3B82F6",
                "RETURNED_NO_SALE": "#6B7280",
                "COMPLETED_PARTIAL_SALE": "#10B981",
                "COMPLETED_FULL_SALE": "#10B981",
                "OVERDUE": "#EF4444",
                "CANCELLED": "#6B7280",
            }

            for cond in conditionals:
                status = _enum_key(cond.status)
                when = to_brazil_tz(cond.created_at)
                events.append({
                    "id": f"conditional_{cond.id}",
                    "type": "conditional",
                    "type_label": "Condicional",
                    "icon": "airplane",
                    "color": cond_colors.get(status, "#6B7280"),
                    "title": f"Condicional #{cond.id}",
                    "subtitle": cond.customer_name or "Cliente",
                    "value": None,
                    "status": cond_status_labels.get(status, status),
                    "timestamp": when.isoformat(),
                    "date": when.strftime("%d/%m/%Y"),
                    "time": when.strftime("%H:%M"),
                    "link_id": cond.id,
                    "link_type": "conditional",
                })

        # Ordenar por timestamp decrescente
        events.sort(key=lambda x: x["timestamp"], reverse=True)

        # Aplicar paginação
        total_count = len(events)
        events = events[offset:offset + limit]

        # Resumo do período INTEIRO, seja qual for o filtro ou a página: a tela somava só os eventos que tinha recebido (no máximo
        # 100), contava venda cancelada e troca como venda e não descontava as devoluções. Dinheiro só do money_ledger.
        from app.services.money_ledger import period_totals
        totals = await period_totals(db, tenant_id, start_date, end_date)
        entries_count = (await db.execute(select(func.count(StockEntry.id)).where(
            StockEntry.is_active == True, StockEntry.tenant_id == tenant_id,  # noqa: E712
            func.date(StockEntry.entry_date) >= start_date, func.date(StockEntry.entry_date) <= end_date))).scalar_one()
        conditionals_count = (await db.execute(select(func.count(ConditionalShipment.id)).where(
            ConditionalShipment.is_active == True, ConditionalShipment.tenant_id == tenant_id,  # noqa: E712
            ConditionalShipment.created_at >= br_day_start_utc(start_date),
            ConditionalShipment.created_at < br_day_end_utc(end_date)))).scalar_one()

        # Agrupar por data para exibição
        grouped = {}
        for event in events:
            date_key = event["date"]
            if date_key not in grouped:
                grouped[date_key] = []
            grouped[date_key].append(event)

        # Converter para lista ordenada
        timeline = [
            {"date": date_key, "events": events_list}
            for date_key, events_list in grouped.items()
        ]

        return {
            "period": period,
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
            "total_count": total_count,
            "returned_count": len(events),
            "offset": offset,
            "limit": limit,
            "has_more": (offset + limit) < total_count,
            "summary": {
                "sales": totals.sales_count,
                "entries": entries_count,
                "conditionals": conditionals_count,
                "revenue": float(totals.revenue),      # vendas menos devoluções, o mesmo número do Relatório de vendas
                "refunds": float(totals.refunds),
            },
            "timeline": timeline,
            "events": events,  # Lista flat para facilidade
        }

    except Exception as e:
        import traceback
        print(f" Erro ao buscar histórico: {str(e)}")
        print(traceback.format_exc())
        from fastapi import HTTPException, status
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar histórico: {str(e)}"
        )
