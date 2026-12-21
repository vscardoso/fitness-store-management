"""
Repositório para operações de produtos (Product).
"""
import logging
from typing import Any, Optional, Sequence
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.product import Product
from app.models.product_variant import ProductVariant
from app.models.category import Category
from app.repositories.base import BaseRepository

logger = logging.getLogger(__name__)


class ProductRepository(BaseRepository[Product, Any, Any]):
    """Repositório para operações específicas de produtos."""
    
    def __init__(self, db: AsyncSession):
        super().__init__(Product)
        self.db = db
    
    async def create(self, obj_in: dict, *, tenant_id: int | None = None) -> Product:
        """Cria o produto. Recusa nome igual ao de outro produto ativo da loja (ver ensure_name_free)."""
        tid = tenant_id if tenant_id is not None else obj_in.get("tenant_id")
        if tid is not None and obj_in.get("name"):
            await self.ensure_name_free(tid, obj_in["name"])
        return await super().create(self.db, obj_in, tenant_id=tenant_id)

    async def find_by_name(self, tenant_id: int, name: str, *, except_id: int | None = None):
        """Produto ativo da loja com o mesmo nome (sem diferenciar maiúscula nem espaço nas pontas): (id, name, code_number)."""
        key = " ".join(name.split()).lower()
        if not key:
            return None
        query = select(Product.id, Product.name, Product.code_number).where(
            Product.tenant_id == tenant_id,
            Product.is_active == True,  # noqa: E712
            func.lower(func.trim(Product.name)) == key,
        )
        if except_id is not None:
            query = query.where(Product.id != except_id)
        return (await self.db.execute(query)).first()

    async def ensure_name_free(self, tenant_id: int, name: str, *, except_id: int | None = None) -> None:
        """Dois produtos ativos com o mesmo nome na loja viram o mesmo item contado duas vezes (#001 e #002 com as
        mesmas cores). Trava o catálogo da loja (dois toques ao mesmo tempo esperam um pelo outro) e confere o nome sem
        diferenciar maiúscula nem espaço. Para mais cores ou tamanhos, a variação entra no produto que já existe."""
        from app.services.sku_service import lock_catalog
        await lock_catalog(self.db, tenant_id)
        found = await self.find_by_name(tenant_id, name, except_id=except_id)
        if found:
            code = f" (#{found.code_number:03d})" if found.code_number else ""
            raise ValueError(
                f'Já existe o produto "{found.name}"{code}. Abra ele e adicione as cores e tamanhos lá, em vez de cadastrar de novo.'
            )
    
    async def get(self, db: AsyncSession, id: int, *, tenant_id: int | None = None) -> Optional[Product]:
        """
        Busca um produto por ID com variantes carregadas.
        
        Args:
            id: ID do produto
            tenant_id: ID do tenant (opcional)
            
        Returns:
            Produto encontrado ou None
        """
        query = select(Product).where(Product.id == id).options(
            selectinload(Product.variants),
            selectinload(Product.category),
            selectinload(Product.inventory)
        )
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        result = await self.db.execute(query)
        return result.scalar_one_or_none()
    
    async def get_by_sku(self, sku: str, *, tenant_id: int | None = None) -> Optional[Product]:
        """
        Busca um produto ATIVO pelo SKU (busca em variantes ativas).
        
        Args:
            sku: SKU da variante
            tenant_id: ID do tenant (opcional)
            
        Returns:
            Produto encontrado ou None
        """
        # SKU agora está em ProductVariant, não em Product
        # Filtrar apenas produtos ativos e variantes ativas para não bloquear
        # re-criação de produtos deletados (soft delete)
        query = select(Product).join(ProductVariant).where(
            ProductVariant.sku == sku,
            ProductVariant.is_active == True,
            Product.is_active == True,
        ).options(selectinload(Product.variants))
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        result = await self.db.execute(query)
        return result.scalar_one_or_none()
    
    async def get_by_barcode(self, barcode: str, *, tenant_id: int | None = None) -> Optional[Product]:
        """
        Busca um produto ATIVO pelo código de barras.
        Barcode não está mapeado no schema atual — retorna None sem conflito.
        """
        return None
    
    async def get_by_category(
        self,
        category_id: int,
        include_relationships: bool = True,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos de uma categoria específica (apenas ativos, não catálogo).

        Args:
            category_id: ID da categoria
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos da categoria
        """
        query = select(Product).where(
            and_(
                Product.category_id == category_id,
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def search(
        self,
        query: str,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos por nome, descrição, marca ou SKU (apenas ativos, não catálogo).

        Args:
            query: Termo de busca
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos encontrados
        """
        search_term = f"%{query.lower()}%"

        # SKU agora está em ProductVariant - usar join para buscar
        from sqlalchemy import any_
        
        sql_query = select(Product).join(ProductVariant, isouter=True).where(
            and_(
                or_(
                    Product.name.ilike(search_term),
                    Product.description.ilike(search_term),
                    Product.brand.ilike(search_term),
                    ProductVariant.sku.ilike(search_term)
                ),
                Product.is_active == True,
            )
        ).options(selectinload(Product.variants)).order_by(Product.created_at.desc(), Product.id.desc()).distinct()
        if tenant_id is not None:
            sql_query = sql_query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            sql_query = sql_query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(sql_query)
        return result.scalars().all()
    
    async def get_by_brand(
        self,
        brand: str,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos por marca (apenas ativos, não catálogo).

        Args:
            brand: Nome da marca
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos da marca
        """
        query = select(Product).where(
            and_(
                Product.brand.ilike(f"%{brand}%"),
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_by_size(
        self,
        size: str,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos por tamanho (apenas ativos, não catálogo).

        Args:
            size: Tamanho do produto (P, M, G, GG, etc.)
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos do tamanho
        """
        query = select(Product).where(
            and_(
                Product.size == size,
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_by_color(
        self,
        color: str,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos por cor (apenas ativos, não catálogo).

        Args:
            color: Cor do produto
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos da cor
        """
        query = select(Product).where(
            and_(
                Product.color.ilike(f"%{color}%"),
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_by_gender(
        self,
        gender: str,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca produtos por gênero (apenas ativos, não catálogo).

        Args:
            gender: Gênero (Masculino, Feminino, Unissex)
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos do gênero
        """
        query = select(Product).where(
            and_(
                Product.gender == gender,
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def get_active_products(
        self,
        include_relationships: bool = False,
        *,
        tenant_id: int | None = None,
    ) -> Sequence[Product]:
        """
        Busca todos os produtos ativos (não catálogo).

        Args:
            include_relationships: Se deve incluir relacionamentos

        Returns:
            Lista de produtos ativos
        """
        query = select(Product).where(
            and_(
                Product.is_active == True,
            )
        ).order_by(Product.created_at.desc(), Product.id.desc())
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if include_relationships:
            query = query.options(
                selectinload(Product.category),
                selectinload(Product.inventory)
            )
        
        result = await self.db.execute(query)
        return result.scalars().all()
    
    async def exists_by_sku(self, sku: str, exclude_id: Optional[int] = None, *, tenant_id: int | None = None) -> bool:
        """
        Verifica se existe um produto com o SKU especificado (busca em variantes).
        
        Args:
            sku: SKU a verificar
            exclude_id: ID do produto a excluir da verificação (para updates)
            
        Returns:
            True se o SKU já existe
        """
        # SKU agora está em ProductVariant
        conditions = [ProductVariant.sku == sku]
        if tenant_id is not None:
            conditions.append(ProductVariant.tenant_id == tenant_id)
        
        if exclude_id is not None:
            conditions.append(ProductVariant.product_id != exclude_id)
        
        query = select(ProductVariant.id).where(and_(*conditions))
        result = await self.db.execute(query)
        return result.scalar_one_or_none() is not None
    
    async def get_with_inventory(self, product_id: int, *, tenant_id: int | None = None) -> Optional[Product]:
        """
        Busca um produto específico com informações de inventário carregadas.
        
        Args:
            product_id: ID do produto
            
        Returns:
            Produto com inventário ou None se não encontrado
        """
        query = select(Product).where(Product.id == product_id).options(
            selectinload(Product.category),
            selectinload(Product.inventory)
        )
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        result = await self.db.execute(query)
        return result.scalar_one_or_none()
    
    async def deactivate_product(self, product_id: int, *, tenant_id: int | None = None) -> bool:
        """
        Desativa um produto (soft delete).
        
        Args:
            product_id: ID do produto
            
        Returns:
            True se o produto foi desativado com sucesso
        """
        product = await self.get(self.db, product_id, tenant_id=tenant_id)
        if product:
            product.is_active = False
            await self.db.commit()
            return True
        return False
    
    async def activate_product(self, product_id: int, *, tenant_id: int | None = None) -> bool:
        """
        Ativa um produto.
        
        Args:
            product_id: ID do produto
            
        Returns:
            True se o produto foi ativado com sucesso
        """
        product = await self.get(self.db, product_id, tenant_id=tenant_id)
        if product:
            product.is_active = True
            await self.db.commit()
            return True
        return False
    
    async def get_low_stock(self, threshold: Optional[int] = None, *, tenant_id: int | None = None) -> Sequence[Product]:
        """
        Busca produtos com estoque abaixo do mínimo.

        Args:
            threshold: Threshold customizado (se None, usa min_stock de cada produto)

        Returns:
            Lista de produtos com estoque baixo (apenas produtos ativos, não catálogo)
        """
        from app.models.inventory import Inventory
        from app.models.entry_item import EntryItem

        # Subquery: IDs de produtos que possuem ao menos um EntryItem ativo (FIFO strict)
        products_with_entries_sq = (
            select(EntryItem.product_id)
            .where(
                EntryItem.is_active == True,
                *([EntryItem.tenant_id == tenant_id] if tenant_id is not None else []),
            )
            .scalar_subquery()
        )

        # Query base: produtos ATIVOS (não catálogo) com inventário e com entrada de estoque
        query = select(Product).join(Inventory).where(
            and_(
                Product.is_active == True,
                Product.id.in_(products_with_entries_sq),
            )
        ).options(
            selectinload(Product.inventory),
            selectinload(Product.variants)
        )
        if tenant_id is not None:
            query = query.where(Product.tenant_id == tenant_id)
        
        if threshold is not None:
            # Usa threshold customizado
            query = query.where(Inventory.quantity <= threshold)
        else:
            # Usa min_stock de cada produto
            query = query.where(Inventory.quantity <= Inventory.min_stock)
        
        query = query.order_by(Product.created_at.desc(), Product.id.desc())
        
        result = await self.db.execute(query)
        return result.scalars().all()
