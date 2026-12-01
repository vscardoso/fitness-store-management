"""Junta DUAS entradas de compra numa só (mesma viagem lançada em dois códigos), sem mexer no dinheiro nem no estoque.

Os itens (FIFO), as etiquetas da fila e o valor pago pela gaveta passam da entrada de ORIGEM para a de DESTINO; a de origem fica
desativada (soft delete) com a nota de onde foi parar. Só junta quando é seguro:
  - mesma loja, mesmo fornecedor, mesmo tipo, mesma data e a MESMA conta de pagamento;
  - nenhuma das duas com desconto, custo extra (frete), conferência, devolução ao fornecedor ou mês fechado;
  - nenhuma peça da origem vendida (nada de venda aponta para a entrada antiga).
Confere antes e depois: os saldos de TODAS as contas têm que ficar iguais ao centavo; senão desfaz tudo.

Uso (dentro do container do backend; rode antes `deploy/guarda_publicacao.py --status`):
    python scripts/juntar_entradas.py --tenant 2 --origem 384 --destino 383 --usuario 4          # só simula (rollback)
    python scripts/juntar_entradas.py --tenant 2 --origem 384 --destino 383 --usuario 4 --apply  # grava

Para desfazer: mover de volta os itens e etiquetas (ids impressos no fim) e reativar a origem (ver docs/operacoes).
"""
from __future__ import annotations

import argparse
import asyncio
from decimal import Decimal

from sqlalchemy import func, select, text

from app.core.database import async_session_maker
from app.models.entry_item import EntryItem
from app.models.stock_entry import StockEntry
from app.models.user import User
from app.services import lot_cost_service
from app.services.finance_service import FinanceService

D0 = Decimal("0.00")


def _q(v) -> Decimal:
    return Decimal(str(v or 0)).quantize(Decimal("0.01"))


async def _balances(fin: FinanceService, tenant: int) -> dict:
    return {a["name"]: Decimal(str(a["balance"])) for a in (await fin.balances(tenant))["accounts"]}


