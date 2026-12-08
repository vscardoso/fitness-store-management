"""
Repositório para operações de vendas (Sale).
"""
from app.core.timezone import br_day_end_utc, br_day_start_utc
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, List, Optional, Sequence
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.sale import Payment, PaymentMethod, Sale, SaleItem, SaleStatus
from app.models.receivable import Receivable, RECEIVABLE_CANCELED
from app.models.product import Product
from app.models.customer import Customer
from app.models.user import User
from app.models.product_variant import ProductVariant
from app.core.text_search import fold_text, folded
from app.repositories.base import BaseRepository


class SaleRepository(BaseRepository[Sale, Any, Any]):
    """Repositório para operações específicas de vendas."""
    
    def __init__(self, db: AsyncSession):
        super().__init__(Sale)
        self.db = db
    
    async def create(self, obj_in: dict, *, tenant_id: int | None = None) -> Sale:
        """Wrapper para criar venda."""
        return await super().create(self.db, obj_in, tenant_id=tenant_id)
    
    async def get_multi(
        self,
        *,
        skip: int = 0,
        limit: int = 100,
        include_relationships: bool = True,
        tenant_id: int | None = None,
    ) -> List[Sale]:
        """Lista vendas com paginação.
        Adiciona eager loading para evitar lazy-load async (MissingGreenlet) no retorno da API.
        """
        conditions = [Sale.is_active == True]
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)

        query = select(Sale).where(and_(*conditions)).order_by(desc(Sale.created_at)).offset(skip).limit(limit)

        if include_relationships:
            query = query.options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )

        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_by_date_range(
        self,
        start_date: date,
        end_date: date,
        include_relationships: bool = True,
        *,
        tenant_id: int | None = None,
        sale_number: str | None = None,
        skip: int = 0,
        limit: int = 100,
    ) -> Sequence[Sale]:
        """
        Busca vendas em um intervalo de datas.
        Compensa fuso UTC-3 (Brasil) estendendo end_date +1 dia no comparativo UTC.
        """
        # Brasil é UTC-3: meia-noite local = 03:00 UTC do mesmo dia
        # start_date 00:00 local = start_date 03:00 UTC
        # end_date   23:59 local = (end_date+1) 02:59 UTC → usamos (end_date+1) 03:00 UTC como limite exclusive
        UTC_OFFSET = timedelta(hours=3)
        start_dt = datetime.combine(start_date, datetime.min.time()) + UTC_OFFSET
        end_dt   = datetime.combine(end_date + timedelta(days=1), datetime.min.time()) + UTC_OFFSET

        conditions = [
            Sale.is_active == True,
            Sale.created_at >= start_dt,
            Sale.created_at < end_dt,
        ]

        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)

        if sale_number:
            conditions.append(Sale.sale_number.ilike(f"%{sale_number}%"))

        query = (
            select(Sale)
            .where(and_(*conditions))
            .order_by(desc(Sale.created_at))
            .offset(skip)
            .limit(limit)
        )
        
        if include_relationships:
            query = query.options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def list_filtered(
        self,
        *,
        tenant_id: int | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        customer_id: int | None = None,
        seller_id: int | None = None,
        status: SaleStatus | str | None = None,
        sale_number: str | None = None,
        q: str | None = None,
        fiado: str | None = None,
        payment: str | None = None,
        refunded: bool = False,
        no_customer: bool = False,
        skip: int = 0,
        limit: int = 100,
    ) -> Sequence[Sale]:
        """Lista vendas combinando TODOS os filtros recebidos (E) com paginação.

        Dias pelo fuso do Brasil (mesma regra do money_ledger). Mais recente primeiro; o id desempata."""
        conditions = [Sale.is_active == True]
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)
        if start_date is not None:
            conditions.append(Sale.created_at >= br_day_start_utc(start_date))
        if end_date is not None:
            conditions.append(Sale.created_at < br_day_end_utc(end_date))
        if customer_id is not None:
            conditions.append(Sale.customer_id == customer_id)
        if seller_id is not None:
            conditions.append(Sale.seller_id == seller_id)
        if status is not None:
            conditions.append(Sale.status == (status.value if isinstance(status, SaleStatus) else status))
        # Filtros sugeridos (chips da tela): crediário pago / em aberto / vencido, forma de pagamento, devolvidas, sem cliente
        if fiado in ("open", "overdue", "paid"):
            from app.core.timezone import today_brazil
            ativa = and_(Receivable.sale_id == Sale.id, Receivable.is_active == True,  # noqa: E712
                         Receivable.status != RECEIVABLE_CANCELED)
            falta = (Receivable.amount - Receivable.received_amount - Receivable.abated_amount) > 0
            tem_parcela = select(Receivable.id).where(ativa).exists()
            deve = select(Receivable.id).where(ativa, falta).exists()
            vencida = select(Receivable.id).where(ativa, falta, Receivable.due_date < today_brazil()).exists()
            if fiado == "paid":
                conditions.append(and_(tem_parcela, ~deve))
            elif fiado == "overdue":
                conditions.append(vencida)
            else:   # em aberto: deve e nenhuma parcela vencida (igual ao estado mostrado no cartão da venda)
                conditions.append(and_(deve, ~vencida))
        if payment:
            grupos = {
                "cash": [PaymentMethod.CASH], "pix": [PaymentMethod.PIX], "on_account": [PaymentMethod.ON_ACCOUNT],
                "card": [PaymentMethod.CREDIT_CARD, PaymentMethod.DEBIT_CARD, PaymentMethod.INSTALLMENTS],
            }
            if payment in grupos:
                conditions.append(Sale.payments.any(Payment.payment_method.in_(grupos[payment])))
        if refunded:
            conditions.append(Sale.status.in_([SaleStatus.REFUNDED.value, SaleStatus.PARTIALLY_REFUNDED.value]))
        if no_customer:
            conditions.append(Sale.customer_id.is_(None))
        if sale_number:
            # número exato, sem diferenciar caixa (o texto do usuário nunca vira curinga)
            conditions.append(func.lower(Sale.sale_number) == sale_number.strip().lower())
        # Busca livre (q): cada palavra tem que aparecer no número da venda, no nome da cliente, no do vendedor ou
        # numa peça da venda (nome, código, cor ou tamanho). O texto digitado nunca vira curinga.
        dialect = self.db.get_bind().dialect.name
        for word in (q or "").split()[:6]:
            # sem acento e sem diferença de maiúscula nos dois lados ("Tenis" acha "Tênis"); o texto digitado nunca vira curinga
            esc = fold_text(word).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pat = f"%{esc}%"
            like = lambda col: folded(col, dialect).like(pat, escape="\\")  # noqa: E731
            conditions.append(or_(
                like(Sale.sale_number),
                Sale.customer.has(like(Customer.full_name)),
                Sale.seller.has(like(User.full_name)),
                Sale.items.any(or_(
                    SaleItem.product.has(like(Product.name)),
                    SaleItem.variant.has(or_(
                        like(ProductVariant.sku),
                        like(ProductVariant.color),
                        like(ProductVariant.size),
                    )),
                )),
            ))
        query = (
            select(Sale)
            .where(and_(*conditions))
            .order_by(desc(Sale.created_at), desc(Sale.id))
            .offset(skip)
            .limit(limit)
            .options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )
        )
        result = await self.db.execute(query)
        return result.scalars().all()

    async def get_by_customer(
        self,
        customer_id: int,
        *,
        tenant_id: int | None = None,
        skip: int = 0,
        limit: int = 100,
    ) -> Sequence[Sale]:
        """Busca vendas de um cliente específico."""
        conditions = [Sale.is_active == True, Sale.customer_id == customer_id]

        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)

        query = (
            select(Sale)
            .where(and_(*conditions))
            .order_by(desc(Sale.created_at))
            .offset(skip)
            .limit(limit)
            .options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )
        )

        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_daily_total(self, target_date: date, *, tenant_id: int | None = None) -> Decimal:
        """
        Calcula o total de vendas de um dia específico.
        
        Args:
            target_date: Data para calcular o total
            tenant_id: ID do tenant
            
        Returns:
            Total de vendas do dia
        """
        conditions = [Sale.created_at >= br_day_start_utc(target_date), Sale.created_at < br_day_end_utc(target_date)]
        
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)
        
        query = select(func.sum(Sale.total_amount)).where(and_(*conditions))
        
        result = await self.db.execute(query)
        total = result.scalar()
        return Decimal(str(total)) if total is not None else Decimal('0.00')
    
    async def get_top_products(
        self,
        limit: int = 10,
        *,
        tenant_id: int | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
    ) -> List[dict]:
        """
        Busca os produtos mais vendidos (vendas canceladas não contam).
        
        Args:
            limit: Número máximo de produtos a retornar
            tenant_id: ID do tenant
            start_date, end_date: período opcional (dia da venda, inclusive)
            
        Returns:
            Lista com produtos e quantidades vendidas
        """
        query = (
            select(
                Product.id,
                Product.name,
                Product.brand,
                func.sum(SaleItem.quantity).label('total_quantity'),
                func.sum(SaleItem.subtotal).label('total_revenue')
            )
            .select_from(SaleItem)
            .join(Product, SaleItem.product_id == Product.id)
            .join(Sale, SaleItem.sale_id == Sale.id)
            .where(Sale.status != SaleStatus.CANCELLED)
        )
        
        if tenant_id is not None and hasattr(SaleItem, "tenant_id"):
            query = query.where(SaleItem.tenant_id == tenant_id)
        if start_date is not None:
            query = query.where(Sale.created_at >= br_day_start_utc(start_date))
        if end_date is not None:
            query = query.where(Sale.created_at < br_day_end_utc(end_date))
        
        query = query.group_by(Product.id, Product.name, Product.brand).order_by(desc('total_quantity')).limit(limit)
        
        result = await self.db.execute(query)
        rows = result.all()
        
        return [
            {
                'product_id': row.id,
                'product_name': row.name,
                'brand': row.brand,
                'total_quantity': int(row.total_quantity),
                'total_revenue': Decimal(str(row.total_revenue))
            }
            for row in rows
        ]
    
    async def get_by_seller(
        self,
        seller_id: int,
        *,
        tenant_id: int | None = None,
        skip: int = 0,
        limit: int = 100,
    ) -> Sequence[Sale]:
        """Busca vendas de um vendedor específico."""
        conditions = [Sale.is_active == True, Sale.seller_id == seller_id]

        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)

        query = (
            select(Sale)
            .where(and_(*conditions))
            .order_by(desc(Sale.created_at))
            .offset(skip)
            .limit(limit)
            .options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )
        )

        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_with_relationships(self, sale_id: int, *, tenant_id: int | None = None) -> Optional[Sale]:
        """
        Busca uma venda específica com todos os relacionamentos carregados.
        
        Args:
            sale_id: ID da venda
            tenant_id: ID do tenant
            
        Returns:
            Venda com relacionamentos ou None se não encontrada
        """
        conditions = [Sale.id == sale_id]
        
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)
        
        query = select(Sale).where(and_(*conditions)).options(
            selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
            selectinload(Sale.payments),
                selectinload(Sale.returns),
            selectinload(Sale.customer),
            selectinload(Sale.seller),
        )
        
        result = await self.db.execute(query)
        return result.scalar_one_or_none()

    # --- Métodos utilizados pelos endpoints que estavam ausentes, causando 500 ---
    async def get_with_details(self, sale_id: int, *, tenant_id: int | None = None) -> Optional[Sale]:
        """Alias para get_with_relationships para compatibilidade com endpoint /sales/{sale_id}."""
        return await self.get_with_relationships(sale_id, tenant_id=tenant_id)

    async def get_by_sale_number(
        self,
        sale_number: str,
        *,
        tenant_id: int | None = None,
        include_relationships: bool = True,
    ) -> Optional[Sale]:
        """Busca venda pelo número único (sale_number)."""
        conditions = [Sale.sale_number == sale_number]
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)

        query = select(Sale).where(and_(*conditions))
        if include_relationships:
            query = query.options(
                selectinload(Sale.items).selectinload(SaleItem.product).selectinload(Product.variants),
                selectinload(Sale.payments),
                selectinload(Sale.returns),
                selectinload(Sale.customer),
                selectinload(Sale.seller),
            )
        result = await self.db.execute(query)
        return result.scalar_one_or_none()
    
    async def get_sales_summary(
        self, 
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
        *,
        tenant_id: int | None = None,
    ) -> dict:
        """
        Gera um resumo das vendas para um período.
        
        Args:
            start_date: Data inicial (opcional)
            end_date: Data final (opcional)
            tenant_id: ID do tenant
            
        Returns:
            Dicionário com resumo das vendas
        """
        conditions = []
        if start_date:
            conditions.append(Sale.created_at >= br_day_start_utc(start_date))
        if end_date:
            conditions.append(Sale.created_at < br_day_end_utc(end_date))
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)
        
        where_clause = and_(*conditions) if conditions else True
        
        # Query para estatísticas gerais
        stats_query = select(
            func.count(Sale.id).label('total_sales'),
            func.sum(Sale.total_amount).label('total_revenue'),
            func.avg(Sale.total_amount).label('average_sale'),
            func.min(Sale.total_amount).label('min_sale'),
            func.max(Sale.total_amount).label('max_sale')
        ).where(where_clause)
        
        result = await self.db.execute(stats_query)
        stats = result.first()
        
        return {
            'total_sales': int(stats.total_sales) if stats.total_sales else 0,
            'total_revenue': Decimal(str(stats.total_revenue)) if stats.total_revenue else Decimal('0.00'),
            'average_sale': Decimal(str(stats.average_sale)) if stats.average_sale else Decimal('0.00'),
            'min_sale': Decimal(str(stats.min_sale)) if stats.min_sale else Decimal('0.00'),
            'max_sale': Decimal(str(stats.max_sale)) if stats.max_sale else Decimal('0.00'),
            'period': {
                'start_date': start_date.isoformat() if start_date else None,
                'end_date': end_date.isoformat() if end_date else None
            }
        }
    
    async def get_monthly_sales(self, year: int, *, tenant_id: int | None = None) -> List[dict]:
        """
        Busca vendas agrupadas por mês para um ano específico.
        
        Args:
            year: Ano para buscar as vendas
            tenant_id: ID do tenant
            
        Returns:
            Lista com vendas por mês
        """
        conditions = [func.extract('year', Sale.created_at) == year]
        
        if tenant_id is not None and hasattr(Sale, "tenant_id"):
            conditions.append(Sale.tenant_id == tenant_id)
        
        query = (
            select(
                func.extract('month', Sale.created_at).label('month'),
                func.count(Sale.id).label('total_sales'),
                func.sum(Sale.total_amount).label('total_revenue')
            )
            .where(and_(*conditions))
            .group_by(func.extract('month', Sale.created_at))
            .order_by('month')
        )
        
        result = await self.db.execute(query)
        rows = result.all()
        
        # Criar lista com todos os meses (1-12)
        monthly_data = []
        for month in range(1, 13):
            month_data = next(
                (row for row in rows if int(row.month) == month), 
                None
            )
            
            if month_data:
                monthly_data.append({
                    'month': month,
                    'total_sales': int(month_data.total_sales),
                    'total_revenue': Decimal(str(month_data.total_revenue))
                })
            else:
                monthly_data.append({
                    'month': month,
                    'total_sales': 0,
                    'total_revenue': Decimal('0.00')
                })
        
        return monthly_data
