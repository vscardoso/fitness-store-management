"""Relatório de vendas em planilha (.xlsx): uma linha por venda, as devoluções do período e o resumo que fecha com a tela.

As contas vêm de `money_ledger.period_totals`, a mesma fonte do relatório na tela: a soma da aba Vendas menos a da aba Devoluções é a
Receita. Venda cancelada fica de fora. Tudo do mais novo para o mais antigo."""
import io
from datetime import date
from decimal import Decimal
from typing import Any, Iterable, List, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.timezone import get_period_range_utc, to_brazil_tz
from app.models.customer import Customer
from app.models.sale import Payment, Sale, SaleItem, SaleStatus
from app.models.sale_return import ReturnItem, SaleReturn
from app.models.user import User
from app.services.money_ledger import EXCHANGE_CREDIT, period_totals, return_day_col
from app.services.sales_report_pdf_service import PAYMENTS, brl

MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_CHUNK = 1000
_MONEY, _WHEN = '"R$" #,##0.00', "dd/mm/yyyy hh:mm"


def _enum(v: Any) -> str:
    return str(getattr(v, "value", v) or "")


def _d(v: Any) -> Decimal:
    return Decimal(str(v or 0))


async def _in_chunks(db: AsyncSession, ids: List[int], build) -> list:
    out: list = []
    for i in range(0, len(ids), _CHUNK):
        out.extend((await db.execute(build(ids[i:i + _CHUNK]))).all())
    return out


def _payment_text(sale, paid: dict, is_exchange: bool) -> str:
    """ "PIX" quando foi um meio só; "Dinheiro R$ 50,00 + PIX R$ 30,00" quando foram vários."""
    parts = dict(paid)
    if not parts and not is_exchange:
        parts = {_enum(sale.payment_method): _d(sale.total_amount)}
    if is_exchange:
        credit = _d(sale.total_amount) - sum(parts.values(), Decimal("0"))
        if credit > 0:
            parts[EXCHANGE_CREDIT] = credit
    names = [(PAYMENTS.get(k, k or "Outro"), v) for k, v in sorted(parts.items(), key=lambda kv: -kv[1])]
    return names[0][0] if len(names) == 1 else " + ".join(f"{n} {brl(v)}" for n, v in names)


async def sales_report_rows(db: AsyncSession, tenant_id: int, d0: date, d1: date, seller_id: Optional[int] = None) -> dict:
    """As linhas da planilha, ainda como dados (o teste refaz a conta em cima delas)."""
    totals = await period_totals(db, tenant_id, d0, d1, seller_id=seller_id)
    ids = list(totals.sale_ids)
    exchange_ids = {i for (i,) in (await db.execute(select(SaleReturn.exchange_sale_id).where(
        SaleReturn.tenant_id == tenant_id, SaleReturn.exchange_sale_id.is_not(None), SaleReturn.is_active == True))).all()}  # noqa: E712

    sales = await _in_chunks(db, ids, lambda part: (
        select(Sale.id, Sale.sale_number, Sale.created_at, Sale.total_amount, Sale.discount_amount, Sale.payment_method,
               Customer.full_name.label("customer"), User.full_name.label("seller"))
        .outerjoin(Customer, Customer.id == Sale.customer_id).outerjoin(User, User.id == Sale.seller_id).where(Sale.id.in_(part))))
    items = {sid: (int(q or 0), _d(disc)) for sid, q, disc in await _in_chunks(db, ids, lambda part: (
        select(SaleItem.sale_id, func.sum(SaleItem.quantity), func.sum(SaleItem.discount_amount))
        .where(SaleItem.sale_id.in_(part), SaleItem.is_active == True).group_by(SaleItem.sale_id)))}  # noqa: E712
    paid: dict = {}
    for sid, method, amount in await _in_chunks(db, ids, lambda part: (
            select(Payment.sale_id, Payment.payment_method, func.sum(Payment.amount))
            .where(Payment.sale_id.in_(part), Payment.is_active == True, Payment.status == "confirmed")  # noqa: E712
            .group_by(Payment.sale_id, Payment.payment_method))):
        paid.setdefault(sid, {})[_enum(method) or "outro"] = _d(amount)

    sale_rows = []
    for s in sorted(sales, key=lambda x: (x.created_at, x.id), reverse=True):
        pieces, item_discount = items.get(s.id, (0, Decimal("0")))
        discount, total = _d(s.discount_amount) + item_discount, _d(s.total_amount)
        sale_rows.append({
            "when": to_brazil_tz(s.created_at).replace(tzinfo=None), "number": s.sale_number, "kind": "Troca" if s.id in exchange_ids else "Venda",
            "customer": s.customer or "Sem cadastro", "seller": s.seller or "", "pieces": pieces,
            "payment": _payment_text(s, paid.get(s.id, {}), s.id in exchange_ids),
            "before": total + discount, "discount": discount, "total": total,
        })

    s_utc, e_utc = get_period_range_utc(d0, d1)
    conds = [SaleReturn.tenant_id == tenant_id, SaleReturn.is_active == True, SaleReturn.status == "completed",  # noqa: E712
             Sale.status != SaleStatus.CANCELLED, return_day_col() >= s_utc, return_day_col() <= e_utc]
    if seller_id:
        conds.append(Sale.seller_id == seller_id)
    returns = (await db.execute(
        select(SaleReturn.id, return_day_col().label("when"), Sale.sale_number, Customer.full_name.label("customer"),
               SaleReturn.exchange_sale_id, SaleReturn.total_refund, SaleReturn.reason)
        .join(Sale, Sale.id == SaleReturn.sale_id).outerjoin(Customer, Customer.id == Sale.customer_id).where(*conds))).all()
    back = {rid: int(q or 0) for rid, q in await _in_chunks(db, [r.id for r in returns], lambda part: (
        select(ReturnItem.return_id, func.sum(ReturnItem.quantity_returned))
        .where(ReturnItem.return_id.in_(part), ReturnItem.is_active == True).group_by(ReturnItem.return_id)))}  # noqa: E712
    return_rows = [{
        "when": to_brazil_tz(r.when).replace(tzinfo=None), "number": r.sale_number, "kind": "Troca" if r.exchange_sale_id else "Devolução",
        "customer": r.customer or "Sem cadastro", "pieces": back.get(r.id, 0), "reason": r.reason or "", "total": _d(r.total_refund),
    } for r in sorted(returns, key=lambda x: (x.when, x.id), reverse=True)]
    return {"start": d0, "end": d1, "sales": sale_rows, "returns": return_rows, "totals": totals}


