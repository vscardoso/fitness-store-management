"""
Serviço de devolução de vendas.
"""
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Dict, List, Optional
from sqlalchemy import select, and_, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.timezone import now_brazil, to_brazil_tz, BRAZIL_TZ
from app.models.sale import Sale, SaleItem, SaleStatus
from app.models.sale_return import SaleReturn, ReturnItem
from app.models.product import Product
from app.models.customer import Customer
from app.schemas.return_schema import (
    SaleReturnCreate,
    SaleReturnResponse,
    ReturnEligibilityResponse,
    ReturnableItemResponse,
    ReturnItemResponse,
)
from app.services.fifo_service import FIFOService
from app.services.stock_ledger import stock_reason
from app.services.inventory_service import InventoryService
from app.services.loyalty_service import LoyaltyService
from app.services.refund_split import POINTS, VOUCHER, paid_by_method, refund_parts, split_exchange
from app.services.stock_lock import lock_stock


# Prazo padrão para devolução em dias; cada loja pode mudar (stores.return_window_days)
MAX_RETURN_DAYS = 7


import logging

logger = logging.getLogger(__name__)

CENT = Decimal('0.01')


def line_paid_amount(item: SaleItem, sale: Sale) -> Decimal:
    """O que o cliente pagou pela LINHA: qtd x preço - desconto do item - parte do desconto geral (gravada na venda; em venda
    antiga, proporcional ao valor da linha)."""
    base = Decimal(str(item.quantity)) * Decimal(str(item.unit_price)) - Decimal(str(item.discount_amount or 0))
    from app.services.price_floor import general_discount_share
    base = base - general_discount_share(base, getattr(item, 'sale_discount_share', None), sale.subtotal, sale.discount_amount)
    return max(Decimal('0'), base).quantize(CENT)


def line_refund_amount(item: SaleItem, sale: Sale, quantity: int, returned_before: int, refunded_before: Decimal) -> Decimal:
    """Estorno de `quantity` peças da linha. A última devolução da linha estorna o que falta do pago (D-01):
    a soma dos estornos de uma linha nunca passa do que foi pago."""
    paid = line_paid_amount(item, sale)
    left = max(Decimal('0'), paid - refunded_before)
    if returned_before + quantity >= item.quantity:
        return left
    return min(left, (paid * Decimal(str(quantity)) / Decimal(str(item.quantity))).quantize(CENT))


