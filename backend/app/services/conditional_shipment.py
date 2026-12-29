"""
Service para envios condicionais com regras de negócio.
"""
import logging
from typing import List, Optional
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, or_
from datetime import datetime, timedelta
from decimal import Decimal

from app.repositories.conditional_shipment import (
    ConditionalShipmentRepository,
    ConditionalShipmentItemRepository,
)
from app.repositories.product_repository import ProductRepository
from app.repositories.customer_repository import CustomerRepository
from app.models.conditional_shipment import ConditionalShipment, ConditionalShipmentItem
from app.models.expense import Expense, ExpenseCategory
from app.models.product import Product
from app.models.product_variant import ProductVariant
from app.models.sale import Sale, SaleItem, SaleStatus, PaymentMethod
from app.services.fifo_service import FIFOService
from app.services.stock_lock import lock_stock
from app.services.stock_loss_service import DAMAGED_KIND
from app.core.timezone import today_brazil
from app.schemas.conditional_shipment import (
    ConditionalShipmentCreate,
    ConditionalShipmentUpdate,
    ProcessReturnRequest,
    ConditionalShipmentItemUpdate,
)
from app.services.notification_scheduler import NotificationScheduler

logger = logging.getLogger(__name__)


class ConditionalShipmentService:
    """Service com regras de negócio para envios condicionais"""

    LOSS_EXPENSE_CATEGORY_NAME = "Perdas de Estoque"
    
    def __init__(self):
        self.shipment_repo = ConditionalShipmentRepository()
        self.item_repo = ConditionalShipmentItemRepository()

    @staticmethod
    async def _sync_inventory(db: AsyncSession, tenant_id: int, product_ids) -> None:
        """O total agregado do estoque (Inventory) acompanha o FIFO depois que o envio, a volta ou o cancelamento
        mexem nas peças. Sem isso o agregado ficava desatualizado (loja 2, 11/11/2026: Blusa Tule Plus mostrava 12 com 16 no
        FIFO) e o alerta de estoque baixo e o estoque atual de alguns detalhes saíam errados. Não derruba a operação."""
        from app.services.inventory_service import InventoryService
        svc = InventoryService(db)
        for pid in {p for p in product_ids if p}:
            try:
                await svc.rebuild_product_from_fifo(pid, tenant_id=tenant_id)
            except Exception as e:  # noqa: BLE001
                logger.warning("Sincronia do estoque do produto %s falhou depois do condicional: %s", pid, e)
    
    async def create_shipment(
        self,
        db: AsyncSession,
        tenant_id: int,
        user_id: int,
        shipment_data: ConditionalShipmentCreate,
    ) -> ConditionalShipment:
        """
        Cria envio condicional e reserva estoque.
        
        Args:
            db: Sessão do banco
            tenant_id: ID do tenant
            user_id: ID do usuário que está criando
            shipment_data: Dados do envio
            
        Returns:
            ConditionalShipment criado
            
        Raises:
            ValueError: Se não houver estoque suficiente
        """
        # Instanciar services
        fifo_service = FIFOService(db)
        product_repo = ProductRepository(db)

        # Trava as variações (ordem fixa) antes de ler o saldo: dois envios (ou um envio e uma venda) pela mesma peça se enfileiram
        await lock_stock(
            db,
            variant_ids=[i.variant_id for i in shipment_data.items],
            product_ids=[i.product_id for i in shipment_data.items if not i.variant_id],
        )

        # 0. Cliente, produto e variação precisam existir NA LOJA e combinar entre si
        customer = await CustomerRepository(db).get(db, shipment_data.customer_id, tenant_id=tenant_id)
        if not customer or getattr(customer, "is_active", True) is False:
            raise ValueError("Cliente não encontrado. Escolha um cliente cadastrado.")
        for item in shipment_data.items:
            product = await product_repo.get(db, item.product_id, tenant_id=tenant_id)
            if not product or getattr(product, "is_active", True) is False:
                raise ValueError("Um dos produtos não foi encontrado (pode ter sido excluído).")
            if item.variant_id:
                variant = (await db.execute(
                    select(ProductVariant).where(
                        ProductVariant.id == item.variant_id,
                        ProductVariant.product_id == item.product_id,
                        ProductVariant.tenant_id == tenant_id,
                        ProductVariant.is_active == True,  # noqa: E712
                    )
                )).scalar_one_or_none()
                if not variant:
                    raise ValueError(f"A variação escolhida não pertence ao produto {product.name} ou foi desativada.")

        # 1. Validar estoque disponível via FIFO (fonte de verdade). A mesma variação em mais de uma linha
        # soma: 3 + 3 de uma variação com 4 em estoque não passa, mesmo que cada linha passe sozinha.
        wanted: dict = {}
        for item in shipment_data.items:
            key = (item.product_id, item.variant_id)
            wanted[key] = wanted.get(key, 0) + item.quantity_sent
        for (product_id, variant_id), quantity in wanted.items():
            availability = await fifo_service.check_availability(
                product_id=product_id,
                quantity=quantity,
                variant_id=variant_id,
                tenant_id=tenant_id,
            )
            if not availability["available"]:
                product = await product_repo.get(db, product_id, tenant_id=tenant_id)
                product_name = product.name if product else str(product_id)
                raise ValueError(
                    f"Estoque insuficiente para {product_name}. "
                    f"Disponível: {availability['total_available']}, Solicitado: {quantity}"
                )

        # 2. Criar shipment (status PENDING)
        shipment = await self.shipment_repo.create_with_items(
            db, tenant_id, shipment_data, commit=False
        )

        # 3. Reservar estoque via FIFO — decrementa entry_items e armazena fontes para reverter
        for db_item in shipment.items:
            try:
                fifo_sources = await fifo_service.process_sale(
                    product_id=db_item.product_id,
                    quantity=db_item.quantity_sent,
                    variant_id=db_item.variant_id,
                    tenant_id=tenant_id,
                    reason="condicional_envio",
                )
                # Armazenar fontes FIFO para permitir reversão exata ao devolver
                db_item.fifo_sources = {"sources": fifo_sources}
            except Exception as e:
                await db.rollback()
                raise ValueError(f"Erro ao reservar estoque via FIFO: {str(e)}")

        product_ids = {i.product_id for i in shipment.items}
        try:
            await db.commit()
        except Exception:
            await db.rollback()
            raise
        await self._sync_inventory(db, tenant_id, product_ids)
        await db.refresh(shipment)

        # 4. NOVO: Criar notificações automáticas se departure_datetime ou return_datetime foram fornecidos
        if shipment.departure_datetime or shipment.return_datetime:
            await self._schedule_notifications(db, shipment)

        return shipment
    
    async def process_return(
        self,
        db: AsyncSession,
        shipment_id: int,
        tenant_id: int,
        user_id: int,
        return_data: ProcessReturnRequest,
    ) -> ConditionalShipment:
        """
        Processa devolução de itens e opcionalmente cria venda.
        
        Args:
            db: Sessão do banco
            shipment_id: ID do envio
            tenant_id: ID do tenant
            user_id: ID do usuário processando
            return_data: Dados da devolução
            
        Returns:
            ConditionalShipment atualizado
            
        Raises:
            ValueError: Se dados inválidos ou shipment não encontrado
        """
        # 1. Buscar shipment (com o envio e as variações travados: duas devoluções do mesmo envio não passam juntas)
        await self._lock_shipment(db, shipment_id)
        shipment = await self.shipment_repo.get_with_items(db, shipment_id, tenant_id)
        if not shipment:
            raise ValueError(f"Envio {shipment_id} não encontrado")
        product_ids = {i.product_id for i in shipment.items}   # lido agora: o objeto muda mais abaixo (update_status)
        
        # Importar enum
        from app.models.enums import ShipmentStatus

        # Validar status: permite processamento para envios enviados e atrasados
        allowed_processing_statuses = {ShipmentStatus.SENT.value, "OVERDUE"}
        if shipment.status not in allowed_processing_statuses:
            # User-friendly error messages
            if shipment.status == ShipmentStatus.PENDING.value:
                raise ValueError(
                    "Este envio ainda não foi enviado ao cliente. "
                    "Use a ação 'Marcar como Enviado' antes de processar a devolução."
                )
            elif ShipmentStatus.is_final_status(shipment.status):
                raise ValueError("Este envio já foi finalizado e não pode ser modificado.")
            else:
                raise ValueError(f"Status atual '{shipment.status}' não permite processamento de devolução.")
        
        # Instanciar service FIFO
        fifo_service = FIFOService(db)

        # Toda peça enviada precisa ter destino (ficou, voltou, danificou ou perdeu). Aceitar menos finalizava o
        # envio com peças sem destino: nem voltavam ao estoque nem viravam venda.
        shipment_items = {i.id: i for i in shipment.items}
        seen_ids = set()
        for upd in return_data.items:
            if upd.id not in shipment_items:
                raise ValueError(f"O item {upd.id} não pertence a este envio.")
            if upd.id in seen_ids:
                raise ValueError(f"O item {upd.id} foi informado mais de uma vez.")
            seen_ids.add(upd.id)
        for item_id, it in shipment_items.items():
            upd = next(u for u in return_data.items if u.id == item_id) if item_id in seen_ids else None
            if upd is None:
                raise ValueError("Informe o que aconteceu com todas as peças do envio antes de finalizar.")
            destino = upd.quantity_kept + upd.quantity_returned + upd.quantity_damaged + upd.quantity_lost
            if destino < it.quantity_sent:
                raise ValueError(
                    f"Faltam {it.quantity_sent - destino} peça(s) sem destino em um dos itens (enviadas {it.quantity_sent}, informadas {destino})."
                )
            if destino > it.quantity_sent:
                # recusa ANTES de mexer em qualquer item ou estoque
                raise ValueError(
                    f"Item {it.id}: total processado ({destino}) excede quantidade enviada ({it.quantity_sent})"
                )

        if return_data.payments and not any(u.quantity_kept > 0 for u in return_data.items):
            # recusa ANTES de mexer em qualquer item ou estoque
            raise ValueError("Nenhuma peça ficou com a cliente, então não há o que cobrar. Tire os pagamentos e finalize de novo.")

        # 2. Atualizar itens e devolver estoque
        total_kept = 0
        total_returned = 0
        total_damaged = 0
        total_lost = 0
        items_for_sale = []

        for item_update in return_data.items:
            # Encontrar item correspondente
            db_item = shipment_items[item_update.id]

            # Validar quantidades
            total_processed = (
                item_update.quantity_kept
                + item_update.quantity_returned
                + item_update.quantity_damaged
                + item_update.quantity_lost
            )
            if total_processed > db_item.quantity_sent:
                raise ValueError(
                    f"Item {db_item.id}: total processado ({total_processed}) "
                    f"excede quantidade enviada ({db_item.quantity_sent})"
                )
            
            # Atualizar item
            await self.item_repo.update_item(
                db,
                item_id=db_item.id,
                quantity_kept=item_update.quantity_kept,
                quantity_returned=item_update.quantity_returned,
                quantity_damaged=item_update.quantity_damaged,
                quantity_lost=item_update.quantity_lost,
                status=item_update.status,
                notes=item_update.notes,
            )
            
            # Devolver ao estoque os itens retornados via FIFO (restaura entry_items)
            if item_update.quantity_returned > 0 and db_item.fifo_sources:
                # Reverter apenas a proporção devolvida das fontes FIFO originais
                all_sources = db_item.fifo_sources.get("sources", [])
                returned_qty_remaining = item_update.quantity_returned
                sources_to_reverse = []
                for src in all_sources:
                    if returned_qty_remaining <= 0:
                        break
                    qty_to_restore = min(src["quantity_taken"], returned_qty_remaining)
                    sources_to_reverse.append({**src, "quantity_taken": qty_to_restore})
                    returned_qty_remaining -= qty_to_restore
                if sources_to_reverse:
                    await fifo_service.reverse_sale(sources_to_reverse, reason="condicional_volta")
            
            total_kept += item_update.quantity_kept
            total_returned += item_update.quantity_returned
            total_damaged += item_update.quantity_damaged
            total_lost += item_update.quantity_lost
            
            # Preparar itens para venda
            if item_update.quantity_kept > 0:
                items_for_sale.append({
                    "product_id": db_item.product_id,
                    "variant_id": db_item.variant_id,
                    "quantity": item_update.quantity_kept,
                    "unit_price": db_item.unit_price,
                    "unit_cost": self._avg_cost(self._kept_sources(db_item, item_update)) or self._fifo_unit_cost(db_item),
                    "sources": self._kept_sources(db_item, item_update),
                })

            tail = item_update.quantity_returned + item_update.quantity_kept
            if item_update.quantity_lost > 0:
                await self._create_loss_expense(
                    db=db,
                    tenant_id=tenant_id,
                    shipment=shipment,
                    db_item=db_item,
                    quantity_lost=item_update.quantity_lost,
                    notes=item_update.notes,
                    sources=self._slice_sources(db_item, tail, item_update.quantity_lost),
                )
            if item_update.quantity_damaged > 0:
                # A peça danificada não volta ao estoque: o custo dela é prejuízo da loja
                await self._create_loss_expense(
                    db=db,
                    tenant_id=tenant_id,
                    shipment=shipment,
                    db_item=db_item,
                    quantity_lost=item_update.quantity_damaged,
                    notes=item_update.notes,
                    kind=DAMAGED_KIND,
                    sources=self._slice_sources(db_item, tail + item_update.quantity_lost, item_update.quantity_damaged),
                )
        
        # 3. Determinar novo status baseado no resultado
        total_sent = shipment.total_items_sent

        if total_kept == total_sent:
            # Cliente ficou com TUDO → Venda 100%
            new_status = ShipmentStatus.COMPLETED_FULL_SALE.value
        elif total_kept > 0:
            # Cliente ficou com ALGUNS e devolveu OUTROS → Venda parcial
            new_status = ShipmentStatus.COMPLETED_PARTIAL_SALE.value
        elif total_returned + total_damaged + total_lost == total_sent:
            # Cliente não comprou nada → devolveu, danificou ou perdeu tudo
            new_status = ShipmentStatus.RETURNED_NO_SALE.value
        else:
            # Fallback (não deveria acontecer)
            new_status = ShipmentStatus.SENT.value
        
        shipment = await self.shipment_repo.update_status(
            db, shipment_id, tenant_id, new_status, commit=False
        )
        
        # Atualizar timestamps baseado no status final
        current_time = datetime.utcnow()
        shipment.returned_at = current_time
        
        # Se foi finalizado (qualquer status COMPLETED ou RETURNED), marcar como concluído
        if ShipmentStatus.is_final_status(new_status):
            shipment.completed_at = current_time
        
        if return_data.notes:
            shipment.notes = (shipment.notes or "") + f"\n[Devolução] {return_data.notes}"
        
        # 4. Criar venda AUTOMATICAMENTE se houver itens mantidos (comprados)
        # MUDANÇA: Sempre cria venda quando houver produtos comprados, independente de create_sale
        # Isso garante que toda compra seja registrada como venda imediatamente
        created_sale = None
        if items_for_sale:
            created_sale = await self._create_sale_from_shipment(
                db, shipment, tenant_id, user_id, items_for_sale, return_data
            )
            created_sale_id, created_sale_number = created_sale.id, created_sale.sale_number

        # Um único commit: itens, estoque devolvido, perdas, status e venda juntos (ou nada)
        await db.commit()
        await self._sync_inventory(db, tenant_id, product_ids)
        if created_sale is not None:
            from app.core.dashboard_cache import invalidate_dashboard_cache
            invalidate_dashboard_cache(tenant_id)  # a venda do condicional aparece no início na hora
        await db.refresh(shipment)
        if created_sale is not None:
            shipment._created_sale_id = created_sale_id
            shipment._created_sale_number = created_sale_number
        return shipment

    async def _lock_shipment(self, db: AsyncSession, shipment_id: int) -> None:
        """Trava o envio e as variações dele (ordem fixa) antes de ler status e saldo."""
        await lock_stock(db, shipment_ids=[shipment_id])
        rows = (await db.execute(
            select(ConditionalShipmentItem.variant_id, ConditionalShipmentItem.product_id)
            .where(ConditionalShipmentItem.shipment_id == shipment_id)
        )).all()
        await lock_stock(db, variant_ids=[r[0] for r in rows], product_ids=[r[1] for r in rows if not r[0]])

    async def _create_loss_expense(
        self,
        db: AsyncSession,
        tenant_id: int,
        shipment: ConditionalShipment,
        db_item,
        quantity_lost: int,
        notes: str | None,
        kind: str = "Perda de item",
        sources: list | None = None,
    ) -> None:
        category = await self._get_or_create_loss_category(db)
        product_name, unit_cost = await self._get_item_loss_cost_context(db, db_item.product_id, db_item.variant_id)

        # O custo real é o da peça que saiu do estoque (FIFO, custo posto); só sem ele usa o cadastro e, por último, o preço
        fifo_cost = self._avg_cost(sources) if sources else self._fifo_unit_cost(db_item)
        if fifo_cost > 0:
            unit_cost = Decimal(str(fifo_cost))
        if unit_cost <= 0:
            unit_cost = Decimal(str(db_item.unit_price))

        expense_amount = (unit_cost * Decimal(quantity_lost)).quantize(Decimal("0.01"))
        description = f"{kind} em envio condicional #{shipment.id} - {product_name}"

        expense_notes_parts = [
            f"Cliente: {shipment.customer_id}",
            f"Item do envio: {db_item.id}",
            f"Quantidade perdida: {quantity_lost}",
            f"Custo unitário: {unit_cost}",
        ]
        if notes:
            expense_notes_parts.append(f"Observações: {notes}")

        expense = Expense(
            tenant_id=tenant_id,
            amount=expense_amount,
            description=description,
            expense_date=today_brazil(),   # em UTC, a perda fechada depois das 21h caía no dia seguinte (e no mês seguinte)
            notes=" | ".join(expense_notes_parts),
            is_recurring=False,
            recurrence_day=None,
            category_id=category.id if category else None,
        )
        db.add(expense)

    @staticmethod
    def _fifo_unit_cost(db_item) -> float:
        """Custo médio por peça das fontes FIFO reservadas no envio (0 se não houver)."""
        sources = (db_item.fifo_sources or {}).get("sources", []) if db_item.fifo_sources else []
        qty = sum(int(s.get("quantity_taken", 0)) for s in sources)
        if qty <= 0:
            return 0.0
        return sum(int(s.get("quantity_taken", 0)) * float(s.get("unit_cost", 0) or 0) for s in sources) / qty

    @staticmethod
    def _slice_sources(db_item, skip: int, take: int) -> list:
        """Fontes FIFO do trecho [skip, skip+take) das peças enviadas: devolvidas saem pela frente, depois ficadas, depois o resto."""
        out = []
        for src in ((db_item.fifo_sources or {}).get("sources", []) if db_item.fifo_sources else []):
            q = int(src.get("quantity_taken", 0))
            cut = min(q, skip)
            skip -= cut
            q -= cut
            if q > 0 and take > 0:
                use = min(q, take)
                out.append({**src, "quantity_taken": use})
                take -= use
        return out

    @staticmethod
    def _avg_cost(sources: list) -> float:
        qty = sum(int(s.get("quantity_taken", 0)) for s in sources)
        if qty <= 0:
            return 0.0
        return sum(int(s.get("quantity_taken", 0)) * float(s.get("unit_cost", 0) or 0) for s in sources) / qty

    @staticmethod
    def _kept_sources(db_item, item_update) -> list:
        """Fontes FIFO das peças que ficaram: o que sobra depois de tirar as devolvidas (que reverteram pela frente)."""
        sources = [dict(s) for s in ((db_item.fifo_sources or {}).get("sources", []) if db_item.fifo_sources else [])]
        skip = item_update.quantity_returned
        rest = []
        for src in sources:
            take = min(int(src.get("quantity_taken", 0)), skip)
            skip -= take
            left = int(src.get("quantity_taken", 0)) - take
            if left > 0:
                rest.append({**src, "quantity_taken": left})
        kept, need = [], item_update.quantity_kept
        for src in rest:
            if need <= 0:
                break
            q = min(src["quantity_taken"], need)
            kept.append({**src, "quantity_taken": q})
            need -= q
        return kept

    async def _get_or_create_loss_category(self, db: AsyncSession) -> ExpenseCategory:
        stmt = select(ExpenseCategory).where(
            ExpenseCategory.name == self.LOSS_EXPENSE_CATEGORY_NAME,
            ExpenseCategory.is_active == True,
            ExpenseCategory.tenant_id.is_(None),
        )
        result = await db.execute(stmt)
        category = result.scalar_one_or_none()
        if category:
            return category

        category = ExpenseCategory(
            tenant_id=None,
            name=self.LOSS_EXPENSE_CATEGORY_NAME,
            color="#e74c3c",
            icon="warning-outline",
        )
        db.add(category)
        await db.flush()
        return category

    async def _get_item_loss_cost_context(
        self,
        db: AsyncSession,
        product_id: int,
        variant_id: int | None,
    ) -> tuple[str, Decimal]:
        product_result = await db.execute(
            select(Product.name).where(Product.id == product_id)
        )
        product_name = product_result.scalar_one_or_none() or f"Produto #{product_id}"

        if variant_id:
            variant_result = await db.execute(
                select(ProductVariant.cost_price).where(ProductVariant.id == variant_id)
            )
            variant_cost = variant_result.scalar_one_or_none()
            if variant_cost is not None:
                return product_name, Decimal(str(variant_cost))

        fallback_cost_result = await db.execute(
            select(ProductVariant.cost_price)
            .where(ProductVariant.product_id == product_id, ProductVariant.is_active == True)
            .order_by(ProductVariant.id.asc())
            .limit(1)
        )
        fallback_cost = fallback_cost_result.scalar_one_or_none()
        if fallback_cost is not None:
            return product_name, Decimal(str(fallback_cost))

        return product_name, Decimal("0.00")
    
    async def _create_sale_from_shipment(
        self,
        db: AsyncSession,
        shipment: ConditionalShipment,
        tenant_id: int,
        user_id: int,
        items: List[dict],
        return_data: ProcessReturnRequest,
    ) -> Sale:
        """
        Cria a venda das peças que a cliente ficou PELO MESMO CAMINHO DA VENDA DO PDV (`SaleService.create_sale`):
        várias formas de pagamento, parcelas do crédito, crediário (parcelas a receber), pontos de fidelidade, troco em
        dinheiro, desconto por forma de pagamento, piso de preço e fidelidade são o mesmo código, não uma cópia.
        A única diferença é que as peças já saíram do estoque quando o envio foi montado: o PDV usa as fontes FIFO
        guardadas no envio (`reserved_sources`) em vez de baixar de novo, e a venda fica na transação de quem chama.

        Sem `payments` na requisição (app antigo), vale `payment_method` para o total, como antes.
        """
        from decimal import ROUND_HALF_UP
        from app.schemas.sale import PaymentCreate, SaleCreate, SaleItemCreate
        from app.services.payment_discount_service import PaymentDiscountService
        from app.services.sale_service import SaleService

        cent = Decimal("0.01")
        sale_items = [
            SaleItemCreate(
                product_id=i["product_id"],
                variant_id=i.get("variant_id"),
                quantity=i["quantity"],
                unit_price=Decimal(str(i["unit_price"])),
                discount_amount=Decimal("0"),
            )
            for i in items
        ]
        goods = sum((si.unit_price * si.quantity for si in sale_items), Decimal("0")).quantize(cent, ROUND_HALF_UP)
        manual_discount = Decimal(str(return_data.discount_amount or 0)).quantize(cent, ROUND_HALF_UP)

        payments = list(return_data.payments or [])
        if not payments:
            # app antigo: uma forma só para o total, já com o desconto da forma de pagamento (o PDV confere o total exato)
            method = return_data.payment_method or PaymentMethod.PIX
            amount = max(Decimal("0"), goods - manual_discount)
            try:
                calc = await PaymentDiscountService(db).calculate_discount(
                    tenant_id=tenant_id, payment_method=getattr(method, "value", method), amount=amount,
                )
                amount = amount - Decimal(str(calc.discount_amount))
            except Exception:  # noqa: BLE001  (sem regra de desconto: segue sem)
                pass
            payments = [PaymentCreate(amount=amount, payment_method=method)]

        sale_data = SaleCreate(
            customer_id=shipment.customer_id,
            payment_method=max(payments, key=lambda p: p.amount).payment_method,
            discount_amount=manual_discount,
            tax_amount=Decimal("0"),
            notes=f"Venda automática - Envio Condicional #{shipment.id}",
            items=sale_items,
            payments=payments,
        )
        return await SaleService(db).create_sale(
            sale_data,
            user_id,
            tenant_id=tenant_id,
            reserved_sources=[list(i.get("sources") or []) for i in items],
            commit=False,
            sale_number_prefix="VENDA-CS",
            loyalty_note="Condicional",
            check_line_price_floor=False,   # preço combinado com a cliente quando o envio saiu (como era antes da unificação)
        )

    async def mark_as_sent(
        self,
        db: AsyncSession,
        shipment_id: int,
        tenant_id: int,
        user_id: int,
        carrier: Optional[str] = None,
        tracking_code: Optional[str] = None,
        sent_notes: Optional[str] = None,
    ) -> ConditionalShipment:
        """
        Marca envio como SENT (saiu da loja).

        Args:
            db: Sessão do banco
            shipment_id: ID do envio
            tenant_id: ID do tenant
            user_id: ID do usuário
            carrier: Transportadora (opcional)
            tracking_code: Código de rastreio (opcional)
            sent_notes: Observações do envio (opcional)

        Returns:
            ConditionalShipment atualizado

        Raises:
            ValueError: Se envio não está PENDING
        """
        shipment = await self.shipment_repo.get_with_items(db, shipment_id, tenant_id)
        if not shipment:
            raise ValueError(f"Envio {shipment_id} não encontrado")

        if shipment.status != "PENDING":
            if shipment.status == "SENT":
                raise ValueError("Este envio já foi marcado como enviado anteriormente.")
            elif shipment.status == "COMPLETED":
                raise ValueError("Este envio já foi concluído.")
            elif shipment.status == "CANCELLED":
                raise ValueError("Este envio foi cancelado e não pode ser enviado.")
            else:
                raise ValueError(
                    f"Não é possível marcar como enviado. "
                    f"Status atual: {shipment.status}. Apenas envios PENDING podem ser enviados."
                )

        # CORRIGIDO: Calcular deadline usando return_datetime se disponível
        deadline_datetime = None

        # Prioridade 1: Usar return_datetime se foi fornecido (campo moderno)
        if shipment.return_datetime:
            deadline_datetime = shipment.return_datetime
        # Prioridade 2: Calcular com base em departure_datetime + deadline_value
        elif shipment.departure_datetime and shipment.deadline_value:
            if shipment.deadline_type == "days":
                deadline_datetime = shipment.departure_datetime + timedelta(days=shipment.deadline_value)
            elif shipment.deadline_type == "hours":
                deadline_datetime = shipment.departure_datetime + timedelta(hours=shipment.deadline_value)
        # Fallback: Usar método legacy (baseado em sent_at)
        else:
            if shipment.deadline_type == "days":
                deadline_datetime = datetime.utcnow() + timedelta(days=shipment.deadline_value)
            elif shipment.deadline_type == "hours":
                deadline_datetime = datetime.utcnow() + timedelta(hours=shipment.deadline_value)

        # Atualizar shipment
        shipment.status = "SENT"
        shipment.sent_at = datetime.utcnow()
        shipment.deadline = deadline_datetime

        # Se não tinha departure_datetime, definir como agora
        if not shipment.departure_datetime:
            shipment.departure_datetime = datetime.utcnow()

        if carrier:
            shipment.carrier = carrier
        if tracking_code:
            shipment.tracking_code = tracking_code

        # Adicionar informações de envio às notas
        notes_parts = []
        if carrier:
            notes_parts.append(f"Transportadora: {carrier}")
        if tracking_code:
            notes_parts.append(f"Rastreio: {tracking_code}")
        if sent_notes:
            notes_parts.append(sent_notes)

        if notes_parts:
            # Converter UTC para BRT (GMT-3)
            brt_time = datetime.utcnow() - timedelta(hours=3)
            shipment.notes = (shipment.notes or "") + f"\n[Enviado em {brt_time.strftime('%d/%m/%Y %H:%M')}]\n" + "\n".join(notes_parts)

        await db.commit()
        await db.refresh(shipment)

        # NOVO: Criar/atualizar notificações após marcar como enviado
        if shipment.departure_datetime or shipment.return_datetime:
            await self._schedule_notifications(db, shipment)

        return shipment

    async def _schedule_notifications(self, db: AsyncSession, shipment: ConditionalShipment):
        """
        Cria notificações automáticas baseadas em departure_datetime e return_datetime.

        Este método garante que o sistema notifique o usuário:
        - 5 minutos antes da saída (departure_datetime)
        - 15 minutos antes do retorno previsto (return_datetime)

        As notificações são enviadas pelo ConditionalNotificationService via endpoint de cron.
        """
        # Importar aqui para evitar import circular
        from app.services.conditional_notification_service import ConditionalNotificationService

        notification_service = ConditionalNotificationService()

        # As notificações são checadas pelo endpoint /sla/check-notifications
        # que roda a cada 1 minuto via cron
        # Não precisamos criar registros aqui, apenas garantir que as datas estão corretas
        # O check_and_send_sla_notifications() vai buscar os envios e enviar notificações

        # Log para debug
        import logging
        logger = logging.getLogger(__name__)
        logger.info(
            f"Notificações agendadas para envio #{shipment.id}: "
            f"departure={shipment.departure_datetime}, return={shipment.return_datetime}"
        )

    async def cancel_shipment(
        self,
        db: AsyncSession,
        shipment_id: int,
        tenant_id: int,
        user_id: int,
        reason: str,
    ) -> ConditionalShipment:
        """
        Cancela envio e devolve estoque.
        
        Args:
            db: Sessão do banco
            shipment_id: ID do envio
            tenant_id: ID do tenant
            user_id: ID do usuário
            reason: Motivo do cancelamento
            
        Returns:
            ConditionalShipment cancelado
        """
        await self._lock_shipment(db, shipment_id)
        shipment = await self.shipment_repo.get_with_items(db, shipment_id, tenant_id)
        if not shipment:
            raise ValueError(f"Envio {shipment_id} não encontrado")
        product_ids = {i.product_id for i in shipment.items}   # lido agora: update_status devolve outro objeto
        
        if shipment.status not in ["PENDING", "SENT", "OVERDUE"]:
            if shipment.status == "COMPLETED":
                raise ValueError(
                    "Este envio já foi concluído com venda gerada. "
                    "Não é possível cancelar. Entre em contato com o suporte se necessário."
                )
            elif shipment.status == "CANCELLED":
                raise ValueError("Este envio já foi cancelado anteriormente.")
            elif shipment.status == "PARTIAL_RETURN":
                raise ValueError(
                    "Este envio já teve devolução parcial processada. "
                    "Não é possível cancelar neste estágio. Finalize a devolução normalmente."
                )
            else:
                raise ValueError(f"Status '{shipment.status}' não permite cancelamento.")
        
        # Devolve ao FIFO exatamente o que o envio reservou (restaura entry_items; o inventário deriva deles)
        fifo_service = FIFOService(db)
        try:
            for item in shipment.items:
                quantity_to_return = item.quantity_sent - item.quantity_kept - item.quantity_returned
                if quantity_to_return <= 0 or not item.fifo_sources:
                    continue

                sources_to_reverse = []
                remaining = quantity_to_return
                for src in item.fifo_sources.get("sources", []):
                    if remaining <= 0:
                        break
                    qty = min(src["quantity_taken"], remaining)
                    sources_to_reverse.append({**src, "quantity_taken": qty})
                    remaining -= qty
                if sources_to_reverse:
                    await fifo_service.reverse_sale(sources_to_reverse, reason="condicional_volta")
                # a peça voltou ao estoque: marca no próprio envio (antes ficava "enviada" e a tela dizia "1 pendente")
                item.quantity_returned = (item.quantity_returned or 0) + quantity_to_return
                item.status = "RETURNED"

            shipment = await self.shipment_repo.update_status(
                db, shipment_id, tenant_id, "CANCELLED", commit=False
            )
            shipment.notes = (shipment.notes or "") + f"\n[Cancelado] {reason}"
            await db.commit()
        except Exception:
            await db.rollback()
            raise
        await self._sync_inventory(db, tenant_id, product_ids)

        return shipment

    async def check_overdue_shipments(
        self,
        db: AsyncSession,
        tenant_id: int,
    ) -> List[ConditionalShipment]:
        """
        Verifica e atualiza envios atrasados.
        
        Args:
            db: Sessão do banco
            tenant_id: ID do tenant
            
        Returns:
            Lista de envios atrasados
        """
        overdue = await self.shipment_repo.get_overdue_shipments(db, tenant_id)
        
        # Atualizar status para OVERDUE
        for shipment in overdue:
            if shipment.status != "OVERDUE":
                shipment.status = "OVERDUE"
        
        if overdue:
            await db.commit()
        
        return overdue
    
    async def get_shipment_with_details(
        self,
        db: AsyncSession,
        shipment_id: int,
        tenant_id: int,
    ) -> Optional[dict]:
        """
        Retorna envio com dados completos (customer, products).
        
        Args:
            db: Sessão do banco
            shipment_id: ID do envio
            tenant_id: ID do tenant
            
        Returns:
            Dict com shipment e dados relacionados
        """
        shipment = await self.shipment_repo.get_with_items(db, shipment_id, tenant_id)
        if not shipment:
            return None
        
        # Instanciar repositories
        customer_repo = CustomerRepository(db)
        product_repo = ProductRepository(db)
        
        # Buscar customer
        customer = await customer_repo.get(db, shipment.customer_id, tenant_id=tenant_id)
        
        # Buscar produtos e variantes
        items_with_products = []
        for item in shipment.items:
            product = await product_repo.get(db, item.product_id, tenant_id=tenant_id)
            # Carregar variante se existir
            variant = None
            if item.variant_id:
                from app.repositories.product_variant_repository import ProductVariantRepository
                variant_repo = ProductVariantRepository()
                variant = await variant_repo.get(db, item.variant_id)
            items_with_products.append({
                "item": item,
                "product": product,
                "variant": variant,
            })
        
        return {
            "shipment": shipment,
            "customer": customer,
            "items": items_with_products,
        }
