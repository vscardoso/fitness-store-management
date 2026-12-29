"""Prejuízo de peça: o que se perdeu ou estragou sai do estoque E vira gasto da loja, na mesma gravação.

Regra do Victor (29/12/2026): peça que está na loja não é prejuízo. Então a peça que virou prejuízo não fica à venda, e a peça que
aparece de volta apaga o gasto e volta ao estoque (excluir o lançamento faz as duas coisas).

Como o lançamento sabe de onde a peça saiu, sem coluna nova:
 - avulso: o livro do estoque (`entry_item_events`) guarda a saída com motivo "perda" e ref "expense:<id>";
 - envio condicional: a peça já tinha saído do estoque no envio; o item do envio guarda os lotes de onde ela veio (`fifo_sources`).
"""
import re
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.conditional_shipment import ConditionalShipment, ConditionalShipmentItem
from app.models.entry_item import EntryItem
from app.models.entry_item_event import EntryItemEvent
from app.models.expense import Expense
from app.models.product import Product
from app.models.product_variant import ProductVariant
from app.models.stock_entry import StockEntry
from app.repositories.entry_item_repository import EntryItemRepository
from app.schemas.expense import StockLossCreate
from app.services.stock_ledger import stock_reason
from app.services.stock_lock import lock_entry_items, lock_stock
from app.services.stock_writeoff_service import StockWriteoffService

DAMAGED_KIND = "Peça danificada"          # começo da descrição do lançamento de peça danificada (envio condicional)
_items = EntryItemRepository()


def brl(value) -> str:
    return "R$ " + f"{Decimal(str(value)):,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def _pieces(n: int) -> str:
    return f"{n} peça" if n == 1 else f"{n} peças"


def _ref(expense_id: int) -> str:
    return f"expense:{expense_id}"