def _sheet(wb, title: str, header: List[str], widths: Iterable[int], rows: List[list], formats: dict, total: Optional[list]) -> None:
    from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    ws = wb.create_sheet(title)
    for r, values in enumerate([header, *rows, *([total] if total else [])], start=1):
        last = bool(total) and r == len(rows) + 2
        for c, value in enumerate(values, start=1):
            cell = ws.cell(row=r, column=c)
            if isinstance(value, str):
                cell.value = ILLEGAL_CHARACTERS_RE.sub("", value)
                cell.data_type = "s"             # texto é texto: nome começando com "=" não vira fórmula no Excel de quem abrir
            else:
                cell.value = value
            if r == 1:
                cell.font = Font(bold=True)
                cell.fill = PatternFill("solid", fgColor="E5E7EB")
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            else:
                if value is not None and c in formats and not isinstance(value, str):
                    cell.number_format = formats[c]
                cell.alignment = Alignment(vertical="center", wrap_text=isinstance(value, str))
                if last:
                    cell.font = Font(bold=True)
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "A2"
    if rows and total:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(header))}{len(rows) + 1}"


def build_sales_report_xlsx(data: dict) -> bytes:
    from openpyxl import Workbook

    wb = Workbook()
    wb.remove(wb.active)
    sales, returns, t = data["sales"], data["returns"], data["totals"]
    zero = Decimal("0")
    _sheet(wb, "Vendas", ["Dia e hora", "Nº da venda", "Tipo", "Cliente", "Quem vendeu", "Peças", "Forma de pagamento",
                          "Valor antes do desconto", "Desconto", "Total da venda"],
           (17, 22, 10, 28, 22, 8, 34, 16, 13, 15),
           [[s["when"], s["number"], s["kind"], s["customer"], s["seller"], s["pieces"], s["payment"], s["before"], s["discount"], s["total"]]
            for s in sales],
           {1: _WHEN, 8: _MONEY, 9: _MONEY, 10: _MONEY},
           ["Soma", None, None, None, None, sum(s["pieces"] for s in sales), None, sum((s["before"] for s in sales), zero),
            sum((s["discount"] for s in sales), zero), sum((s["total"] for s in sales), zero)])
    _sheet(wb, "Devoluções", ["Dia e hora", "Nº da venda", "Tipo", "Cliente", "Peças que voltaram", "Motivo", "Valor devolvido"],
           (17, 22, 12, 28, 12, 34, 15),
           [[r["when"], r["number"], r["kind"], r["customer"], r["pieces"], r["reason"], r["total"]] for r in returns],
           {1: _WHEN, 7: _MONEY},
           ["Soma", None, None, None, sum(r["pieces"] for r in returns), None, sum((r["total"] for r in returns), zero)])
    period = data["start"].strftime("%d/%m/%Y") if data["start"] == data["end"] else f"{data['start']:%d/%m/%Y} a {data['end']:%d/%m/%Y}"
    _sheet(wb, "Resumo", ["O que é", "Valor"], (44, 26), [
        ["Período", period],
        ["Vendas feitas (trocas não contam)", t.sales_count],
        ["Total das vendas e trocas", t.gross_sales],
        ["Devoluções e trocas (o que voltou)", -t.refunds if t.refunds else zero],
        ["Receita (vendas menos o que voltou)", t.revenue],
        ["Custo das peças vendidas", -t.cost if t.cost else zero],
        ["Lucro das vendas (receita menos custo)", t.profit],
    ], {}, None)
    ws = wb["Resumo"]
    for row in range(4, 9):
        ws.cell(row=row, column=2).number_format = _MONEY + ';[Red]-"R$" #,##0.00'
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
