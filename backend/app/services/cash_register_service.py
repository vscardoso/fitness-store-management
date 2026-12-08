"""
Caixa da loja: abrir com o dinheiro que já está na gaveta, lançar suprimento (entrou) e sangria (saiu) e fechar
contando o dinheiro. O esperado é calculado na hora:

    esperado = dinheiro na abertura
             + vendas pagas em dinheiro no turno
             - devoluções e trocas pagas em dinheiro no turno
             + suprimentos - sangrias

- Venda cancelada não conta (cancelar desfaz tudo). PIX, cartão e os outros meios NÃO entram na gaveta: aparecem só
  como informação ("por forma de pagamento") para a loja conferir com a maquininha e o banco.
- Devolução: `cash` sai integral; `original` sai a parte que foi paga em dinheiro na venda (se a venda foi toda em
  dinheiro, sai tudo); `store_credit` não mexe na gaveta. Troca: o que o cliente pagou a mais já é um pagamento da venda
  nova; o que a loja devolveu a mais (saldo negativo) sai se o acerto foi em dinheiro.
- Só pode haver UM caixa aberto por loja (índice único). Sem caixa aberto as vendas continuam normais: o caixa é opcional.
- Ao fechar, o resultado vira fotografia (esperado, contado, diferença e totais) e não muda mais.
"""
from __future__ import annotations

import json
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, List, Optional

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.cash_register import (
    KIND_SUPPLY, KIND_WITHDRAWAL, SESSION_CLOSED, SESSION_OPEN, CashMovement, CashSession,
)
from app.models.sale import Payment, PaymentMethod, Sale
from app.models.sale_return import SaleReturn
from app.models.user import User
from app.services.money_ledger import VALID_STATUS

D0 = Decimal("0.00")
MAX_AMOUNT = Decimal("1000000")
REASONS = {
    KIND_SUPPLY: {"troco": "Reforço de troco", "aporte": "Dinheiro colocado no caixa", "outro": "Outro"},
    KIND_WITHDRAWAL: {"sangria": "Depósito no banco", "pagamento": "Pagamento feito com dinheiro da gaveta", "guardar": "Guardado fora da gaveta", "outro": "Outro"},
}


def _q2(v: Any) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class CashError(ValueError):
    """Operação recusada (400): a mensagem é mostrada à pessoa."""


class CashConflict(CashError):
    """Estado não permite (409): caixa já aberto, já fechado, sem caixa aberto."""


class CashNotFound(CashError):
    pass


def _money(value: Any, label: str, *, allow_zero: bool) -> Decimal:
    try:
        v = Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    except Exception:
        raise CashError(f"{label} inválido.")
    if v < 0 or (v == 0 and not allow_zero):
        raise CashError(f"{label} precisa ser maior que zero." if not allow_zero else f"{label} não pode ser negativo.")
    if v > MAX_AMOUNT:
        raise CashError(f"{label} acima de R$ 1.000.000,00.")
    return v


def _num(v) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _who(user: User) -> str:
    return (getattr(user, "full_name", None) or getattr(user, "email", None) or "")[:120]


