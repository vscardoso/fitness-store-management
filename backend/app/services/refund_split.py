"""De que é feito o valor devolvido numa devolução ou troca: dinheiro de verdade, vale-compras e pontos.

Fonte única do caixa (gaveta), do Financeiro (contas) e da troca. Vale-compras e pontos não entraram em dinheiro, então nunca
saem em dinheiro; o que entrou em dinheiro, PIX ou cartão volta na mesma forma. O crediário se acerta nas parcelas
(`receivable_abated`) e o que já foi recebido dele volta em dinheiro.
"""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.sale import Payment, PaymentMethod

D0 = Decimal("0")
CENT = Decimal("0.01")
VOUCHER = PaymentMethod.VOUCHER.value
POINTS = PaymentMethod.LOYALTY_POINTS.value
CASH = PaymentMethod.CASH.value
NOT_MONEY = (VOUCHER, POINTS)


def _d(v: Any) -> Decimal:
    return Decimal(str(v or 0))


async def paid_by_method(db: AsyncSession, sale_id: int) -> Dict[str, Decimal]:
    """Quanto da venda foi pago em cada forma, sem o crediário."""
    rows = (await db.execute(
        select(Payment.payment_method, func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.sale_id == sale_id, Payment.status == "confirmed", Payment.is_active == True,  # noqa: E712
        ).group_by(Payment.payment_method))).all()
    parts = {getattr(m, "value", m): _d(a) for m, a in rows}
    parts.pop(PaymentMethod.ON_ACCOUNT.value, None)
    return {m: a for m, a in parts.items() if a > 0}


def refund_parts(paid: Dict[str, Decimal], sale_total: Any, refund: Any, abated: Any = 0) -> Dict[str, Decimal]:
    """{forma: valor} do que volta, já sem o que abateu as parcelas do crediário. A soma é sempre `refund - abated`.

    Vale e pontos voltam na proporção do que foi devolvido da venda; o resto se divide entre as formas de dinheiro de verdade.
    """
    back = max(D0, _d(refund) - _d(abated))
    if back <= 0:
        return {}
    total = _d(sale_total)
    ratio = min(Decimal("1"), _d(refund) / total) if total > 0 else Decimal("1")
    out: Dict[str, Decimal] = {}
    left = back
    for method in NOT_MONEY:
        part = min(left, (paid.get(method, D0) * ratio).quantize(CENT, rounding=ROUND_HALF_UP))
        if part > 0:
            out[method] = part
            left -= part
    if left <= 0:
        return out
    money = {m: a for m, a in paid.items() if m not in NOT_MONEY}
    base = sum(money.values(), D0)
    if base <= 0:
        # venda toda no crediário já recebida em parte: devolve em dinheiro. Um centavo de arredondamento do vale não abre a gaveta
        if out and left <= CENT:
            last = next(reversed(out))
            out[last] += left
        else:
            out[CASH] = left
        return out
    for m, a in money.items():
        out[m] = left * a / base
    return out


def split_exchange(parts: Dict[str, Decimal], total_new: Any) -> Dict[str, Decimal]:
    """Troca: o que cada parte do valor devolvido (`refund_parts`) paga da peça nova.

    Vale e pontos pagam primeiro. Devolve o que cada um pagou, os pontos (em R$) que voltam para a cliente, o vale que não coube na
    peça nova e `net`: > 0 a cliente paga agora, < 0 a loja devolve em dinheiro.
    """
    new = max(D0, _d(total_new))
    voucher, points = parts.get(VOUCHER, D0), parts.get(POINTS, D0)
    money = sum((a for m, a in parts.items() if m not in NOT_MONEY), D0)
    voucher_used = min(voucher, new)
    points_used = min(points, new - voucher_used)
    net = (new - voucher_used - points_used - money).quantize(CENT, rounding=ROUND_HALF_UP)
    return {"voucher_used": voucher_used, "voucher_lost": voucher - voucher_used, "points_used": points_used,
            "points_back": points - points_used, "net": net}