class ReturnService:
    """Serviço para operações de devolução de vendas."""
    
    def __init__(self, db: AsyncSession):
        """
        Inicializa o serviço de devolução.
        
        Args:
            db: Sessão assíncrona do banco de dados
        """
        self.db = db
        self.fifo_service = FIFOService(db)
    
    async def _return_window(self, tenant_id: int) -> int:
        """Prazo de devolução da loja, em dias (padrão 7)."""
        from app.models.store import Store
        days = (await self.db.execute(select(Store.return_window_days).where(Store.id == tenant_id))).scalar()
        return int(days) if days is not None else MAX_RETURN_DAYS

    async def _allow_money_refund(self, tenant_id: int) -> bool:
        """A loja devolve dinheiro? (False: só troca de peça)."""
        from app.models.store import Store
        v = (await self.db.execute(select(Store.allow_money_refund).where(Store.id == tenant_id))).scalar()
        return True if v is None else bool(v)

    async def check_eligibility(
        self,
        sale_id: int,
        *,
        tenant_id: int,
        ignore_window: bool = False,
    ) -> ReturnEligibilityResponse:
        """
        Verifica se uma venda é elegível para devolução. `ignore_window` (estorno do admin) pula o prazo de troca.
        
        Regras:
        - Venda deve estar COMPLETED
        - Venda deve ter no máximo 7 dias
        - Venda não pode ter sido totalmente devolvida
        
        Args:
            sale_id: ID da venda
            tenant_id: ID do tenant
            
        Returns:
            ReturnEligibilityResponse com informações de elegibilidade
        """
        max_days = await self._return_window(tenant_id)

        # Buscar venda com itens
        query = select(Sale).where(
            and_(
                Sale.id == sale_id,
                Sale.tenant_id == tenant_id,
                Sale.is_active == True,
            )
        ).options(
            selectinload(Sale.items).selectinload(SaleItem.product),
            selectinload(Sale.returns).selectinload(SaleReturn.items),
        )
        
        result = await self.db.execute(query)
        sale = result.scalar_one_or_none()
        
        if not sale:
            return ReturnEligibilityResponse(
                sale_id=sale_id,
                sale_number="",
                sale_date=datetime.now(),
                days_since_sale=0,
                is_eligible=False,
                reason="Venda não encontrada",
                max_return_days=max_days,
                items=[],
            )
        
        # Calcular dias desde a venda (nunca negativo)
        # A data no banco está salva em UTC, converter para horário do Brasil
        if sale.created_at:
            # Assumir que a data no banco está em UTC
            from zoneinfo import ZoneInfo
            sale_date_utc = sale.created_at.replace(tzinfo=ZoneInfo("UTC"))
            sale_date_brazil = sale_date_utc.astimezone(BRAZIL_TZ).replace(tzinfo=None)
        else:
            sale_date_brazil = datetime.now()
        
        now = now_brazil().replace(tzinfo=None)
        days_since_sale = max(0, (now - sale_date_brazil).days)
        
        # Verificar status - permitir devolução para vendas concluídas ou parcialmente devolvidas
        if sale.status not in [SaleStatus.COMPLETED.value, SaleStatus.PARTIALLY_REFUNDED.value]:
            return ReturnEligibilityResponse(
                sale_id=sale.id,
                sale_number=sale.sale_number,
                sale_date=sale.created_at,
                days_since_sale=days_since_sale,
                is_eligible=False,
                reason={
                    "refunded": "Todas as peças desta venda já foram devolvidas ou trocadas.",
                    "cancelled": "Esta venda foi cancelada.",
                    "pending": "Esta venda ainda está aguardando pagamento: confirme ou cancele antes de devolver.",
                }.get(str(getattr(sale.status, "value", sale.status)).lower(), "Esta venda não pode receber devolução."),
                max_return_days=max_days,
                items=[],
            )
        
        # Verificar prazo de 7 dias
        if days_since_sale > max_days and not ignore_window:
            return ReturnEligibilityResponse(
                sale_id=sale.id,
                sale_number=sale.sale_number,
                sale_date=sale.created_at,
                days_since_sale=days_since_sale,
                is_eligible=False,
                reason=f"Prazo de devolução expirado. O prazo da loja é de {max_days} dias e esta venda tem {days_since_sale} dias.",
                max_return_days=max_days,
                items=[],
            )
        
        # Calcular quantidades e valores já devolvidos por item
        returned_quantities: Dict[int, int] = {}
        refunded_amounts: Dict[int, Decimal] = {}
        for sale_return in sale.returns:
            if sale_return.status == "completed":
                for return_item in sale_return.items:
                    returned_quantities[return_item.sale_item_id] = (
                        returned_quantities.get(return_item.sale_item_id, 0) + return_item.quantity_returned)
                    refunded_amounts[return_item.sale_item_id] = (
                        refunded_amounts.get(return_item.sale_item_id, Decimal('0')) + Decimal(str(return_item.refund_amount or 0)))
        
        # Construir lista de itens elegíveis (apenas itens ativos)
        # Cor/tamanho de cada item (para a pessoa saber qual peça está devolvendo)
        from app.models.product_variant import ProductVariant
        v_ids = [i.variant_id for i in sale.items if i.variant_id]
        variant_labels: Dict[int, str] = {}
        if v_ids:
            for v in (await self.db.execute(select(ProductVariant).where(ProductVariant.id.in_(v_ids)))).scalars().all():
                variant_labels[v.id] = " · ".join(x for x in (v.color, v.size) if x)
        returnable_items = []
        for item in sale.items:
            if not item.is_active:
                continue
            already_returned = returned_quantities.get(item.id, 0)
            available_for_return = item.quantity - already_returned
            
            if available_for_return > 0:
                # Valor máximo = o que o cliente pagou pelo que falta devolver (mesma conta do process_return)
                max_refund = line_refund_amount(item, sale, available_for_return, already_returned,
                                                refunded_amounts.get(item.id, Decimal('0')))
                
                returnable_items.append(ReturnableItemResponse(
                    sale_item_id=item.id,
                    product_id=item.product_id,
                    product_name=item.product.name if item.product else f"Produto {item.product_id}",
                    variant_id=item.variant_id,
                    variant_label=variant_labels.get(item.variant_id),
                    quantity_purchased=item.quantity,
                    quantity_already_returned=already_returned,
                    quantity_available_for_return=available_for_return,
                    unit_price=item.unit_price,
                    max_refund_amount=max_refund,
                ))
        
        # Verificar se há itens disponíveis para devolução
        if not returnable_items:
            return ReturnEligibilityResponse(
                sale_id=sale.id,
                sale_number=sale.sale_number,
                sale_date=sale.created_at,
                days_since_sale=days_since_sale,
                is_eligible=False,
                reason="Todos os itens desta venda já foram devolvidos.",
                max_return_days=max_days,
                items=[],
            )
        
        # Quanto ainda falta receber desta venda no crediário: é o teto do que o valor devolvido abate das parcelas
        # (a tela de troca usa para mostrar a mesma conta que o servidor vai fazer).
        from app.services.receivable_service import ReceivableService
        receivable_outstanding = await ReceivableService(self.db).outstanding_for_sale(tenant_id, sale.id)
        # Como a venda foi paga, fora o crediário: a tela diz quanto volta em dinheiro e quanto era vale ou pontos
        paid_parts = [{"method": m, "amount": a} for m, a in (await paid_by_method(self.db, sale.id)).items()]

        return ReturnEligibilityResponse(
            sale_id=sale.id,
            sale_number=sale.sale_number,
            sale_date=sale.created_at,
            days_since_sale=days_since_sale,
            is_eligible=True,
            reason=None,
            max_return_days=max_days,
            receivable_outstanding=receivable_outstanding,
            paid_parts=paid_parts,
            sale_total=Decimal(str(sale.total_amount or 0)),
            items=returnable_items,
        )
    
    async def process_return(
        self,
        sale_id: int,
        return_data: SaleReturnCreate,
        processed_by_id: int,
        *,
        tenant_id: int,
    ) -> SaleReturn:
        """
        Processa uma devolução parcial ou total.
        
        Processo:
        1. Validar elegibilidade
        2. Validar quantidades solicitadas
        3. Calcular valor do reembolso
        4. Devolver ao estoque via FIFO
        5. Estornar pontos de fidelidade (se aplicável)
        6. Criar registro de devolução
        7. Atualizar status da venda (se devolução total)
        
        Args:
            sale_id: ID da venda
            return_data: Dados da devolução
            processed_by_id: ID do usuário que está processando
            tenant_id: ID do tenant
            
        Returns:
            SaleReturn: Registro de devolução criado
            
        Raises:
            ValueError: Se validações falharem
        """
        try:
            # Trava a venda, as variações dela e as peças novas da troca ANTES de ler "quanto já voltou" e o saldo:
            # duas devoluções (ou devolução e cancelamento) da mesma venda se enfileiram em vez de passar juntas.
            await lock_stock(self.db, sale_ids=[sale_id])
            _rows = (await self.db.execute(
                select(SaleItem.variant_id, SaleItem.product_id).where(SaleItem.sale_id == sale_id, SaleItem.tenant_id == tenant_id)
            )).all()
            await lock_stock(
                self.db,
                variant_ids=[r[0] for r in _rows] + [i.replacement_variant_id for i in return_data.items]
                + [e.variant_id for e in return_data.extra_pieces],
                product_ids=[r[1] for r in _rows if not r[0]],
            )
            # 1. Verificar elegibilidade
            correction = bool(return_data.is_correction)   # estorno por erro de lançamento (o endpoint já exigiu admin)
            eligibility = await self.check_eligibility(sale_id, tenant_id=tenant_id, ignore_window=correction)
            
            if not eligibility.is_eligible:
                raise ValueError(eligibility.reason)
            
            # 2. Buscar venda completa
            query = select(Sale).where(
                and_(
                    Sale.id == sale_id,
                    Sale.tenant_id == tenant_id,
                )
            ).options(
                selectinload(Sale.items).selectinload(SaleItem.product),
                selectinload(Sale.customer),
            )
            
            result = await self.db.execute(query)
            sale = result.scalar_one()
            
            # 3. Validar e processar itens
            return_items_data = []
            total_refund = Decimal('0')
            items_to_return_to_stock = []
            exchange_lines: list = []
            allow_refund = True if correction else await self._allow_money_refund(tenant_id)
            
            # Calcular quantidades já devolvidas
            returned_quantities = await self._get_returned_quantities(sale_id)
            refunded_amounts = await self._get_refunded_amounts(sale_id)
            
            returned_before_request = dict(returned_quantities)
            for item_request in return_data.items:
                # Encontrar item da venda
                sale_item = next(
                    (i for i in sale.items if i.id == item_request.sale_item_id),
                    None
                )
                
                if not sale_item:
                    raise ValueError(f"Item {item_request.sale_item_id} não encontrado na venda")
                
                # Verificar quantidade disponível (conta as linhas anteriores do MESMO item neste corpo)
                already_returned = returned_quantities.get(sale_item.id, 0)
                available = sale_item.quantity - already_returned
                
                if item_request.quantity > available:
                    antes = returned_before_request.get(sale_item.id, 0)
                    pedido = item_request.quantity + (already_returned - antes)
                    raise ValueError(
                        f"Quantidade solicitada ({pedido}) excede o disponível ({sale_item.quantity - antes}) "
                        f"para o item {sale_item.product.name if sale_item.product else sale_item.product_id}"
                    )
                
                # Estorno = o que o cliente pagou por estas peças (desconto do item e da venda; a última da linha fecha o centavo)
                refund_amount = line_refund_amount(sale_item, sale, item_request.quantity, already_returned,
                                                   refunded_amounts.get(sale_item.id, Decimal('0')))
                returned_quantities[sale_item.id] = already_returned + item_request.quantity
                refunded_amounts[sale_item.id] = refunded_amounts.get(sale_item.id, Decimal('0')) + refund_amount
                
                total_refund += refund_amount

                # Troca: confere a peça nova (existe, é outra variação e tem estoque) ANTES de mexer em qualquer coisa
                if not item_request.replacement_variant_id and not allow_refund and not return_data.extra_pieces:
                    raise ValueError("Esta loja não devolve dinheiro: escolha a peça que o cliente leva no lugar.")
                if item_request.replacement_variant_id:
                    from app.models.product_variant import ProductVariant
                    rv = (await self.db.execute(select(ProductVariant).where(
                        ProductVariant.id == item_request.replacement_variant_id,
                        ProductVariant.tenant_id == tenant_id,
                        ProductVariant.is_active == True,  # noqa: E712
                    ))).scalar_one_or_none()
                    if not rv:
                        raise ValueError("A peça escolhida para a troca não foi encontrada")
                    if rv.id == sale_item.variant_id:
                        raise ValueError("Para trocar, escolha uma cor ou tamanho diferente da peça devolvida")
                    avail = await self.fifo_service.check_availability(
                        product_id=rv.product_id, quantity=item_request.quantity,
                        variant_id=rv.id, tenant_id=tenant_id,
                    )
                    if not avail["available"]:
                        raise ValueError(
                            f"Sem estoque da peça escolhida para a troca (disponível: {avail['total_available']}, "
                            f"necessário: {item_request.quantity})"
                        )
                    unit_price = Decimal(str(item_request.replacement_unit_price or rv.price))
                    exchange_lines.append({'variant': rv, 'unit_price': unit_price, 'quantity': item_request.quantity})
                
                # Preparar dados para devolução ao estoque
                # (restock=False: peça com defeito não volta ao estoque, mas a fonte FIFO recebe `quantity_defective`)
                items_to_return_to_stock.append({
                    'sale_item': sale_item,
                    'quantity': item_request.quantity,
                    'restock': bool(item_request.restock),
                    'ret_index': len(return_items_data),  # a linha da devolução abaixo (recebe o custo exato)
                })
                
                return_items_data.append({
                    'sale_item_id': sale_item.id,
                    'product_id': sale_item.product_id,
                    'variant_id': sale_item.variant_id,
                    'quantity_returned': item_request.quantity,
                    'unit_price': sale_item.unit_price,
                    'unit_cost': sale_item.unit_cost,
                    'refund_amount': refund_amount,
                    'restock': item_request.restock,
                    'replacement_variant_id': item_request.replacement_variant_id,
                })
            
            # 3.1 Peças a mais da troca (o cliente completa o valor com outras peças): confere cada uma e o estoque somado
            if return_data.extra_pieces:
                from app.models.product_variant import ProductVariant
                wanted: Dict[int, int] = {l['variant'].id: l['quantity'] for l in exchange_lines}
                for ex in return_data.extra_pieces:
                    rv = (await self.db.execute(select(ProductVariant).where(
                        ProductVariant.id == ex.variant_id, ProductVariant.tenant_id == tenant_id,
                        ProductVariant.is_active == True,  # noqa: E712
                    ))).scalar_one_or_none()
                    if not rv:
                        raise ValueError("Uma das peças escolhidas para a troca não foi encontrada")
                    wanted[rv.id] = wanted.get(rv.id, 0) + ex.quantity
                    avail = await self.fifo_service.check_availability(
                        product_id=rv.product_id, quantity=wanted[rv.id], variant_id=rv.id, tenant_id=tenant_id,
                    )
                    if not avail["available"]:
                        raise ValueError(
                            f"Sem estoque da peça escolhida para a troca (disponível: {avail['total_available']}, "
                            f"necessário: {wanted[rv.id]})"
                        )
                    exchange_lines.append({'variant': rv, 'unit_price': Decimal(str(ex.unit_price or rv.price)), 'quantity': ex.quantity})

            # 4. Devolver ao estoque via FIFO
            for item_data in items_to_return_to_stock:
                sale_item = item_data['sale_item']
                quantity = item_data['quantity']
                restock = item_data['restock']
                
                # Volta para as camadas FIFO de onde a peça saiu, da ÚLTIMA fonte para a primeira: depois da devolução o
                # estoque fica como se a venda tivesse sido menor (vender 30 e devolver 5 = vender 25). Cada fonte guarda
                # quanto já voltou (`quantity_returned`), senão a 2ª devolução da mesma venda reaproveitava a 1ª fonte.
                if sale_item.sale_sources and 'sources' in sale_item.sale_sources:
                    sources = [dict(src) for src in sale_item.sale_sources['sources']]
                    remaining_to_return = quantity
                    back_cost = Decimal('0')
                    for source in reversed(sources):
                        if remaining_to_return <= 0:
                            break
                        livre = (int(source['quantity_taken']) - int(source.get('quantity_returned', 0))
                                 - int(source.get('quantity_defective', 0)))
                        if livre <= 0:
                            continue
                        voltar = min(livre, remaining_to_return)
                        if restock:
                            with stock_reason("devolucao", ref=f"sale:{sale_item.sale_id}"):
                                await self.fifo_service.item_repo.increase_quantity(self.db, source['entry_item_id'], voltar)
                            source['quantity_returned'] = int(source.get('quantity_returned', 0)) + voltar
                            back_cost += Decimal(str(source.get('unit_cost', 0))) * voltar
                        else:
                            # defeito: a peça NÃO volta (estoque e quantity_returned intactos); só marca a fonte
                            source['quantity_defective'] = int(source.get('quantity_defective', 0)) + voltar
                        remaining_to_return -= voltar
                    if remaining_to_return > 0 and restock:
                        raise ValueError("A venda não tem mais peças para devolver ao estoque (fontes esgotadas)")
                    sale_item.sale_sources = {**sale_item.sale_sources, 'sources': sources}  # reatribui: o JSON só grava se mudar de objeto
                    # custo real das camadas para onde as peças voltaram (não o custo médio da venda): é o que o
                    # relatório abate do custo (app/services/money_ledger.py)
                    if restock:
                        return_items_data[item_data['ret_index']]['unit_cost'] = back_cost / quantity
                elif not restock:
                    pass  # venda antiga sem fontes FIFO: defeito segue como antes (nada a marcar)
                else:
                    # Venda antiga sem fontes FIFO: não pode devolver e deixar o estoque perder a peça sem avisar
                    raise ValueError("Esta venda não tem a origem das peças (FIFO) registrada; devolva pelo ajuste de estoque")

            # 5. Pontos de fidelidade (proporcional ao devolvido): tira os ganhos e devolve os que o cliente tinha usado
            if sale.customer_id:
                customer = (await self.db.execute(select(Customer).where(Customer.id == sale.customer_id))).scalar_one_or_none()
                if customer and sale.total_amount and sale.total_amount > 0:
                    ratio = min(Decimal('1'), Decimal(str(total_refund)) / Decimal(str(sale.total_amount)))
                    loyalty = LoyaltyService(self.db)
                    await loyalty.revoke(customer, sale.id, Decimal(str(sale.loyalty_points_earned or 0)) * ratio, tenant_id,
                                         note="Devolução")
                    # os pontos que a cliente tinha USADO voltam mais abaixo (6.3): numa troca eles continuam pagando a peça nova

            # 5.1 Total gasto do cliente é líquido: o que voltou sai (a troca soma a peça nova em _create_exchange_sale)
            if sale.customer_id:
                cust = (await self.db.execute(select(Customer).where(Customer.id == sale.customer_id))).scalar_one_or_none()
                if cust:
                    cust.total_spent = float(max(Decimal('0'), Decimal(str(cust.total_spent or 0)) - total_refund))

            # 6. Gerar número da devolução
            return_number = f"DEV-{now_brazil().strftime('%Y%m%d%H%M%S')}"
            
            # 7. Criar registro de devolução
            # 6.1 Crediário: o que voltou abate PRIMEIRO o que o cliente ainda deve desta venda (da última parcela para a
            # primeira), seja devolução seca ou troca; só o que sobrar vira dinheiro devolvido ou crédito nas peças novas.
            # Assim a venda original não continua cobrando a peça que voltou.
            from app.services.receivable_service import ReceivableService
            receivable_abated = await ReceivableService(self.db).abate_for_return(sale.id, total_refund)

            # 6.2 Troca: cria a venda com as peças novas na mesma transação. `net_amount` é o que o cliente paga agora
            # pelas peças novas (ou o que a loja devolve, se negativo) já descontado o crédito que sobrou do que voltou.
            exchange_sale = None
            net_amount = None
            points_kept = Decimal('0')   # pontos usados que continuam pagando a peça nova da troca
            paid = await paid_by_method(self.db, sale.id)
            back = refund_parts(paid, sale.total_amount, total_refund, receivable_abated)
            used, sale_total = Decimal(str(sale.loyalty_points_used or 0)), Decimal(str(sale.total_amount or 0))
            if paid.get(POINTS):
                points_used_back = used * back.get(POINTS, Decimal('0')) / paid[POINTS]
            else:   # venda antiga, com pontos usados e sem o pagamento em pontos gravado
                points_used_back = used * min(Decimal('1'), Decimal(str(total_refund)) / sale_total) if sale_total > 0 else Decimal('0')
            if exchange_lines:
                exchange_sale, net_amount, points_kept = await self._create_exchange_sale(
                    sale, exchange_lines, total_refund, return_data.settlement_method, processed_by_id, tenant_id,
                    allow_refund=allow_refund, credit_abated=receivable_abated, back=back, points_used_back=points_used_back,
                )

            # 6.3 Pontos usados na compra original: voltam para a cliente, menos os que ficaram pagando a peça nova. Antes a troca
            # devolvia os pontos E usava o valor deles como crédito: a cliente ficava com o dobro.
            if sale.customer_id and points_used_back - points_kept > 0:
                customer = (await self.db.execute(select(Customer).where(Customer.id == sale.customer_id))).scalar_one_or_none()
                if customer:
                    await LoyaltyService(self.db).restore(customer, sale.id, points_used_back - points_kept, tenant_id,
                                                          note="Devolução de compra paga com pontos")

            sale_return = SaleReturn(
                return_number=return_number,
                sale_id=sale.id,
                status="completed",
                reason=("Estorno por erro de lançamento: " + return_data.reason) if correction else return_data.reason,
                is_correction=correction,
                total_refund=float(total_refund),
                refund_method=return_data.refund_method or "original",
                receivable_abated=float(receivable_abated),
                exchange_sale_id=exchange_sale.id if exchange_sale else None,
                net_amount=float(net_amount) if net_amount is not None else None,
                settlement_method=return_data.settlement_method if exchange_sale else None,
                processed_by_id=processed_by_id,
                tenant_id=tenant_id,
                is_active=True,
            )
            self.db.add(sale_return)
            await self.db.flush()
            
            # 8. Criar itens da devolução
            for item_data in return_items_data:
                return_item = ReturnItem(
                    return_id=sale_return.id,
                    sale_item_id=item_data['sale_item_id'],
                    product_id=item_data['product_id'],
                    variant_id=item_data.get('variant_id'),
                    quantity_returned=item_data['quantity_returned'],
                    unit_price=float(item_data['unit_price']),
                    unit_cost=float(item_data['unit_cost']),
                    refund_amount=float(item_data['refund_amount']),
                    restock=item_data.get('restock', True),
                    replacement_variant_id=item_data.get('replacement_variant_id'),
                    tenant_id=tenant_id,
                    is_active=True,
                )
                self.db.add(return_item)
            
            # 9. Verificar se é devolução total ou parcial e atualizar status
            # Filtrar apenas itens ativos para evitar que soft-deleted inflacionem total_items
            active_items = [item for item in sale.items if item.is_active]
            total_items = sum(item.quantity for item in active_items)
            total_returned = sum(
                returned_before_request.get(item.id, 0) +
                sum(r['quantity_returned'] for r in return_items_data if r['sale_item_id'] == item.id)
                for item in active_items
            )
            
            # Atualizar status baseado na quantidade devolvida
            if total_returned >= total_items:
                # Devolução total
                sale.status = SaleStatus.REFUNDED.value
            elif total_returned > 0:
                # Devolução parcial
                sale.status = SaleStatus.PARTIALLY_REFUNDED.value
            
            await self.db.commit()
            from app.core.dashboard_cache import invalidate_dashboard_cache
            invalidate_dashboard_cache(tenant_id)  # início e relatórios mostram a devolução na hora

            # 10. Sincronizar inventário
            inv_sync = InventoryService(self.db)
            affected_products = {item['product_id'] for item in return_items_data}
            affected_products |= {l['variant'].product_id for l in exchange_lines}
            for product_id in affected_products:
                try:
                    await inv_sync.rebuild_product_from_fifo(product_id, tenant_id=tenant_id)
                except Exception as sync_err:
                    logger.exception("[Inventory Sync] Falha ao sincronizar produto %s", product_id)
                    from app.services.error_log_service import record_error
                    await record_error(
                        message=f"Falha ao sincronizar o estoque do produto {product_id} depois da devolução",
                        level="error", source="api", error_type="inventory_sync",
                        detail={"product_id": product_id, "sale_id": sale_id, "erro": str(sync_err)},
                        tenant_id=tenant_id, user_id=processed_by_id,
                    )
            
            # Recarregar com relacionamentos
            return await self._get_return_with_details(sale_return.id)
            
        except Exception as e:
            await self.db.rollback()
            raise e
    
    async def _create_exchange_sale(self, original, lines, total_refund, settlement_method, user_id, tenant_id, *, allow_refund=True,
                                    credit_abated=Decimal('0'), back=None, points_used_back=Decimal('0')):
        """
        Venda das peças novas de uma troca. Sem commit (faz parte da transação da devolução).

        Crédito: o valor do que voltou (`total_refund`) primeiro abateu as parcelas em aberto da venda original
        (`credit_abated`, já feito por quem chama); só o que sobrou (`total_refund - credit_abated`) é crédito nas peças novas.
        Dinheiro: a diferença (peças novas - crédito que sobrou) é paga NA HORA, como pagamento confirmado desta venda
        (dinheiro, PIX ou cartão, o que o cliente usar), então entra no caixa e nos relatórios por forma de pagamento.
        Receita: a venda nova soma o valor das peças novas e a devolução subtrai o que foi devolvido, então o
        resultado do dia já sai líquido. Diferença negativa só é aceita se a loja devolve dinheiro.
        Vale-compras e pontos que pagaram a peça devolvida continuam pagando a nova (viram pagamento desta venda) e não saem em
        dinheiro (`refund_split.split_exchange`).
        Devolve (venda, saldo, pontos que ficaram nesta venda): saldo > 0 o cliente pagou; saldo < 0 a loja devolveu.
        """
        import secrets
        from app.models.sale import Payment, PaymentMethod

        total_new = sum((l['unit_price'] * l['quantity'] for l in lines), Decimal('0'))
        net = total_new - (Decimal(str(total_refund)) - Decimal(str(credit_abated or 0)))
        back = back or {}
        split = split_exchange(back, total_new)
        if net < 0 and not allow_refund:
            raise ValueError(
                f"A peça nova vale R$ {(-net):.2f} a menos que a devolvida e esta loja não devolve dinheiro. "
                "Escolha uma peça de valor igual ou maior."
            )
        if settlement_method == "on_account":
            # Crediário: a diferença vira parcela a receber. Precisa de cliente e de diferença a pagar (não existe "devolver no crediário").
            if not original.customer_id:
                raise ValueError("Para pôr a diferença no crediário, a venda precisa ter cliente.")
            if net <= 0:
                raise ValueError("Não há diferença a pagar para pôr no crediário. Escolha como devolver ou pagar a diferença.")
        net = split["net"]
        points_kept = (points_used_back * split["points_used"] / back[POINTS]).quantize(CENT) if back.get(POINTS) else Decimal('0')
        stamp = now_brazil().strftime('%Y%m%d%H%M%S%f')[:17]
        sale = Sale(
            sale_number=f"VENDA-{stamp}-{secrets.token_hex(2)[:3].upper()}",
            customer_id=original.customer_id,
            seller_id=user_id,
            status=SaleStatus.COMPLETED.value,
            subtotal=float(total_new),
            discount_amount=0,
            tax_amount=0,
            total_amount=float(total_new),
            payment_method=settlement_method,
            notes=f"Troca da venda {original.sale_number}",
            loyalty_points_earned=0,
            loyalty_points_used=float(points_kept),
            tenant_id=tenant_id,
            is_active=True,
        )
        self.db.add(sale)
        await self.db.flush()

        for l in lines:
            rv = l['variant']
            sources = await self.fifo_service.process_sale(
                product_id=rv.product_id, quantity=l['quantity'], variant_id=rv.id, tenant_id=tenant_id,
                reason="troca_saida", ref=f"sale:{sale.id}",
            )
            cost = sum((Decimal(str(s['quantity_taken'])) * Decimal(str(s['unit_cost'])) for s in sources), Decimal('0'))
            # Nunca abaixo do custo: a peça nova da troca segue a mesma regra da venda (desfaz a troca inteira se recusar)
            from app.services.price_floor import below_cost_message, is_below_cost
            if is_below_cost(l['unit_price'] * l['quantity'], cost):
                from app.models.product import Product as _Product
                pname = (await self.db.execute(select(_Product.name).where(_Product.id == rv.product_id))).scalar_one_or_none()
                raise ValueError(below_cost_message(
                    f"A peça nova ({pname})" if pname else "A peça nova", l['quantity'], l['unit_price'] * l['quantity'],
                    has_discount=Decimal(str(rv.price or 0)) > l['unit_price'],
                ))
            # Peça nova com desconto: guarda o preço cheio e o desconto da linha (igual à venda comum), para o relatório e o
            # comprovante mostrarem o desconto; o subtotal e o total continuam sendo o que o cliente paga.
            list_price = Decimal(str(rv.price or 0))
            paid_unit = l['unit_price']
            unit_discount = (list_price - paid_unit) if list_price > paid_unit else Decimal('0')
            self.db.add(SaleItem(
                sale_id=sale.id, product_id=rv.product_id, variant_id=rv.id, quantity=l['quantity'],
                unit_price=float(paid_unit + unit_discount), unit_cost=float(cost / l['quantity']),
                subtotal=float(paid_unit * l['quantity']), discount_amount=float(unit_discount * l['quantity']),
                sale_sources={"sources": sources}, tenant_id=tenant_id, is_active=True,
            ))
        for method, amount in ((PaymentMethod.VOUCHER, split["voucher_used"]), (PaymentMethod.LOYALTY_POINTS, split["points_used"])):
            if amount > 0:
                self.db.add(Payment(
                    sale_id=sale.id, amount=float(amount), payment_method=method, installments=1, status='confirmed',
                    payment_reference=f"Da venda {original.sale_number}", tenant_id=tenant_id, is_active=True,
                ))
        if net > 0:
            self.db.add(Payment(
                sale_id=sale.id, amount=float(net), payment_method=PaymentMethod(settlement_method),
                installments=1, status='confirmed', tenant_id=tenant_id, is_active=True,
            ))
            if settlement_method == "on_account":
                from app.services.receivable_service import ReceivableService
                await ReceivableService(self.db).create_for_sale(
                    tenant_id=tenant_id, sale_id=sale.id, customer_id=original.customer_id, amount=net,
                    installments=1, first_due_date=None, interval_days=None, created_by=None,
                )
        if original.customer_id:
            customer = (await self.db.execute(select(Customer).where(Customer.id == original.customer_id))).scalar_one_or_none()
            if customer:
                points = await LoyaltyService(self.db).earn(
                    customer, sale.id, total_new - split["voucher_used"] - split["points_used"], tenant_id, note="Troca")
                sale.loyalty_points_earned = float(points)
                # a peça nova entra no total gasto (não conta como compra nova: é a mesma compra trocada)
                customer.total_spent = float(Decimal(str(customer.total_spent or 0)) + total_new)
        await self.db.flush()
        return sale, net, points_kept

    async def _get_refunded_amounts(self, sale_id: int) -> Dict[int, Decimal]:
        """Quanto já foi estornado por linha da venda (devoluções concluídas)."""
        rows = (await self.db.execute(
            select(ReturnItem.sale_item_id, ReturnItem.refund_amount).join(SaleReturn).where(
                SaleReturn.sale_id == sale_id, SaleReturn.status == "completed")
        )).all()
        out: Dict[int, Decimal] = {}
        for sid, amt in rows:
            out[sid] = out.get(sid, Decimal('0')) + Decimal(str(amt or 0))
        return out

    async def _get_returned_quantities(self, sale_id: int) -> Dict[int, int]:
        """
        Busca quantidades já devolvidas por item de uma venda.
        
        Args:
            sale_id: ID da venda
            
        Returns:
            Dict mapeando sale_item_id -> quantidade devolvida
        """
        query = select(ReturnItem).join(SaleReturn).where(
            and_(
                SaleReturn.sale_id == sale_id,
                SaleReturn.status == "completed",
            )
        )
        
        result = await self.db.execute(query)
        return_items = result.scalars().all()
        
        quantities = {}
        for item in return_items:
            if item.sale_item_id not in quantities:
                quantities[item.sale_item_id] = 0
            quantities[item.sale_item_id] += item.quantity_returned
        
        return quantities
    
    async def _get_return_with_details(self, return_id: int) -> SaleReturn:
        """
        Busca devolução com todos os relacionamentos.
        
        Args:
            return_id: ID da devolução
            
        Returns:
            SaleReturn com relacionamentos carregados
        """
        query = select(SaleReturn).where(SaleReturn.id == return_id).options(
            selectinload(SaleReturn.items).selectinload(ReturnItem.product),
            selectinload(SaleReturn.sale),
            selectinload(SaleReturn.processed_by),
        )
        
        result = await self.db.execute(query)
        sale_return = result.scalar_one()
        
        # Adicionar sale_number do relacionamento
        if sale_return.sale:
            sale_return.sale_number = sale_return.sale.sale_number
        
        # Adicionar nome do processador como atributo dinâmico
        if sale_return.exchange_sale_id:
            sale_return.exchange_sale_number = (await self.db.execute(
                select(Sale.sale_number).where(Sale.id == sale_return.exchange_sale_id)
            )).scalar()
        if sale_return.processed_by:
            sale_return.processed_by_name = sale_return.processed_by.full_name
        
        # Adicionar product_name aos itens
        for item in sale_return.items:
            if item.product:
                item.product_name = item.product.name
        
        return sale_return
    
    async def get_return_history(
        self,
        sale_id: int,
        *,
        tenant_id: int,
    ) -> List[SaleReturn]:
        """
        Busca histórico de devoluções de uma venda.
        
        Args:
            sale_id: ID da venda
            tenant_id: ID do tenant
            
        Returns:
            Lista de devoluções da venda
        """
        query = select(SaleReturn).where(
            and_(
                SaleReturn.sale_id == sale_id,
                SaleReturn.tenant_id == tenant_id,
            )
        ).options(
            selectinload(SaleReturn.items).selectinload(ReturnItem.product),
            selectinload(SaleReturn.sale),
            selectinload(SaleReturn.processed_by),
        ).order_by(SaleReturn.created_at.desc())
        
        result = await self.db.execute(query)
        returns = result.scalars().all()
        
        # Adicionar nomes aos itens
        for sale_return in returns:
            # Adicionar sale_number do relacionamento
            if sale_return.sale:
                sale_return.sale_number = sale_return.sale.sale_number
            if sale_return.processed_by:
                sale_return.processed_by_name = sale_return.processed_by.full_name
            for item in sale_return.items:
                if item.product:
                    item.product_name = item.product.name
        
        return returns
