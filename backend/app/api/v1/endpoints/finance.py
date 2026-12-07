"""Financeiro: implantação da loja em andamento, saldos das contas, transferências e contas a pagar.

Permissões (matriz em app/core/permissions.py): implantar e criar contas = admin; o resto = gerente e admin.
"""
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user, get_current_tenant_id
from app.core.database import get_db
from app.models.user import User
from app.services.finance_approval_service import FinanceApprovalService
from app.services.finance_service import FinanceConflict, FinanceError, FinanceNotFound, FinanceService
from app.services.month_closing_service import MonthClosingService

router = APIRouter(prefix="/finance", tags=["Financeiro"])


def _http(e: FinanceError) -> HTTPException:
    code = 404 if isinstance(e, FinanceNotFound) else 409 if isinstance(e, FinanceConflict) else 400
    return HTTPException(status_code=code, detail=str(e))


async def _gate(db: AsyncSession, tenant_id: int, user: User, op: str, key: int, data: Dict[str, Any], reason: Any = None):
    """Mexer no saldo de um BANCO depois de lançado precisa de motivo e da aprovação de todos os administradores: em vez de
    aplicar, guarda o pedido e responde 202. Devolve None quando pode aplicar direto (não envolve banco)."""
    ap = await FinanceApprovalService(db).gate(tenant_id, user, op, key, data, reason if reason is not None else data.get("reason"))
    if ap is None:
        return None
    return JSONResponse(status_code=202, content={
        "approval_required": True, "approval": ap,
        "message": "Pedido enviado. O saldo do banco só muda depois que todos os administradores aprovarem."})


@router.get("/accounts", summary="Contas e saldos (calculados na hora)")
async def accounts(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                   current_user: User = Depends(get_current_active_user)):
    try:
        svc = FinanceService(db)
        data = await svc.balances(tenant_id)
        if data.get("started"):
            data["projection"] = await svc.projection(tenant_id, data)
            data["card_schedule"] = await svc.card_schedule(tenant_id)
            data["purchases_pending"] = await svc.purchases_pending(tenant_id)
        return data
    except FinanceError as e:
        raise _http(e)