class CashRegisterService:
    def __init__(self, db: AsyncSession):
        self.db = db

    # ── consultas ───────────────────────────────────────────────────────────
    async def _open_session(self, tenant_id: int, *, lock: bool = False) -> Optional[CashSession]:
        q = select(CashSession).where(CashSession.tenant_id == tenant_id, CashSession.status == SESSION_OPEN)
        if lock:
            q = q.with_for_update()
        return (await self.db.execute(q)).scalar_one_or_none()

    async def _get(self, tenant_id: int, session_id: int) -> CashSession:
        s = (await self.db.execute(
            select(CashSession).where(CashSession.id == session_id, CashSession.tenant_id == tenant_id)
        )).scalar_one_or_none()
        if s is None:
            raise CashNotFound("Caixa não encontrado.")
        return s

    async def _movements(self, session_id: int) -> List[CashMovement]:
        return list((await self.db.execute(
            select(CashMovement).where(CashMovement.session_id == session_id).order_by(CashMovement.id)
        )).scalars().all())

    async def _live_totals(self, s: CashSession, tenant_id: int, end: datetime) -> Dict[str, Any]:
        """Conta o turno [abertura, end] nos pagamentos e devoluções (nada é copiado)."""
        start = s.opened_at
        valid_sale = (Sale.tenant_id == tenant_id, Sale.status.in_(VALID_STATUS))
        window = (Payment.created_at >= start, Payment.created_at <= end, Payment.status == "confirmed", Payment.is_active == True)  # noqa: E712

        rows = (await self.db.execute(
            select(Payment.payment_method, func.coalesce(func.sum(Payment.amount), 0), func.count(func.distinct(Payment.sale_id)))
            .join(Sale, Sale.id == Payment.sale_id).where(*valid_sale, *window).group_by(Payment.payment_method)
        )).all()
        cash_sales, other = D0, {}
        for method, amount, n in rows:
            key = getattr(method, "value", method)
            if key == PaymentMethod.CASH.value:
                cash_sales = _num(amount)
            else:
                other[key] = {"amount": float(_num(amount)), "sales": int(n)}
        sales_count = (await self.db.execute(
            select(func.count(func.distinct(Payment.sale_id))).join(Sale, Sale.id == Payment.sale_id).where(*valid_sale, *window)
        )).scalar() or 0

        cash_refunds = await self._cash_refunds(tenant_id, start, end)
        movs = await self._movements(s.id)
        supplies = _num(sum((m.amount for m in movs if m.kind == KIND_SUPPLY), D0))
        withdrawals = _num(sum((m.amount for m in movs if m.kind == KIND_WITHDRAWAL), D0))
        opening = _num(s.opening_amount)
        from app.services.receivable_service import ReceivableService
        fiado_cash = await ReceivableService(self.db).cash_received_between(tenant_id, start, end)
        expected = opening + cash_sales + fiado_cash - cash_refunds + supplies - withdrawals
        return {
            "opening_amount": float(opening), "cash_sales": float(cash_sales), "cash_refunds": float(cash_refunds),
            "receivables_cash": float(fiado_cash), "supplies": float(supplies), "withdrawals": float(withdrawals), "expected_amount": float(expected),
            "sales_count": int(sales_count), "other_methods": other,
        }

    async def _cash_refunds(self, tenant_id: int, start: datetime, end: datetime) -> Decimal:
        returns = (await self.db.execute(
            select(SaleReturn, Sale.id).join(Sale, Sale.id == SaleReturn.sale_id).where(
                SaleReturn.tenant_id == tenant_id, SaleReturn.status == "completed", SaleReturn.is_active == True,  # noqa: E712
                SaleReturn.created_at >= start, SaleReturn.created_at <= end, Sale.status.in_(VALID_STATUS),
            )
        )).all()
        total = D0
        for r, sale_id in returns:
            if r.exchange_sale_id:
                net = _num(r.net_amount) if r.net_amount is not None else D0
                if net < 0 and r.settlement_method == PaymentMethod.CASH.value:
                    total += -net
                continue
            method = (r.refund_method or "original").lower()
            money_back = _num(r.total_refund) - _num(getattr(r, "receivable_abated", 0))   # o abatido no crediário não sai da gaveta
            if money_back <= 0:
                continue
            if method == "cash":
                total += money_back
            elif method == "original":
                total += money_back * await self._cash_share(sale_id)
        return total.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    async def _cash_share(self, sale_id: int) -> Decimal:
        rows = (await self.db.execute(
            select(Payment.payment_method, func.coalesce(func.sum(Payment.amount), 0)).where(
                Payment.sale_id == sale_id, Payment.status == "confirmed", Payment.is_active == True,  # noqa: E712
            ).group_by(Payment.payment_method)
        )).all()
        rows = [(getattr(m, "value", m), a) for m, a in rows if getattr(m, "value", m) != PaymentMethod.ON_ACCOUNT.value]
        total = sum((Decimal(str(a)) for _m, a in rows), D0)
        cash = sum((Decimal(str(a)) for m, a in rows if m == PaymentMethod.CASH.value), D0)
        return (cash / total) if total > 0 else Decimal("1")   # toda no crediário (já paga em parte): devolve em dinheiro

    def _public(self, s: CashSession, totals: Dict[str, Any], movs: List[CashMovement]) -> Dict[str, Any]:
        return {
            "id": s.id, "status": s.status, "opened_at": s.opened_at, "opened_by": s.opened_by_name,
            "opening_note": s.opening_note, "closed_at": s.closed_at, "closed_by": s.closed_by_name,
            "closing_note": s.closing_note,
            "counted_amount": float(s.counted_amount) if s.counted_amount is not None else None,
            "difference": float(s.difference) if s.difference is not None else None,
            **totals,
            "movements": [
                {"id": m.id, "kind": m.kind, "amount": float(m.amount), "reason": m.reason,
                 "reason_label": REASONS.get(m.kind, {}).get(m.reason, m.reason), "note": m.note,
                 "created_at": m.created_at, "created_by": m.created_by_name, "transfer_id": m.transfer_id}
                for m in movs
            ],
        }

    async def _view(self, s: CashSession, tenant_id: int) -> Dict[str, Any]:
        movs = await self._movements(s.id)
        if s.status == SESSION_CLOSED:
            totals = {
                "opening_amount": float(s.opening_amount), "cash_sales": float(s.cash_sales or 0),
                "cash_refunds": float(s.cash_refunds or 0), "supplies": float(s.supplies_total or 0),
                "withdrawals": float(s.withdrawals_total or 0), "expected_amount": float(s.expected_amount or 0),
                "sales_count": int(s.sales_count or 0), "other_methods": json.loads(s.other_methods or "{}"),
            }
        else:
            totals = await self._live_totals(s, tenant_id, datetime.utcnow())
        return self._public(s, totals, movs)

    # ── operações ───────────────────────────────────────────────────────────
    async def _drawer(self, tenant_id: int) -> Dict[str, Any]:
        """A gaveta no Financeiro: quanto o sistema espera nela agora. `started` falso = loja sem Financeiro implantado."""
        from app.models.finance import KIND_CASH
        from app.services.finance_service import FinanceService
        b = await FinanceService(self.db).balances(tenant_id)
        if not b.get("started"):
            return {"started": False, "account_id": None, "expected": None}
        g = next((a for a in b["accounts"] if a["kind"] == KIND_CASH), None)
        return {"started": g is not None, "account_id": g["id"] if g else None, "expected": g["balance"] if g else None}

    @staticmethod
    def _need_reason(diff: Decimal, reason: Optional[str]) -> None:
        """Contou diferente do que o sistema espera: o motivo é obrigatório (5 letras; acima de R$ 10, 20 e outro administrador aprova)."""
        text = (reason or "").strip()
        if abs(diff) > Decimal("10.00") and len(text) < 20:
            raise CashError("A diferença é maior que R$ 10,00: explique o motivo com pelo menos 20 letras. Outro administrador precisa aprovar o acerto da gaveta no Financeiro.")
        if len(text) < 5:
            raise CashError("Você contou um valor diferente do que o sistema espera na gaveta. Escreva o motivo da diferença (pelo menos 5 letras).")

    async def _align_drawer(self, tenant_id: int, user: User, counted: Decimal, reason: Optional[str], drawer: Dict[str, Any]) -> Dict[str, Any]:
        """Leva a gaveta do Financeiro ao valor contado. Diferença até R$ 10: acerta na hora (com o motivo). Acima: vira pedido para
        outro administrador aprovar (o caixa já foi aberto ou fechado com o valor contado, que é o que está na gaveta de verdade)."""
        from app.services.finance_approval_service import FinanceApprovalService
        from app.services.finance_service import FinanceError, FinanceService
        diff = _q2(counted - Decimal(str(drawer["expected"])))
        out: Dict[str, Any] = {"difference": float(diff), "applied": False, "approval": None, "error": None}
        if diff == 0:
            return out
        data = {"target_balance": str(counted), "reason": (reason or "").strip()}
        try:
            held = await FinanceApprovalService(self.db).gate(tenant_id, user, "account_adjust", drawer["account_id"], data, reason)
            if held is not None:
                out["approval"] = held
                return out
            await FinanceService(self.db).adjust_account(tenant_id, user, drawer["account_id"], data)
            out["applied"] = True
        except FinanceError as e:
            await self.db.rollback()
            out["error"] = str(e)
        return out

    async def current(self, tenant_id: int) -> Dict[str, Any]:
        r = await self._current(tenant_id)
        r["drawer"] = await self._drawer(tenant_id)
        s = r.get("session")
        if s and r["drawer"]["started"] and r["drawer"]["expected"] is not None:
            # o que está na gaveta é UM número, o do Financeiro; `other` é o que o turno não enxerga (compra, despesa ou ajuste pago com a gaveta)
            r["drawer"]["other"] = float(_q2(Decimal(str(r["drawer"]["expected"])) - Decimal(str(s["expected_amount"]))))
        return r

    async def _current(self, tenant_id: int) -> Dict[str, Any]:
        s = await self._open_session(tenant_id)
        if s is None:
            last = (await self.db.execute(
                select(CashSession).where(CashSession.tenant_id == tenant_id, CashSession.status == SESSION_CLOSED)
                .order_by(CashSession.id.desc()).limit(1)
            )).scalar_one_or_none()
            return {
                "open": False, "session": None,
                "last_closed": {"id": last.id, "closed_at": last.closed_at, "counted_amount": float(last.counted_amount or 0),
                                "difference": float(last.difference or 0)} if last else None,
            }
        return {"open": True, "session": await self._view(s, tenant_id), "last_closed": None}

    async def open(self, tenant_id: int, user: User, amount: Any, note: Optional[str],
                   reason: Optional[str] = None, align_drawer: bool = False) -> Dict[str, Any]:
        opening = _money(amount, "Valor do dinheiro no caixa", allow_zero=True)
        if await self._open_session(tenant_id):
            raise CashConflict("Já existe um caixa aberto. Feche o caixa atual antes de abrir outro.")
        drawer = await self._drawer(tenant_id) if align_drawer else None
        if drawer and drawer["started"] and _q2(opening - Decimal(str(drawer["expected"]))) != 0:
            self._need_reason(opening - Decimal(str(drawer["expected"])), reason)      # antes de abrir: sem motivo, nada é criado
        s = CashSession(
            tenant_id=tenant_id, status=SESSION_OPEN, opened_at=datetime.utcnow(), opened_by_id=user.id,
            opened_by_name=_who(user), opening_amount=opening, opening_note=(note or "").strip()[:500] or None, is_active=True,
        )
        self.db.add(s)
        try:
            await self.db.commit()          # o índice único barra duas aberturas ao mesmo tempo
        except IntegrityError:
            await self.db.rollback()
            raise CashConflict("Já existe um caixa aberto. Feche o caixa atual antes de abrir outro.")
        await self.db.refresh(s)
        view = await self._view(s, tenant_id)
        if drawer and drawer["started"]:
            view["drawer_alignment"] = await self._align_drawer(tenant_id, user, opening, reason, drawer)
        return view

    async def add_movement(
        self, tenant_id: int, user: User, kind: str, amount: Any, reason: str, note: Optional[str],
        *, account_id: Optional[int] = None,
    ) -> Dict[str, Any]:
        if kind not in REASONS:
            raise CashError("Tipo de movimento inválido.")
        if reason not in REASONS[kind]:
            raise CashError("Motivo inválido.")
        value = _money(amount, "Valor", allow_zero=False)
        s = await self._open_session(tenant_id, lock=True)   # trava o turno: duas sangrias juntas não furam o saldo
        if s is None:
            return await self._move_without_session(tenant_id, user, kind, value, reason, note, account_id)
        if kind == KIND_WITHDRAWAL:
            have = _num((await self._live_totals(s, tenant_id, datetime.utcnow()))["expected_amount"])
            drawer = await self._drawer(tenant_id)
            if drawer["started"] and drawer["expected"] is not None:
                have = min(have, _num(drawer["expected"]))      # a gaveta do Financeiro é a que vale: não dá para tirar mais do que ela tem
            if value > have:
                raise CashError(f"Não há esse dinheiro no caixa: o sistema espera R$ {have:.2f}.".replace(".", ","))
        transfer_id = await self._linked_transfer(tenant_id, user, kind, value, account_id) if account_id else None
        self.db.add(CashMovement(
            tenant_id=tenant_id, session_id=s.id, kind=kind, amount=value, reason=reason,
            note=(note or "").strip()[:500] or None, created_by_id=user.id, created_by_name=_who(user), is_active=True,
            transfer_id=transfer_id,
        ))
        await self.db.commit()
        return await self._view(s, tenant_id)

    async def _move_without_session(self, tenant_id: int, user: User, kind: str, value: Decimal, reason: str,
                                    note: Optional[str], account_id: Optional[int]) -> Dict[str, Any]:
        """Colocar ou tirar dinheiro da gaveta SEM caixa aberto: vale o saldo da gaveta no Financeiro (o caixa do turno só
        serve para conferir a contagem). Sem Financeiro implantado não há saldo para valer: abre o caixa."""
        from app.models.store import Store
        await self.db.execute(select(Store.id).where(Store.id == tenant_id).with_for_update())   # duas retiradas juntas não furam o saldo
        drawer = await self._drawer(tenant_id)
        if not drawer["started"] or drawer["expected"] is None:
            raise CashConflict("Não há caixa aberto. Abra o caixa primeiro.")
        have = _num(drawer["expected"])
        if kind == KIND_WITHDRAWAL and value > have:
            raise CashError(f"Não há esse dinheiro na gaveta: o sistema espera R$ {have:.2f}.".replace(".", ","))
        transfer_id = await self._linked_transfer(tenant_id, user, kind, value, account_id) if account_id else None
        self.db.add(CashMovement(
            tenant_id=tenant_id, session_id=None, kind=kind, amount=value, reason=reason,
            note=(note or "").strip()[:500] or None, created_by_id=user.id, created_by_name=_who(user), is_active=True,
            transfer_id=transfer_id,
        ))
        await self.db.commit()
        return {"open": False, "session": None, "last_closed": None, "drawer": await self._drawer(tenant_id),
                "moved": {"kind": kind, "amount": float(value), "reason": reason, "transfer_id": transfer_id}}

    async def _linked_transfer(self, tenant_id: int, user: User, kind: str, value: Decimal, account_id: int) -> int:
        """Retirada para uma conta (ex.: depósito no banco) ou reforço vindo de uma conta: grava a transferência
        gaveta <-> conta na mesma transação. O Financeiro conta só a transferência (o movimento ligado a ela não
        entra de novo no saldo da gaveta), então nada é contado duas vezes."""
        from app.core.timezone import today_brazil
        from app.models.finance import KIND_CASH, AccountTransfer, FinancialAccount
        from app.models.store import Store
        store = (await self.db.execute(select(Store).where(Store.id == tenant_id))).scalar_one()
        if store.finance_start_date is None:
            raise CashError("Implante o Financeiro primeiro para escolher uma conta.")
        accounts = (await self.db.execute(select(FinancialAccount).where(
            FinancialAccount.tenant_id == tenant_id, FinancialAccount.is_active == True,  # noqa: E712
        ))).scalars().all()
        drawer = next((a for a in accounts if a.kind == KIND_CASH), None)
        other = next((a for a in accounts if a.id == account_id), None)
        if drawer is None:
            raise CashError("A loja não tem a conta da gaveta no Financeiro.")
        if other is None or other.id == drawer.id:
            raise CashError("Conta inválida.")
        src, dst = (drawer, other) if kind == KIND_WITHDRAWAL else (other, drawer)
        t = AccountTransfer(
            tenant_id=tenant_id, from_account_id=src.id, to_account_id=dst.id, occurred_on=today_brazil(),
            amount=value, created_by_name=_who(user),
            description=(f"Caixa: retirada para {dst.name}" if kind == KIND_WITHDRAWAL else f"Caixa: reforço vindo de {src.name}")[:200],
        )
        self.db.add(t)
        await self.db.flush()
        return t.id

    async def close(self, tenant_id: int, user: User, counted: Any, note: Optional[str],
                    reason: Optional[str] = None, align_drawer: bool = False) -> Dict[str, Any]:
        value = _money(counted, "Dinheiro contado", allow_zero=True)
        s = await self._open_session(tenant_id, lock=True)
        if s is None:
            raise CashConflict("Não há caixa aberto para fechar.")
        drawer = await self._drawer(tenant_id) if align_drawer else None
        if drawer and drawer["started"] and _q2(value - Decimal(str(drawer["expected"]))) != 0:
            self._need_reason(value - Decimal(str(drawer["expected"])), reason or note)
        end = datetime.utcnow()
        t = await self._live_totals(s, tenant_id, end)
        expected = _num(t["expected_amount"])
        s.status = SESSION_CLOSED
        s.closed_at, s.closed_by_id, s.closed_by_name = end, user.id, _who(user)
        s.closing_note = (note or "").strip()[:500] or None
        s.counted_amount, s.expected_amount, s.difference = value, expected, (value - expected)
        s.cash_sales, s.cash_refunds = _num(t["cash_sales"]), _num(t["cash_refunds"])
        s.supplies_total, s.withdrawals_total = _num(t["supplies"]), _num(t["withdrawals"])
        s.sales_count = t["sales_count"]
        s.other_methods = json.dumps(t["other_methods"])
        await self.db.commit()
        view = await self._view(s, tenant_id)
        if drawer and drawer["started"]:
            view["drawer_alignment"] = await self._align_drawer(tenant_id, user, value, reason or note, drawer)
        return view

    async def list_sessions(self, tenant_id: int, skip: int, limit: int) -> List[Dict[str, Any]]:
        rows = (await self.db.execute(
            select(CashSession).where(CashSession.tenant_id == tenant_id)
            .order_by(CashSession.id.desc()).offset(skip).limit(limit)
        )).scalars().all()
        out = []
        for s in rows:
            closed = s.status == SESSION_CLOSED
            out.append({
                "id": s.id, "status": s.status, "opened_at": s.opened_at, "opened_by": s.opened_by_name,
                "closed_at": s.closed_at, "closed_by": s.closed_by_name,
                "opening_amount": float(s.opening_amount),
                "expected_amount": float(s.expected_amount) if closed else None,
                "counted_amount": float(s.counted_amount) if closed else None,
                "difference": float(s.difference) if closed else None,
                "cash_sales": float(s.cash_sales or 0) if closed else None,
                "sales_count": int(s.sales_count or 0) if closed else None,
            })
        return out

    async def detail(self, tenant_id: int, session_id: int) -> Dict[str, Any]:
        return await self._view(await self._get(tenant_id, session_id), tenant_id)
