"""
Devolução ao fornecedor (peça com defeito ou comprada em condicional) e a resposta dele.

Tudo-ou-nada: cada operação faz um único commit no fim e desfaz tudo em qualquer erro.
Dinheiro e estoque:
- enviar uma peça que ESTÁ no estoque tira ela do estoque (from_stock); uma peça com defeito vinda de cliente
  já está fora do estoque (não volta ao devolver ao cliente);
- fornecedor TROCA: entra uma peça nova pelo mesmo custo da mercadoria (entrada do tipo "devolução");
- fornecedor CREDITA em dinheiro: o valor vira desconto DAQUELE fornecedor na entrada de origem (abate só o custo das peças dele);
- fornecedor RECUSA: se a peça estava no estoque ela volta; se era defeito, o prejuízo fica com a loja.
"""
from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace
from typing import List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.entry_item import EntryItem
from app.services.stock_ledger import stock_reason
from app.models.sale import SaleItem
from app.models.sale_return import ReturnItem
from app.models.stock_entry import EntryType, StockEntry
from app.models.supplier import Supplier
from app.models.supplier_return import SupplierReturn
from app.models.product import Product
from app.models.product_variant import ProductVariant
from app.services import lot_cost_service
from app.services.inventory_service import InventoryService


class SupplierReturnService:
    def __init__(self, db: AsyncSession):
        self.db = db

    async def create(
        self, *, tenant_id: int, user_id: int, reason: str, quantity: int,
        entry_item_id: Optional[int] = None, return_item_id: Optional[int] = None,
    ) -> SupplierReturn:
        """
        Envia peças ao fornecedor. Informe `return_item_id` (peça com defeito devolvida por cliente) OU
        `entry_item_id` (peça que está no estoque, por exemplo de uma compra em condicional).
        """
        try:
            if bool(entry_item_id) == bool(return_item_id):
                raise ValueError("Informe a peça com defeito devolvida pelo cliente OU a peça do estoque, não os dois.")
            if quantity <= 0:
                raise ValueError("A quantidade tem que ser maior que zero.")
            from_stock = return_item_id is None

            if return_item_id:
                ri = (await self.db.execute(select(ReturnItem).where(
                    ReturnItem.id == return_item_id, ReturnItem.tenant_id == tenant_id))).scalar_one_or_none()
                if not ri:
                    raise ValueError("Devolução de cliente não encontrada.")
                if ri.restock:
                    raise ValueError("Esta peça voltou ao estoque; só peças com defeito (que não voltaram) vão ao fornecedor.")
                already = (await self.db.execute(select(SupplierReturn).where(
                    SupplierReturn.return_item_id == ri.id, SupplierReturn.status != "rejected"))).scalars().all()
                sent = sum(r.quantity for r in already)
                if quantity > ri.quantity_returned - sent:
                    raise ValueError(f"Só restam {ri.quantity_returned - sent} peça(s) desta devolução para enviar ao fornecedor.")
                sale_item = (await self.db.execute(select(SaleItem).where(SaleItem.id == ri.sale_item_id))).scalar_one()
                sources = (sale_item.sale_sources or {}).get("sources") or []
                if not sources:
                    raise ValueError("Não foi possível saber de qual entrada esta peça veio.")
                src = sources[0]
                if quantity > src["quantity_taken"]:
                    raise ValueError("Esta peça veio de mais de uma entrada; envie em duas partes.")
                entry_item_id = int(src["entry_item_id"])

            item = (await self.db.execute(select(EntryItem).where(
                EntryItem.id == entry_item_id, EntryItem.tenant_id == tenant_id))).scalar_one_or_none()
            if not item:
                raise ValueError("Peça da entrada não encontrada.")
            from app.services.stock_lock import lock_entry_items
            await lock_entry_items(self.db, [item])  # saldo relido depois da trava
            if from_stock and quantity > item.quantity_remaining:
                raise ValueError(f"Só há {item.quantity_remaining} peça(s) em estoque nesta entrada.")
            entry = (await self.db.execute(select(StockEntry).where(StockEntry.id == item.entry_id))).scalar_one()

            if from_stock:
                with stock_reason("fornecedor_envio", user_id=user_id, ref=f"entry_item:{item.id}"):
                    item.quantity_remaining -= quantity   # sai do estoque até o fornecedor responder
                    await self.db.flush()

            sr = SupplierReturn(
                supplier_id=item.supplier_id or entry.supplier_id, entry_id=entry.id, entry_item_id=item.id,
                variant_id=item.variant_id, product_id=item.product_id, return_item_id=return_item_id,
                quantity=quantity, unit_cost=item.unit_cost, from_stock=from_stock, reason=reason.strip(),
                status="sent", created_by_id=user_id, tenant_id=tenant_id, is_active=True,
            )
            self.db.add(sr)
            await self.db.flush()
            await self.db.commit()
            await self._sync(item.product_id, tenant_id)
            return await self.get(sr.id, tenant_id=tenant_id)
        except Exception:
            await self.db.rollback()
            raise

    async def resolve(
        self, supplier_return_id: int, *, tenant_id: int, outcome: str, note: Optional[str] = None,
        replacement_variant_id: Optional[int] = None, credit_amount: Optional[Decimal] = None,
    ) -> SupplierReturn:
        try:
            sr = await self.get(supplier_return_id, tenant_id=tenant_id)
            if sr.status != "sent":
                raise ValueError("Esta devolução ao fornecedor já foi resolvida.")
            item = (await self.db.execute(select(EntryItem).where(EntryItem.id == sr.entry_item_id))).scalar_one()
            from app.services.stock_lock import lock_entry_items
            await lock_entry_items(self.db, [item])  # fornecedor recusou e a peça volta: sem atropelar venda
            entry = (await self.db.execute(select(StockEntry).where(StockEntry.id == sr.entry_id))).scalar_one()
            product_ids = {sr.product_id}

            if outcome == "exchanged":
                variant_id = replacement_variant_id or sr.variant_id
                v = (await self.db.execute(select(ProductVariant).where(
                    ProductVariant.id == variant_id, ProductVariant.tenant_id == tenant_id))).scalar_one_or_none()
                if not v:
                    raise ValueError("Peça enviada pelo fornecedor não encontrada no cadastro.")
                code = f"FORN-{sr.id}-{int(datetime.now(timezone.utc).timestamp())}"
                # quem trocou é o fornecedor DA PEÇA; numa entrada com vários, o da entrada pode ser outro
                sup_id, sup_name = entry.supplier_id, entry.supplier_name
                if sr.supplier_id and sr.supplier_id != entry.supplier_id:
                    sup_id = sr.supplier_id
                    sup_name = (await self.db.execute(select(Supplier.name).where(
                        Supplier.id == sr.supplier_id, Supplier.tenant_id == tenant_id))).scalar_one_or_none()
                new_entry = StockEntry(
                    entry_code=code, entry_date=date.today(), entry_type=EntryType.RETURN,
                    supplier_id=sup_id, supplier_name=sup_name,
                    notes=f"Troca com o fornecedor (devolução ao fornecedor nº {sr.id})",
                    total_cost=sr.unit_cost * sr.quantity, tenant_id=tenant_id, is_active=True,
                )
                self.db.add(new_entry)
                await self.db.flush()
                new_item = EntryItem(
                    entry_id=new_entry.id, variant_id=v.id, product_id=v.product_id, quantity_received=sr.quantity,
                    quantity_remaining=sr.quantity, unit_cost=sr.unit_cost, supplier_id=sr.supplier_id,
                    tenant_id=tenant_id, is_active=True,
                )
                self.db.add(new_item)
                await self.db.flush()
                sr.replacement_entry_item_id = new_item.id
                product_ids.add(v.product_id)
            elif outcome == "credited":
                amount = Decimal(str(credit_amount or 0))
                if amount <= 0:
                    raise ValueError("Informe o valor que o fornecedor creditou.")
                sr.credit_amount = amount
                if sr.supplier_id:
                    from app.models.entry_supplier_discount import EntrySupplierDiscount
                    row = (await self.db.execute(select(EntrySupplierDiscount).where(
                        EntrySupplierDiscount.entry_id == entry.id,
                        EntrySupplierDiscount.supplier_id == sr.supplier_id))).scalar_one_or_none()
                    if row:
                        row.amount = Decimal(str(row.amount or 0)) + amount
                        row.is_active = True
                    else:
                        self.db.add(EntrySupplierDiscount(entry_id=entry.id, supplier_id=sr.supplier_id, amount=amount,
                                                           tenant_id=tenant_id, is_active=True))
                else:
                    entry.discount_amount = Decimal(str(entry.discount_amount or 0)) + amount
                await self.db.flush()
                await lot_cost_service.recompute_entries(self.db, [entry.id], tenant_id=tenant_id)
            elif outcome == "rejected":
                if sr.from_stock:
                    with stock_reason("fornecedor_volta", ref=f"supplier_return:{sr.id}"):
                        item.quantity_remaining += sr.quantity   # fornecedor recusou: a peça volta ao estoque
                        await self.db.flush()
            else:
                raise ValueError("Resultado inválido: use exchanged, credited ou rejected.")

            sr.status = outcome
            sr.resolved_at = datetime.now(timezone.utc)
            sr.resolution_note = (note or "").strip() or None
            await self.db.commit()
            for pid in {p for p in product_ids if p}:
                await self._sync(pid, tenant_id)
            return await self.get(sr.id, tenant_id=tenant_id)
        except Exception:
            await self.db.rollback()
            raise

    async def get(self, supplier_return_id: int, *, tenant_id: int) -> SupplierReturn:
        sr = (await self.db.execute(select(SupplierReturn).where(
            SupplierReturn.id == supplier_return_id, SupplierReturn.tenant_id == tenant_id))).scalar_one_or_none()
        if not sr:
            raise ValueError("Devolução ao fornecedor não encontrada.")
        return sr

    async def list(self, *, tenant_id: int, status: Optional[str] = None) -> List[SupplierReturn]:
        q = select(SupplierReturn).where(SupplierReturn.tenant_id == tenant_id, SupplierReturn.is_active == True)  # noqa: E712
        if status:
            q = q.where(SupplierReturn.status == status)
        return list((await self.db.execute(q.order_by(SupplierReturn.id.desc()))).scalars().all())

    async def describe(self, rows: List[SupplierReturn], *, tenant_id: int) -> List[dict]:
        """Cada devolução com o que a pessoa precisa para saber de QUAL peça se trata: nome, cor e tamanho, código, fornecedor
        e entrada. Sem isso a tela mostrava só "2 peças, R$ 25,50 cada" e não dava para escolher em qual tocar."""
        async def labels(model, column, ids) -> dict:
            ids = {i for i in ids if i}
            if not ids:
                return {}
            return dict((await self.db.execute(select(model.id, column).where(
                model.id.in_(ids), model.tenant_id == tenant_id))).all())
        names = await labels(Product, Product.name, [r.product_id for r in rows])
        suppliers = await labels(Supplier, Supplier.name, [r.supplier_id for r in rows])
        entries = await labels(StockEntry, StockEntry.entry_code, [r.entry_id for r in rows])
        vids = {r.variant_id for r in rows if r.variant_id}
        variants = {v.id: v for v in (await self.db.execute(select(ProductVariant).where(
            ProductVariant.id.in_(vids), ProductVariant.tenant_id == tenant_id))).scalars().all()} if vids else {}
        out = []
        for r in rows:
            v = variants.get(r.variant_id)
            out.append({
                "product_name": names.get(r.product_id),
                "variant_label": (" · ".join(x for x in (v.color, v.size) if x) or None) if v else None,
                "variant_code": v.display_code if v else None,
                "supplier_name": suppliers.get(r.supplier_id),
                "entry_code": entries.get(r.entry_id),
            })
        return out

    async def defective_pending(self, *, tenant_id: int) -> List[dict]:
        """Peças com defeito devolvidas por clientes que ainda não foram enviadas ao fornecedor."""
        items = (await self.db.execute(select(ReturnItem).where(
            ReturnItem.tenant_id == tenant_id, ReturnItem.restock == False, ReturnItem.is_active == True  # noqa: E712
        ).order_by(ReturnItem.id.desc()))).scalars().all()
        # a peça veio de um lote: dele saem o fornecedor e a entrada que a tela mostra
        sale_items = {s.id: s for s in (await self.db.execute(select(SaleItem).where(
            SaleItem.id.in_({ri.sale_item_id for ri in items}), SaleItem.tenant_id == tenant_id))).scalars().all()} if items else {}
        out, refs = [], []
        for ri in items:
            sent = sum(r.quantity for r in (await self.db.execute(select(SupplierReturn).where(
                SupplierReturn.return_item_id == ri.id, SupplierReturn.status != "rejected"))).scalars().all())
            left = ri.quantity_returned - sent
            if left > 0:
                out.append({"return_item_id": ri.id, "product_id": ri.product_id, "variant_id": ri.variant_id,
                            "quantity_pending": left, "unit_cost": float(ri.unit_cost), "returned_at": ri.created_at})
                src = ((getattr(sale_items.get(ri.sale_item_id), "sale_sources", None) or {}).get("sources") or [{}])[0]
                refs.append((ri, src.get("entry_item_id")))
        lots = {i.id: i for i in (await self.db.execute(select(EntryItem).where(
            EntryItem.id.in_({e for _, e in refs if e}), EntryItem.tenant_id == tenant_id))).scalars().all()} if refs else {}
        entry_sup = dict((await self.db.execute(select(StockEntry.id, StockEntry.supplier_id).where(
            StockEntry.id.in_({i.entry_id for i in lots.values()}), StockEntry.tenant_id == tenant_id))).all()) if lots else {}
        views = []
        for ri, eid in refs:
            lot = lots.get(eid)
            views.append(SimpleNamespace(product_id=ri.product_id, variant_id=ri.variant_id, entry_id=lot.entry_id if lot else None,
                                         supplier_id=(lot.supplier_id or entry_sup.get(lot.entry_id)) if lot else None))
        for row, extra in zip(out, await self.describe(views, tenant_id=tenant_id)):
            row.update(extra)
        return out

    async def _sync(self, product_id: Optional[int], tenant_id: int) -> None:
        if not product_id:
            return
        try:
            await InventoryService(self.db).rebuild_product_from_fifo(product_id, tenant_id=tenant_id)
        except Exception as e:  # sincronização do saldo não derruba a operação
            print(f"[Inventory Sync] Falha ao sincronizar produto {product_id}: {e}")