@router.get("/statement", summary="Extrato passo a passo: dia a dia o que entrou e saiu de cada conta (confere com o saldo)")
async def statement(account_id: Optional[int] = Query(None), before: Optional[str] = Query(None),
                    days: int = Query(7), start: Optional[str] = Query(None), end: Optional[str] = Query(None),
                    db: AsyncSession = Depends(get_db),
                    tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        if start or end:   # período escolhido (de, até): as duas datas juntas
            if not (start and end):
                raise FinanceError("Informe a data inicial e a data final.")
            return await FinanceService(db).statement_period(tenant_id, account_id, start, end)
        return await FinanceService(db).statement(tenant_id, account_id, before, days)
    except FinanceError as e:
        raise _http(e)


@router.get("/statement/pdf", summary="Extrato financeiro COMPLETO em PDF (do começo da contagem até hoje, dia a dia)")
async def statement_pdf(account_id: Optional[int] = Query(None), link: bool = Query(False),
                        start: Optional[str] = Query(None), end: Optional[str] = Query(None), db: AsyncSession = Depends(get_db),
                        tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    from app.models.store import Store
    from app.services.pdf_delivery import pdf_response
    from app.services.statement_pdf_service import build_statement_pdf, merge_pages

    svc = FinanceService(db)
    try:
        if start or end:   # período escolhido: o mesmo extrato do app, de uma data a outra
            if not (start and end):
                raise FinanceError("Informe a data inicial e a data final.")
            data = await svc.statement_period(tenant_id, account_id, start, end)
        else:
            pages: List[Dict[str, Any]] = []
            before: Optional[str] = None
            for _ in range(80):   # 80 páginas de 14 dias = mais de 3 anos; trava de segurança
                page = await svc.statement(tenant_id, account_id, before, 14)
                pages.append(page)
                before = page.get("next_before")
                if not before:
                    break
            data = merge_pages(pages)
    except FinanceError as e:
        raise _http(e)
    store = await db.get(Store, tenant_id)
    label = (data.get("account") or {}).get("name") or "todas-as-contas"
    safe = "".join(c if c.isalnum() else "-" for c in str(label).lower()).strip("-") or "contas"
    per = data.get("period")
    suffix = f"-{per['start']}-a-{per['end']}" if per else ""
    return pdf_response(build_statement_pdf(data, getattr(store, "name", "") or ""), f"extrato-{safe}{suffix}.pdf",
                        link=link, tenant_id=tenant_id, no_store=True)


@router.get("/reconciliation", summary="A conta do mês fecha? Começou + entrou - saiu = deveria ter, contra o que as contas mostram")
async def reconciliation(year: Optional[int] = Query(None), month: Optional[int] = Query(None, ge=1, le=12),
                         db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                         current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).reconciliation(tenant_id, year, month)
    except FinanceError as e:
        raise _http(e)


@router.get("/purchases-pending", summary="Compras de mercadoria que ainda não disseram de onde saiu o dinheiro")
async def purchases_pending(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                            current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).purchases_pending(tenant_id)
    except FinanceError as e:
        raise _http(e)


@router.post("/purchases-pay", summary="Dizer de onde saiu o dinheiro de compras já lançadas (a conta é descontada)")
async def purchases_pay(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                        tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).set_purchase_account(
            tenant_id, current_user, data.get("entry_ids"), data.get("account_id"), bool(data.get("outside")),
            with_cash=bool(data.get("with_cash")))
    except FinanceError as e:
        raise _http(e)


@router.get("/card-schedule", summary="Maquininha: quando o dinheiro do cartão cai no banco (previsão)")
async def card_schedule(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                        current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).card_schedule(tenant_id)
    except FinanceError as e:
        raise _http(e)


@router.post("/card-settlement", summary="Repasse da maquininha para o banco, com a taxa")
async def card_settlement(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                          tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).settle_card(tenant_id, current_user, data)
    except FinanceError as e:
        raise _http(e)


@router.put("/card-auto", summary="Repasse automático da maquininha: ligar/desligar e escolher o banco (admin)")
async def card_auto(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                    tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).set_card_auto(tenant_id, current_user, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/setup", summary="Implantar a loja em andamento (tudo ou nada, uma vez)")
async def setup(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).setup(tenant_id, current_user, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/accounts", summary="Nova conta de banco")
async def add_bank(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                   tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).add_bank(tenant_id, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/accounts/{account_id}/adjust", summary="Ajustar o saldo de uma conta (só admin; grava lançamento e auditoria)")
async def adjust_account(account_id: str, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        from app.services.finance_service import as_int
        held = await _gate(db, tenant_id, current_user, "account_adjust", as_int(account_id, "a conta"), data)
        if held is not None:
            return held
        return await FinanceService(db).adjust_account(tenant_id, current_user, account_id, data)
    except FinanceError as e:
        raise _http(e)


@router.patch("/accounts/{account_id}", summary="Corrigir o saldo de partida ou o nome do banco (só admin)")
async def update_account(account_id: str, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        from app.services.finance_service import as_int
        held = await _gate(db, tenant_id, current_user, "account_opening", as_int(account_id, "a conta"), data)
        if held is not None:
            return held
        return await FinanceService(db).update_account(tenant_id, current_user, as_int(account_id, "a conta"), data)
    except FinanceError as e:
        raise _http(e)


@router.put("/accounts/{account_id}/pix", summary="Esta conta passa a receber o PIX das vendas")
async def set_pix(account_id: int, db: AsyncSession = Depends(get_db),
                  tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).set_pix_account(tenant_id, account_id)
    except FinanceError as e:
        raise _http(e)


@router.get("/transfers", summary="Transferências entre contas")
async def transfers(limit: int = Query(300, ge=1, le=1000), db: AsyncSession = Depends(get_db),
                    tenant_id: int = Depends(get_current_tenant_id),
                    current_user: User = Depends(get_current_active_user)) -> List[Dict[str, Any]]:
    """Todas as transferências da loja, da mais nova para a mais antiga (até `limit`; o app mostra de 5 em 5)."""
    return await FinanceService(db).list_transfers(tenant_id, limit)


@router.post("/transfers", summary="Transferir (depósito da gaveta, repasse da maquininha)")
async def transfer(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                   tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).transfer(tenant_id, current_user, data)
    except FinanceError as e:
        raise _http(e)


@router.patch("/transfers/{transfer_id}", summary="Corrigir valor, data ou descrição de uma transferência")
async def update_transfer(transfer_id: int, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                          tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "transfer_update", transfer_id, data)
        if held is not None:
            return held
        return await FinanceService(db).update_transfer(tenant_id, current_user, transfer_id, data)
    except FinanceError as e:
        raise _http(e)


@router.delete("/transfers/{transfer_id}", summary="Apagar transferência lançada errado")
async def delete_transfer(transfer_id: int, reason: Optional[str] = Query(None), db: AsyncSession = Depends(get_db),
                          tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "transfer_delete", transfer_id, {}, reason or "")
        if held is not None:
            return held
        return await FinanceService(db).delete_transfer(tenant_id, transfer_id)
    except FinanceError as e:
        raise _http(e)


@router.get("/payables", summary="Contas a pagar")
async def payables(status: Optional[str] = Query(None), db: AsyncSession = Depends(get_db),
                   tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    return await FinanceService(db).list_payables(tenant_id, status)


@router.post("/payables", summary="Nova conta a pagar")
async def create_payable(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).create_payable(tenant_id, data)
    except FinanceError as e:
        raise _http(e)


@router.patch("/payables/{payable_id}", summary="Corrigir o que é, o valor, o vencimento ou a observação")
async def update_payable(payable_id: int, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "payable_update", payable_id, data)
        if held is not None:
            return held
        return await FinanceService(db).update_payable(tenant_id, current_user, payable_id, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/payables/{payable_id}/pay", summary="Pagar (sai da conta escolhida)")
async def pay_payable(payable_id: int, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                      tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).pay_payable(tenant_id, payable_id, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/payables/{payable_id}/unpay", summary="Desfazer pagamento (volta para em aberto)")
async def unpay_payable(payable_id: int, reason: Optional[str] = Query(None), db: AsyncSession = Depends(get_db),
                        tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "payable_unpay", payable_id, {}, reason or "")
        if held is not None:
            return held
        return await FinanceService(db).unpay_payable(tenant_id, payable_id)
    except FinanceError as e:
        raise _http(e)


@router.post("/payables/{payable_id}/cancel", summary="Cancelar conta em aberto")
async def cancel_payable(payable_id: int, data: Optional[Dict[str, Any]] = Body(None), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    """Corpo opcional `{"reason": "..."}`: o motivo vai junto no histórico de alterações (o corpo é registrado lá)."""
    reason = data.get("reason") if isinstance(data, dict) else None
    try:
        return await FinanceService(db).cancel_payable(tenant_id, payable_id, current_user, None if reason is None else str(reason))
    except FinanceError as e:
        raise _http(e)


# ── Fase 2: retiradas de sócio, empréstimos, fatura do cartão (não são despesa) ──────────────────────────────────────
@router.get("/entries", summary="Retiradas, empréstimos e outras entradas e saídas")
async def entries(limit: int = Query(100, ge=1, le=500), db: AsyncSession = Depends(get_db),
                  tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    return await FinanceService(db).list_entries(tenant_id, limit)


@router.post("/entries", summary="Lançar retirada, empréstimo, fatura do cartão ou outra entrada/saída")
async def create_entry(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                       tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceService(db).create_entry(tenant_id, current_user, data)
    except FinanceError as e:
        raise _http(e)


@router.patch("/entries/{entry_id}", summary="Corrigir valor, data, conta, pessoa ou descrição de um lançamento")
async def update_entry(entry_id: int, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                       tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "entry_update", entry_id, data)
        if held is not None:
            return held
        return await FinanceService(db).update_entry(tenant_id, current_user, entry_id, data)
    except FinanceError as e:
        raise _http(e)


@router.delete("/entries/{entry_id}", summary="Apagar lançamento feito errado")
async def delete_entry(entry_id: int, reason: Optional[str] = Query(None), db: AsyncSession = Depends(get_db),
                       tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        held = await _gate(db, tenant_id, current_user, "entry_delete", entry_id, {}, reason or "")
        if held is not None:
            return held
        return await FinanceService(db).delete_entry(tenant_id, entry_id)
    except FinanceError as e:
        raise _http(e)


# ── Aprovação dos administradores para mexer no saldo de um banco ────────────────────────────────────────────────────
@router.get("/approvals", summary="Pedidos para mexer no saldo de um banco (esperando, aprovados, recusados)")
async def list_approvals(limit: int = Query(50, ge=1, le=200), db: AsyncSession = Depends(get_db),
                         tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    return await FinanceApprovalService(db).list(tenant_id, current_user, limit)


@router.get("/approvals/summary", summary="Quantos pedidos esperam aprovação e quantos esperam você")
async def approvals_summary(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                            current_user: User = Depends(get_current_active_user)):
    return await FinanceApprovalService(db).summary(tenant_id, current_user)


@router.put("/approvers", summary="Escolher quais administradores aprovam os pedidos (os outros só acompanham)")
async def set_approvers(data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                        tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceApprovalService(db).set_approvers(tenant_id, current_user, list(data.get("user_ids") or []))
    except FinanceError as e:
        raise _http(e)


@router.post("/approvals/{approval_id}/approve", summary="Aprovar o pedido (só administrador). Com todos os votos, a mudança é aplicada")
async def approve_approval(approval_id: int, data: Dict[str, Any] = Body(default={}), db: AsyncSession = Depends(get_db),
                           tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceApprovalService(db).vote(tenant_id, current_user, approval_id, True, data.get("comment"))
    except FinanceError as e:
        raise _http(e)


@router.post("/approvals/{approval_id}/reject", summary="Recusar o pedido (só administrador; o motivo é obrigatório)")
async def reject_approval(approval_id: int, data: Dict[str, Any] = Body(default={}), db: AsyncSession = Depends(get_db),
                          tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceApprovalService(db).vote(tenant_id, current_user, approval_id, False, data.get("comment"))
    except FinanceError as e:
        raise _http(e)


@router.post("/approvals/{approval_id}/cancel", summary="Cancelar o pedido (quem pediu ou um administrador)")
async def cancel_approval(approval_id: int, db: AsyncSession = Depends(get_db),
                          tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await FinanceApprovalService(db).cancel(tenant_id, current_user, approval_id)
    except FinanceError as e:
        raise _http(e)


@router.get("/loans", summary="Empréstimos em aberto por pessoa")
async def loans(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                current_user: User = Depends(get_current_active_user)):
    return await FinanceService(db).loans(tenant_id)


# ── Fase 3: Fechamento do mês ───────────────────────────────────────────────────────────────────────────────────────
@router.get("/closings", summary="Meses desde a implantação e quais já foram fechados")
async def closings(db: AsyncSession = Depends(get_db), tenant_id: int = Depends(get_current_tenant_id),
                   current_user: User = Depends(get_current_active_user)):
    return await MonthClosingService(db).list_months(tenant_id)


@router.get("/closings/{year}/{month}", summary="Fechamento do mês: deveria ter x tem")
async def closing(year: int, month: int, db: AsyncSession = Depends(get_db),
                  tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await MonthClosingService(db).get(tenant_id, year, month)
    except FinanceError as e:
        raise _http(e)


@router.post("/closings/{year}/{month}", summary="Fechar o mês (grava a fotografia e a quebra)")
async def close_month(year: int, month: int, data: Dict[str, Any] = Body(...), db: AsyncSession = Depends(get_db),
                      tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await MonthClosingService(db).close(tenant_id, current_user, year, month, data)
    except FinanceError as e:
        raise _http(e)


@router.post("/closings/{year}/{month}/reopen", summary="Reabrir o último mês fechado (só admin)")
async def reopen_month(year: int, month: int, db: AsyncSession = Depends(get_db),
                       tenant_id: int = Depends(get_current_tenant_id), current_user: User = Depends(get_current_active_user)):
    try:
        return await MonthClosingService(db).reopen(tenant_id, year, month)
    except FinanceError as e:
        raise _http(e)