async def juntar(db, a) -> dict:
    fin = FinanceService(db)
    user = await db.get(User, a.usuario)
    if user is None or user.tenant_id != a.tenant:
        raise SystemExit("Usuário não encontrado nesta loja")
    await fin._store(a.tenant, lock=True)                                    # nenhuma outra mexida de dinheiro no meio
    ents = {e.id: e for e in (await db.execute(select(StockEntry).where(
        StockEntry.id.in_([a.origem, a.destino]), StockEntry.tenant_id == a.tenant, StockEntry.is_active == True,  # noqa: E712
    ).with_for_update())).scalars().all()}
    if len(ents) != 2:
        raise SystemExit("As duas entradas precisam existir, ativas, nesta loja")
    src, dst = ents[a.origem], ents[a.destino]
    src_code, dst_code, src_id, dst_id = src.entry_code, dst.entry_code, src.id, dst.id
    user_id, user_email = user.id, user.email      # lidos agora: depois do expire_all a leitura preguiçosa não funciona
    problemas = []
    itens_src = list((await db.execute(select(EntryItem).where(EntryItem.entry_id == src.id, EntryItem.is_active == True))).scalars().all())  # noqa: E712
    for campo in ("supplier_id", "entry_type", "entry_date", "paid_account_id", "paid_outside"):
        if getattr(src, campo) != getattr(dst, campo):
            # o fornecedor da ENTRADA é só o padrão (às vezes ficou o genérico "Fornecedor"); o que vale é o fornecedor de cada peça:
            # se todas as peças da origem são do fornecedor da destino, a junção é segura
            if campo == "supplier_id" and itens_src and all(i.supplier_id == dst.supplier_id for i in itens_src):
                continue
            problemas.append(f"{campo} diferente: {getattr(src, campo)!r} x {getattr(dst, campo)!r}")
    for e in (src, dst):
        if _q(e.discount_amount) != D0:
            problemas.append(f"{e.entry_code} tem desconto")
        await fin.ensure_open_month(a.tenant, e.entry_date)
    for nome, sql in (("custo extra", "select count(*) from expenses where stock_entry_id in (:a,:b) and is_active"),
                      ("desconto por fornecedor", "select count(*) from entry_supplier_discounts where entry_id in (:a,:b)"),
                      ("conferência", "select count(*) from stock_counts where entry_id in (:a,:b)"),
                      ("devolução ao fornecedor", "select count(*) from supplier_returns where entry_id in (:a,:b)")):
        if (await db.execute(text(sql), {"a": src.id, "b": dst.id})).scalar():
            problemas.append(f"tem {nome}")
    itens = list((await db.execute(select(EntryItem).where(EntryItem.entry_id == src.id, EntryItem.is_active == True))).scalars().all())  # noqa: E712
    if any(i.quantity_received != i.quantity_remaining for i in itens):
        problemas.append("há peça da origem já vendida ou baixada")
    if problemas:
        raise SystemExit("NÃO JUNTA: " + "; ".join(problemas))

    antes = await _balances(fin, a.tenant)
    goods_antes = await lot_cost_service.goods_paid_by_entry(db, [src.id, dst.id])
    soma_antes = _q(goods_antes.get(src.id, D0)) + _q(goods_antes.get(dst.id, D0))
    item_ids = [i.id for i in itens]
    fila = (await db.execute(text("select id from label_queue_items where entry_id=:e"), {"e": src.id})).scalars().all()

    # ── mover
    await db.execute(text("update entry_items set entry_id=:d where id = any(:ids)"), {"d": dst.id, "ids": item_ids})
    await db.execute(text("update label_queue_items set entry_id=:d where entry_id=:s"), {"d": dst.id, "s": src.id})
    dst.paid_cash_amount = (_q(dst.paid_cash_amount) + _q(src.paid_cash_amount)) or None
    marca_origem = src.notes or ""
    dst.notes = " ".join(x for x in (dst.notes, marca_origem) if x) or None        # a marca do pedido antigo agora aponta para esta entrada
    src.is_active = False
    src.total_cost = D0
    src.paid_cash_amount = None
    src.notes = f"Juntada na entrada {dst_code} (#{dst_id}); itens {item_ids}; etiquetas {list(fila)}"
    db.add(dst)
    db.add(src)
    await db.flush()
    db.expire_all()
    dst = await db.get(StockEntry, dst_id)
    soma = (await db.execute(select(func.coalesce(func.sum(EntryItem.quantity_received * EntryItem.unit_cost), 0)).where(
        EntryItem.entry_id == dst.id, EntryItem.is_active == True))).scalar()  # noqa: E712
    dst.total_cost = _q(soma)
    await db.flush()
    await lot_cost_service.recompute_entries(db, [dst.id], tenant_id=a.tenant)
    await db.flush()

    # ── conferir: dinheiro e valores iguais ao centavo
    depois = await _balances(fin, a.tenant)
    goods_depois = _q((await lot_cost_service.goods_paid_by_entry(db, [dst.id])).get(dst.id, D0))
    assert depois == antes, f"saldos mudaram: {antes} -> {depois}"
    assert goods_depois == soma_antes, f"valor da entrada mudou: {soma_antes} -> {goods_depois}"
    assert _q(dst.total_cost) == soma_antes, (dst.total_cost, soma_antes)
    n_itens = (await db.execute(select(func.count()).select_from(EntryItem).where(EntryItem.entry_id == dst.id, EntryItem.is_active == True))).scalar()  # noqa: E712
    from app.services.audit_service import AuditService
    await AuditService.log(db, "STOCK_ENTRIES_MERGED", tenant_id=a.tenant, user_id=user_id, user_email=user_email, entity="stock_entry",
                           entity_id=dst_id, detail={"origem": src_id, "origem_codigo": src_code, "destino": dst_id, "itens": item_ids,
                                                     "etiquetas": list(fila), "valor": float(soma_antes), "saldos": {k: float(v) for k, v in depois.items()}})
    resumo = {"destino": (dst_id, dst_code, float(dst.total_cost), n_itens, float(_q(dst.paid_cash_amount))), "origem_desativada": src_id,
              "itens_movidos": item_ids, "etiquetas": list(fila), "saldos_antes": {k: float(v) for k, v in antes.items()},
              "saldos_depois": {k: float(v) for k, v in depois.items()}}
    for k, v in resumo.items():
        print(f"{k}: {v}")
    if not a.apply:
        await db.rollback()
        print("SIMULAÇÃO: nada foi gravado (rollback).")
        return resumo
    await db.commit()
    print("GRAVADO.")
    return resumo


async def main(a) -> None:
    async with async_session_maker() as db:
        try:
            await juntar(db, a)
        except BaseException:
            await db.rollback()
            raise


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--tenant", type=int, required=True)
    ap.add_argument("--origem", type=int, required=True)
    ap.add_argument("--destino", type=int, required=True)
    ap.add_argument("--usuario", type=int, required=True)
    ap.add_argument("--apply", action="store_true")
    asyncio.run(main(ap.parse_args()))