class StockLossService:
    def __init__(self, db: AsyncSession):
        self.db = db

    # ───────────────────────── registrar ─────────────────────────

    async def register(self, tenant_id: int, data: StockLossCreate, *, user_id: Optional[int], user_name: Optional[str]) -> Expense:
        """Grava o gasto e, se a peça ainda está contada no estoque, tira do estoque. Tudo ou nada."""
        from app.services.expense_service import ExpenseService

        product = (await self.db.execute(select(Product).where(
            Product.id == data.product_id, Product.tenant_id == tenant_id, Product.is_active == True))).scalars().first()  # noqa: E712
        if product is None:
            raise ValueError("Peça não encontrada")
        variant = await self._variant(tenant_id, data)
        category_id = await ExpenseService(self.db).stock_loss_category_id(tenant_id)
        if category_id is None:
            raise ValueError("Categoria de prejuízo indisponível")

        if data.take_from_stock:
            await lock_stock(self.db, variant_ids=[variant.id])       # antes de ler o saldo
            have = sum(i.quantity_remaining for i in await _items.get_available_for_variant(self.db, variant.id, tenant_id=tenant_id))
            if have < data.quantity:
                raise ValueError(
                    ("Esta peça está zerada no estoque" if have == 0 else f"O app tem só {_pieces(have)} desta no estoque")
                    + ". Confira a quantidade ou diga que ela já saiu do estoque.")

        label = " · ".join(str(x) for x in (variant.color, variant.size) if x)
        notes = [(data.notes or "").strip().replace("|", "/") or None, f"Produto ID: {product.id}", f"SKU: {variant.sku or product.sku}",
                 f"Cor e tamanho: {label}" if label else None, f"Quantidade perdida: {data.quantity}", f"Custo unitário: {brl(data.unit_cost)}"]
        expense = Expense(
            tenant_id=tenant_id, amount=(data.unit_cost * data.quantity).quantize(Decimal("0.01")),
            description=f"Prejuízo - {product.name}", expense_date=data.expense_date, notes=" | ".join(n for n in notes if n),
            is_recurring=False, category_id=category_id, created_by_name=user_name or None,
        )
        self.db.add(expense)
        await self.db.flush()
        if data.take_from_stock:
            await StockWriteoffService(self.db).write_off(
                tenant_id=tenant_id, user_id=user_id, reason="perda", note=(data.notes or "").strip() or None,
                merged={variant.id: data.quantity}, label="Prejuízo registrado", ledger_reason="perda", ref=_ref(expense.id))
        await self.db.commit()
        return expense

    async def _variant(self, tenant_id: int, data: StockLossCreate) -> ProductVariant:
        rows = (await self.db.execute(select(ProductVariant).where(
            ProductVariant.product_id == data.product_id, ProductVariant.tenant_id == tenant_id,
            ProductVariant.is_active == True))).scalars().all()  # noqa: E712
        if data.variant_id is not None:
            found = next((v for v in rows if v.id == data.variant_id), None)
            if found is None:
                raise ValueError("Cor e tamanho não encontrados nesta peça")
            return found
        if len(rows) == 1:
            return rows[0]
        raise ValueError("Escolha a cor e o tamanho da peça" if rows else "Peça sem cor e tamanho cadastrados")

    # ───────────────────────── a peça voltou ─────────────────────────

    async def lots_to_return(self, expense: Expense) -> List[Tuple[int, int]]:
        """[(lote, peças)] que voltam ao estoque se este prejuízo for desfeito. Vazio quando o lançamento não tirou peça nenhuma."""
        out: Dict[int, int] = {}
        for item_id, delta in (await self.db.execute(
            select(EntryItemEvent.entry_item_id, EntryItemEvent.delta).where(
                EntryItemEvent.tenant_id == expense.tenant_id, EntryItemEvent.ref == _ref(expense.id),
                EntryItemEvent.reason.in_(("perda", "perda_volta"))))).all():
            out[item_id] = out.get(item_id, 0) - int(delta)
        if not out:
            for src in await self._shipment_sources(expense):
                out[src["entry_item_id"]] = out.get(src["entry_item_id"], 0) + int(src["quantity_taken"])
        return [(k, v) for k, v in out.items() if v > 0]

    async def _shipment_sources(self, expense: Expense) -> list:
        """Lotes das peças perdidas ou danificadas num envio condicional (o texto do lançamento diz qual é o item do envio)."""
        if expense.category_id is None or "envio condicional #" not in (expense.description or ""):
            return []
        found = re.search(r"Item do envio: (\d+)", expense.notes or "")
        if not found:
            return []
        item = (await self.db.execute(
            select(ConditionalShipmentItem).join(ConditionalShipment, ConditionalShipment.id == ConditionalShipmentItem.shipment_id)
            .where(ConditionalShipmentItem.id == int(found.group(1)), ConditionalShipment.tenant_id == expense.tenant_id))).scalars().first()
        if item is None:
            return []
        from app.services.conditional_shipment import ConditionalShipmentService
        damaged = (expense.description or "").startswith(DAMAGED_KIND)
        skip = int(item.quantity_returned or 0) + int(item.quantity_kept or 0) + (int(item.quantity_lost or 0) if damaged else 0)
        return ConditionalShipmentService._slice_sources(item, skip, int((item.quantity_damaged if damaged else item.quantity_lost) or 0))

    async def pieces_out(self, expense: Expense) -> int:
        """Quantas peças este prejuízo mantém fora do estoque."""
        return sum(q for _item, q in await self.lots_to_return(expense))

    async def give_back(self, expense: Expense, user_id: Optional[int] = None) -> int:
        """Devolve ao estoque as peças deste prejuízo. Não faz commit: quem apaga o lançamento grava as duas coisas juntas."""
        lots = await self.lots_to_return(expense)
        if not lots:
            return 0
        rows = {i.id: i for i in (await self.db.execute(
            select(EntryItem).join(StockEntry, StockEntry.id == EntryItem.entry_id).where(
                EntryItem.id.in_([k for k, _q in lots]), EntryItem.tenant_id == expense.tenant_id,
                EntryItem.is_active == True, StockEntry.is_active == True))).scalars().all()}  # noqa: E712
        if len(rows) != len(lots):
            raise ValueError("A entrada de onde esta peça saiu foi excluída, então ela não tem para onde voltar. "
                             "Lance a peça numa entrada nova.")
        await lock_entry_items(self.db, rows.values())
        lots = await self.lots_to_return(expense)                     # dois toques em "desfazer": o segundo já não acha nada
        with stock_reason("perda_volta", user_id=user_id, ref=_ref(expense.id), note="prejuízo desfeito"):
            for item_id, qty in lots:
                await _items.increase_quantity(self.db, item_id, qty)
            await self.db.flush()
        from app.services.inventory_service import InventoryService
        for product_id in {i.product_id for i in rows.values() if i.product_id}:
            await InventoryService(self.db).rebuild_product_from_fifo(product_id, tenant_id=expense.tenant_id, commit=False)
        return sum(q for _item, q in lots)
