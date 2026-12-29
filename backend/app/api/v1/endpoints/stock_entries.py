"""
Endpoints de entradas de estoque (StockEntries) - Gerenciamento de compras e inventário.

Todos os endpoints requerem autenticação.
Operações de modificação (POST, PUT, DELETE) requerem permissões de admin ou seller.
"""
import logging
from decimal import Decimal

from fastapi import APIRouter, Body, Depends, HTTPException, status, Query
from pydantic import BaseModel, Field, field_validator, model_validator

from app.utils.variant_grid import normalize_size, normalize_color, normalize_gender
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional
from datetime import date

from app.core.database import get_db
from app.schemas.stock_entry import EntryExtraCost, entry_date_not_future, normalize_entry_code
from app.schemas.stock_entry import (
    StockEntryResponse, 
    StockEntryCreate, 
    StockEntryUpdate,
    StockEntryWithItems
)
from app.schemas.entry_item import EntryItemCreate, EntryItemResponse, EntryItemUpdate
from app.services.stock_entry_service import StockEntryService, InvalidEntryData
from app.services.finance_service import FinanceConflict, FinanceError, FinanceNotFound
from app.api.deps import get_current_active_user, require_role, get_current_tenant_id
from app.models.user import User, UserRole
from app.models.stock_entry import EntryType
from app.schemas.stock_entry import entry_type_not_trip
from app.services.audit_service import AuditService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stock-entries", tags=["Entradas de Estoque"])


class StockEntryCreateRequest(StockEntryCreate):
    """Request completo para criar entrada com itens."""
    items: List[EntryItemCreate]


class StockEntryWithNewProductRequest(StockEntryCreate):
    """Request para criar entrada com um NOVO produto e item em transação única."""
    # Dados do novo produto
    product_name: str = Field(..., max_length=255)
    product_sku: str
    product_barcode: Optional[str] = None
    product_description: Optional[str] = None
    product_brand: Optional[str] = Field(None, max_length=100)
    product_color: Optional[str] = None
    product_size: Optional[str] = None
    product_gender: Optional[str] = Field(None, max_length=20)
    product_material: Optional[str] = Field(None, max_length=100)
    product_category_id: int
    product_cost_price: Optional[float] = None
    product_price: float

    @field_validator("product_size", mode="before")
    @classmethod
    def _norm_size(cls, v):
        return normalize_size(v) if isinstance(v, str) else v

    @field_validator("product_color", mode="before")
    @classmethod
    def _norm_color(cls, v):
        return normalize_color(v) if isinstance(v, str) else v

    @field_validator("product_gender", mode="before")
    @classmethod
    def _norm_gender(cls, v):
        return normalize_gender(v) if isinstance(v, str) else v
    # Dados da entrada
    quantity: int  # Quantidade do produto na entrada
    entry_code: str
    entry_date: Optional[date] = None

    @field_validator("entry_date")
    @classmethod
    def _entry_date_ok(cls, v):
        return entry_date_not_future(v)

    entry_type: Optional[EntryType] = None

    @field_validator("entry_type", mode="before")
    @classmethod
    def _entry_type_ok(cls, v):
        return entry_type_not_trip(v)

    supplier_name: Optional[str] = None
    supplier_cnpj: Optional[str] = None
    supplier_contact: Optional[str] = None
    invoice_number: Optional[str] = None
    payment_method: Optional[str] = None
    discount_amount: Decimal = Field(Decimal('0'), ge=0)
    notes: Optional[str] = None


class NewVariantInput(BaseModel):
    """Variante de um produto novo (cadastro atômico). Tamanho e cor são normalizados."""
    sku: Optional[str] = None
    size: Optional[str] = None
    color: Optional[str] = None
    price: Optional[float] = None
    cost_price: Optional[float] = None
    quantity: int = 0

    @field_validator("sku", mode="before")
    @classmethod
    def _norm_sku(cls, v):
        if isinstance(v, str):
            v = v.strip().upper()
            return v or None
        return v

    @field_validator("size", mode="before")
    @classmethod
    def _norm_size(cls, v):
        return normalize_size(v) if isinstance(v, str) else v

    @field_validator("color", mode="before")
    @classmethod
    def _norm_color(cls, v):
        return normalize_color(v) if isinstance(v, str) else v


class NewProductForEntryRequest(BaseModel):
    """Produto NOVO (simples = 1 variação) para lançar numa entrada já existente, numa transação só."""
    product_name: str = Field(..., max_length=255)
    product_description: Optional[str] = None
    product_brand: Optional[str] = Field(None, max_length=100)
    product_category_id: int
    product_gender: Optional[str] = Field(None, max_length=20)
    product_material: Optional[str] = Field(None, max_length=100)
    base_price: float
    variants: List[NewVariantInput] = Field(..., min_length=1)
    supplier_id: Optional[int] = Field(None, description="Fornecedor deste produto (padrão: o da entrada)")
    supplier_name: Optional[str] = Field(None, description="Nome do fornecedor (acha ou cria o cadastro)")

    @field_validator("product_gender", mode="before")
    @classmethod
    def _norm_gender(cls, v):
        return normalize_gender(v) if isinstance(v, str) else v


class NewProductForEntryResponse(BaseModel):
    entry_id: int
    product_id: int
    total_cost: float


class VariantItem(BaseModel):
    """Item de variante com quantidade."""
    variant_id: int
    quantity: int


class StockEntryWithNewProductVariantsRequest(BaseModel):
    """Request para criar entrada com um NOVO produto com variantes em transação única."""
    # Dados do produto pai
    product_name: str = Field(..., max_length=255)
    product_barcode: Optional[str] = None
    product_description: Optional[str] = None
    product_brand: Optional[str] = Field(None, max_length=100)
    product_category_id: int
    product_gender: Optional[str] = Field(None, max_length=20)
    product_material: Optional[str] = Field(None, max_length=100)
    base_price: float
    
    # Dados das variantes
    variants: List[NewVariantInput] = Field(..., min_length=1, description="Lista de variantes com sku, color, size, price, cost_price, quantity")

    # Dados da entrada
    supplier_id: Optional[int] = None  # fornecedor cadastrado (ou use supplier_name)
    entry_code: str
    entry_date: Optional[date] = None

    @field_validator("entry_date")
    @classmethod
    def _entry_date_ok(cls, v):
        return entry_date_not_future(v)

    entry_type: Optional[EntryType] = None

    @field_validator("entry_type", mode="before")
    @classmethod
    def _entry_type_ok(cls, v):
        return entry_type_not_trip(v)

    extra_costs: List[EntryExtraCost] = Field(default_factory=list)  # frete, pedágio... lançados junto com a entrada
    supplier_name: Optional[str] = None
    supplier_cnpj: Optional[str] = None
    supplier_contact: Optional[str] = None
    invoice_number: Optional[str] = None
    payment_method: Optional[str] = None
    discount_amount: Decimal = Field(Decimal('0'), ge=0)
    paid_account_id: Optional[int] = None   # conta do Financeiro (gaveta ou banco) de onde saiu o dinheiro
    paid_outside: bool = False              # pago por fora das contas do app
    paid_with_cash: bool = False            # a gaveta paga o que tiver e a conta paga o resto
    notes: Optional[str] = None

    @field_validator("entry_code", mode="before")
    @classmethod
    def uppercase_entry_code(cls, v):
        return normalize_entry_code(v)

    @field_validator("product_gender", mode="before")
    @classmethod
    def _norm_gender(cls, v):
        return normalize_gender(v) if isinstance(v, str) else v

    @model_validator(mode="after")
    def _no_duplicate_variants(self):
        """Mesma combinação tamanho/cor ou mesmo SKU duas vezes na mesma requisição."""
        seen_combo, seen_sku = set(), set()
        for v in self.variants:
            combo = (v.size, v.color)
            if combo in seen_combo:
                raise ValueError(f"Variante duplicada: tamanho={v.size}, cor={v.color}")
            seen_combo.add(combo)
            if v.sku:
                if v.sku in seen_sku:
                    raise ValueError(f"SKU repetido na lista de variantes: {v.sku}")
                seen_sku.add(v.sku)
        return self


@router.post(
    "/with-new-product",
    response_model=StockEntryResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar entrada de estoque com NOVO produto (transação atômica)",
    description="Cria um novo produto e uma entrada de estoque em uma única transação atômica. Requer permissões de admin ou seller."
)
async def create_stock_entry_with_new_product(
    request_data: StockEntryWithNewProductRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Cria um NOVO produto e uma entrada de estoque em uma única transação atômica.
    
    Garante que o produto só exista se a entrada for criada com sucesso.
    Se qualquer operação falhar, tudo é revertido (nenhum dado parcial).
    
    Args:
        request_data: Dados do produto + da entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        tenant_id: ID do tenant
        
    Returns:
        StockEntryResponse: Entrada criada com o novo produto vinculado
        
    Raises:
        HTTPException 400: Se dados inválidos, SKU duplicado, etc.
        HTTPException 401: Se não autenticado
        HTTPException 403: Se não tiver permissões
        
    Examples:
        POST /stock-entries/with-new-product
        {
            "product_name": "Produto Exemplo",
            "product_sku": "PROD-001",
            "product_category_id": 1,
            "product_price": 49.90,
            "product_cost_price": 25.00,
            "quantity": 10,
            "entry_code": "ENTRY-2025-001",
            "entry_date": "2025-01-15",
            "entry_type": "local",
            "supplier_name": "Fornecedor XYZ",
            "notes": "Compra para reposição"
        }
    """
    try:
        from app.services.stock_entry_service import StockEntryService
        
        service = StockEntryService(db)
        
        # Criar entrada com novo produto em transação única
        entry = await service.create_entry_with_new_product(
            product_data={
                "name": request_data.product_name,
                "sku": request_data.product_sku,
                "barcode": request_data.product_barcode,
                "description": request_data.product_description,
                "brand": request_data.product_brand,
                "color": request_data.product_color,
                "size": request_data.product_size,
                "gender": request_data.product_gender,
                "material": request_data.product_material,
                "category_id": request_data.product_category_id,
                "cost_price": request_data.product_cost_price,
                "price": request_data.product_price,
            },
            entry_data={
                "entry_code": request_data.entry_code,
                "entry_date": request_data.entry_date,
                "entry_type": request_data.entry_type,
                "extra_costs": [c.model_dump() for c in request_data.extra_costs],
                "supplier_id": request_data.supplier_id,
                "supplier_name": request_data.supplier_name,
                "supplier_cnpj": request_data.supplier_cnpj,
                "supplier_contact": request_data.supplier_contact,
                "invoice_number": request_data.invoice_number,
                "payment_method": request_data.payment_method,
                "discount_amount": request_data.discount_amount,
                "paid_account_id": request_data.paid_account_id,
                "paid_outside": request_data.paid_outside,
                "paid_with_cash": request_data.paid_with_cash,
                "notes": request_data.notes,
            },
            quantity=request_data.quantity,
            user_id=current_user.id,
            tenant_id=tenant_id,
        )
        
        await db.commit()
        await db.refresh(entry)
        
        return entry
    
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao criar entrada com novo produto: {str(e)}"
        )


@router.post(
    "/with-new-product-variants",
    response_model=StockEntryResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar entrada de estoque com NOVO produto com variantes (transação atômica)",
    description="Cria um novo produto com variantes e uma entrada de estoque em uma única transação atômica. Requer permissões de admin ou seller."
)
async def create_stock_entry_with_new_product_variants(
    request_data: StockEntryWithNewProductVariantsRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Cria um NOVO produto com variantes e uma entrada de estoque em uma única transação atômica.
    
    Garante que o produto e suas variantes só existam se a entrada for criada com sucesso.
    Se qualquer operação falhar, tudo é revertido (nenhum dado parcial).
    
    Args:
        request_data: Dados do produto pai + variantes + entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        tenant_id: ID do tenant
        
    Returns:
        StockEntryResponse: Entrada criada com o novo produto e variantes vinculados
        
    Raises:
        HTTPException 400: Se dados inválidos, etc.
        HTTPException 401: Se não autenticado
        HTTPException 403: Se não tiver permissões
        
    Examples:
        POST /stock-entries/with-new-product-variants
        {
            "product_name": "Legging Fitness",
            "product_category_id": 1,
            "base_price": 79.90,
            "variants": [
                {"sku": "LEG-PRE-P", "color": "Preto", "size": "P", "price": 79.90, "cost_price": 40.00},
                {"sku": "LEG-PRE-M", "color": "Preto", "size": "M", "price": 79.90, "cost_price": 40.00}
            ],
            "variant_quantities": [{"variant_id": 1, "quantity": 5}, {"variant_id": 2, "quantity": 5}],
            "entry_code": "ENTRY-2025-001",
            "entry_type": "local",
            "notes": "Compra de leggings"
        }
    """
    try:
        from app.services.stock_entry_service import StockEntryService
        
        service = StockEntryService(db)
        
        # Criar entrada com novo produto com variantes em transação única
        entry = await service.create_entry_with_new_product_variants(
            product_data={
                "name": request_data.product_name,
                "barcode": request_data.product_barcode,
                "description": request_data.product_description,
                "brand": request_data.product_brand,
                "category_id": request_data.product_category_id,
                "gender": request_data.product_gender,
                "material": request_data.product_material,
                "base_price": request_data.base_price,
            },
            variants_data=[v.model_dump() for v in request_data.variants],
            entry_data={
                "entry_code": request_data.entry_code,
                "entry_date": request_data.entry_date,
                "entry_type": request_data.entry_type,
                "extra_costs": [c.model_dump() for c in request_data.extra_costs],
                "supplier_id": request_data.supplier_id,
                "supplier_name": request_data.supplier_name,
                "supplier_cnpj": request_data.supplier_cnpj,
                "supplier_contact": request_data.supplier_contact,
                "invoice_number": request_data.invoice_number,
                "payment_method": request_data.payment_method,
                "discount_amount": request_data.discount_amount,
                "paid_account_id": request_data.paid_account_id,
                "paid_outside": request_data.paid_outside,
                "paid_with_cash": request_data.paid_with_cash,
                "notes": request_data.notes,
            },
            user_id=current_user.id,
            tenant_id=tenant_id,
        )
        
        await db.commit()
        await db.refresh(entry)
        
        return entry
    
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao criar entrada com novo produto com variantes: {str(e)}"
        )


@router.post(
    "/receive",
    status_code=status.HTTP_201_CREATED,
    summary="Receber compra: vários produtos e fornecedores numa transação só (tudo ou nada)",
)
async def receive_purchase(
    data: Dict[str, Any] = Body(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Lança a compra inteira (produtos novos e já cadastrados, fornecedores, grade de cores e tamanhos, frete e desconto).

    Produto, variações, itens FIFO, fornecedor e estoque nascem juntos; qualquer erro desfaz tudo. `client_request_id`
    torna o envio idempotente (repetir devolve a mesma compra). Ver app/services/purchase_receive_service.py."""
    from app.services.purchase_receive_service import PurchaseReceiveService

    try:
        return await PurchaseReceiveService(db).receive(data, current_user, tenant_id=tenant_id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except HTTPException:
        raise
    except Exception:
        logger.exception("Erro inesperado ao receber a compra")
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                            detail="Não consegui lançar a compra. Nada foi gravado. Tente de novo.")


@router.post(
    "/{entry_id}/with-new-product",
    response_model=NewProductForEntryResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Lançar um NOVO produto numa entrada existente (transação atômica)",
)
async def add_new_product_to_entry(
    entry_id: int,
    request_data: NewProductForEntryRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """O produto só passa a existir se o lançamento na entrada der certo; qualquer falha desfaz tudo."""
    try:
        return await StockEntryService(db).add_new_product_to_entry(
            entry_id,
            product_data={
                "name": request_data.product_name,
                "description": request_data.product_description,
                "brand": request_data.product_brand,
                "category_id": request_data.product_category_id,
                "gender": request_data.product_gender,
                "material": request_data.product_material,
                "base_price": request_data.base_price,
            },
            variants_data=[v.model_dump() for v in request_data.variants],
            supplier_id=request_data.supplier_id,
            supplier_name=request_data.supplier_name,
            tenant_id=tenant_id,
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Erro ao lançar o produto na entrada: {e}")


@router.post(
    "/",
    response_model=StockEntryResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar entrada de estoque",
    description="Cria uma nova entrada de estoque com itens. Requer permissões de admin ou seller."
)
async def create_stock_entry(
    request_data: StockEntryCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Cria uma nova entrada de estoque com seus itens em transação única.
    
    Args:
        request_data: Dados da entrada + lista de itens
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        
    Returns:
        StockEntryResponse: Entrada criada com custos calculados
        
    Raises:
        HTTPException 400: Se entry_code já existe, dados inválidos ou sem itens
        HTTPException 404: Se product_id não encontrado
        HTTPException 401: Se não autenticado
        HTTPException 403: Se não tiver permissões
        
    Examples:
        POST /stock-entries
        {
            "entry_code": "ENTRY-2025-001",
            "entry_date": "2025-01-15",
            "entry_type": "local",
            "supplier_name": "Fornecedor ABC",
            "supplier_cnpj": "12.345.678/0001-90",
            "invoice_number": "NF-12345",
            "items": [
                {
                    "product_id": 1,
                    "quantity_received": 50,
                    "unit_cost": 15.00
                },
                {
                    "product_id": 2,
                    "quantity_received": 100,
                    "unit_cost": 8.50
                }
            ]
        }
    """
    try:
        # Extrair items do request
        items = request_data.items
        
        # Criar StockEntryCreate sem items
        entry_data = StockEntryCreate(
            entry_code=request_data.entry_code,
            entry_date=request_data.entry_date,
            entry_type=request_data.entry_type,
            supplier_id=request_data.supplier_id,
            supplier_name=request_data.supplier_name,
            supplier_cnpj=request_data.supplier_cnpj,
            supplier_contact=request_data.supplier_contact,
            invoice_number=request_data.invoice_number,
            payment_method=request_data.payment_method,
            discount_amount=request_data.discount_amount,
            paid_account_id=request_data.paid_account_id,
            paid_outside=request_data.paid_outside,
            paid_with_cash=request_data.paid_with_cash,
            notes=request_data.notes
            ,extra_costs=request_data.extra_costs
        )

        service = StockEntryService(db)
        entry = await service.create_entry(entry_data, items, current_user.id, tenant_id=tenant_id)
        
        await db.commit()
        await db.refresh(entry)
        
        return entry
    
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao criar entrada: {str(e)}"
        )


@router.get(
    "/",
    response_model=List[StockEntryResponse],
    summary="Listar entradas de estoque",
    description="Lista entradas com filtros opcionais por tipo e data"
)
async def list_stock_entries(
    skip: int = Query(0, ge=0, description="Número de registros para pular"),
    limit: int = Query(100, ge=1, le=1000, description="Limite de registros por página"),
    entry_type: Optional[EntryType] = Query(None, description="Filtrar por tipo (online/local)"),
    start_date: Optional[date] = Query(None, description="Data inicial (entry_date >= start_date)"),
    end_date: Optional[date] = Query(None, description="Data final (entry_date <= end_date)"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Lista entradas de estoque com filtros opcionais.
    
    Args:
        skip: Número de registros para pular (paginação)
        limit: Limite de registros por página
        entry_type: Filtrar por tipo (online, local)
        start_date: Data inicial para filtro
        end_date: Data final para filtro
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        List[StockEntryResponse]: Lista de entradas encontradas
        
    Examples:
        GET /stock-entries?skip=0&limit=10
        GET /stock-entries?entry_type=online
    """
    try:
        service = StockEntryService(db)
        
        # Aplicar filtros
        if entry_type or start_date or end_date:
            entries = await service.get_entries_filtered(
                entry_type=entry_type,
                start_date=start_date,
                end_date=end_date,
                skip=skip,
                limit=limit,
                tenant_id=tenant_id,
            )
        else:
            # Lista todos
            from app.repositories.stock_entry_repository import StockEntryRepository
            repo = StockEntryRepository()
            entries = await repo.get_multi(db, skip=skip, limit=limit, tenant_id=tenant_id)
        
        from app.services.stock_flow_service import attach_flows_many
        await attach_flows_many(db, tenant_id, entries)   # taxa de venda pela venda real, não por recebido - restante
        return entries
    
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao listar entradas: {str(e)}"
        )


@router.get(
    "/purchase-choices",
    summary="Entradas de compra recentes (para lançar peças numa entrada que já existe)",
)
async def purchase_choices(
    limit: int = Query(30, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Só compras (local e online) ativas da loja, da mais recente para a mais antiga, sem carregar as peças.

    A lista geral (GET /stock-entries/) traz as 30 mais recentes de QUALQUER tipo e carrega todas as peças de cada uma:
    na loja real a tela "Em qual entrada?" ficava vazia (01/12/2026). Esta consulta é leve e só devolve o que a tela usa.
    """
    from sqlalchemy import select
    from app.models.stock_entry import StockEntry
    rows = (await db.execute(
        select(StockEntry.id, StockEntry.entry_code, StockEntry.entry_date, StockEntry.entry_type, StockEntry.supplier_name,
               StockEntry.total_cost, StockEntry.paid_account_id, StockEntry.paid_outside)
        .where(StockEntry.tenant_id == tenant_id, StockEntry.is_active == True,  # noqa: E712
               StockEntry.entry_type.in_([EntryType.LOCAL, EntryType.ONLINE]))
        .order_by(StockEntry.entry_date.desc(), StockEntry.id.desc())
        .limit(limit)
    )).all()
    return [{
        "id": r.id, "entry_code": r.entry_code, "entry_date": r.entry_date.isoformat(),
        "entry_type": r.entry_type.value if hasattr(r.entry_type, "value") else str(r.entry_type),
        "supplier_name": r.supplier_name, "total_cost": float(r.total_cost or 0),
        "paid_account_id": r.paid_account_id, "paid_outside": bool(r.paid_outside), "is_active": True,
    } for r in rows]


@router.get(
    "/check-code/{entry_code}",
    response_model=dict,
    summary="Verificar se código de entrada já existe",
    description="Verifica se o código informado já está em uso por outra entrada ativa"
)
async def check_entry_code(
    entry_code: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Verifica se o código de entrada já existe para o tenant atual.

    Args:
        entry_code: Código da entrada a verificar
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        tenant_id: ID do tenant atual

    Returns:
        dict: {"exists": bool, "message": str}

    Examples:
        GET /stock-entries/check-code/ENTRY-001
        Response: {"exists": true, "message": "Código já existe"}
    """
    try:
        service = StockEntryService(db)
        exists = await service.check_code_exists(normalize_entry_code(entry_code), tenant_id)

        return {
            "exists": exists,
            "message": "Código já existe" if exists else "Código disponível"
        }

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao verificar código: {str(e)}"
        )


@router.get(
    "/stats",
    summary="Estatísticas gerais de entradas",
    description="Retorna estatísticas agregadas de todas as entradas (total investido, quantidade de entradas, etc.)"
)
async def get_stock_entries_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Retorna estatísticas gerais de todas as entradas de estoque.

    Args:
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        tenant_id: ID do tenant

    Returns:
        Dict com estatísticas:
        - total_invested: Soma total de custo de todas as entradas
        - total_entries: Número total de entradas ativas
        - total_items: Soma de itens únicos em todas as entradas
        - total_quantity: Soma de quantidades recebidas

    Examples:
        GET /stock-entries/stats

        Response:
        {
            "total_invested": 150000.00,
            "total_entries": 45,
            "total_items": 120,
            "total_quantity": 2500
        }
    """
    try:
        from sqlalchemy import select, func
        from app.models.stock_entry import StockEntry
        from app.models.entry_item import EntryItem

        # Total investido: soma de todos os total_cost
        total_invested_result = await db.execute(
            select(func.sum(StockEntry.total_cost))
            .where(StockEntry.is_active == True)
            .where(StockEntry.entry_type != EntryType.RETURN)   # troca do fornecedor: a peça já foi paga na compra original
            .where(StockEntry.tenant_id == tenant_id)
        )
        total_invested = total_invested_result.scalar() or 0
        # + despesas dos lotes (rateadas nos itens): o mesmo total que cada entrada mostra
        extras_result = await db.execute(
            select(func.coalesce(func.sum(EntryItem.quantity_received * EntryItem.extra_unit_cost), 0))
            .join(StockEntry, StockEntry.id == EntryItem.entry_id)
            .where(StockEntry.is_active == True, EntryItem.is_active == True)
            .where(StockEntry.tenant_id == tenant_id)
        )
        total_invested = float(total_invested) + float(extras_result.scalar() or 0)

        # Total de entradas ativas
        total_entries_result = await db.execute(
            select(func.count(StockEntry.id))
            .where(StockEntry.is_active == True)
            .where(StockEntry.tenant_id == tenant_id)
        )
        total_entries = total_entries_result.scalar() or 0

        # Total de itens e quantidades
        total_items_result = await db.execute(
            select(
                func.count(func.distinct(EntryItem.product_id)),
                func.sum(EntryItem.quantity_received)
            )
            .join(StockEntry, EntryItem.entry_id == StockEntry.id)
            .where(EntryItem.is_active == True)
            .where(StockEntry.is_active == True)
            .where(StockEntry.tenant_id == tenant_id)
        )
        stats_row = total_items_result.first()
        total_items = stats_row[0] or 0
        total_quantity = stats_row[1] or 0

        return {
            "total_invested": float(total_invested),
            "total_entries": total_entries,
            "total_items": total_items,
            "total_quantity": total_quantity,
        }

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao calcular estatísticas: {str(e)}"
        )


@router.get(
    "/slow-moving",
    summary="Produtos encalhados",
    description="Lista produtos com venda lenta (baixa taxa de depleção)"
)
async def get_slow_moving_products(
    threshold: float = Query(30.0, ge=0, le=100, description="Limite de depleção (%) para considerar lento"),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Retorna produtos com venda lenta (encalhados).
    
    Produtos são considerados de venda lenta quando:
    - Taxa de depleção < threshold
    - Ainda há estoque restante (quantity_remaining > 0)
    - Entrada tem mais de 30 dias
    
    Args:
        threshold: Porcentagem de depleção para considerar lento (default: 30%)
        skip: Registros para pular
        limit: Limite de registros
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        Lista de entry_items com venda lenta
        
    Examples:
        GET /stock-entries/slow-moving?threshold=25
        
        Response:
        [
            {
                "entry_item_id": 5,
                "entry_code": "ENTRY-2025-001",
                "product_id": 3,
                "product_name": "Produto X",
                "quantity_received": 100,
                "quantity_remaining": 85,
                "quantity_sold": 15,
                "depletion_rate": 15.0,
                "days_in_stock": 45,
                "unit_cost": 10.00
            },
            ...
        ]
    """
    try:
        service = StockEntryService(db)
        slow_movers = await service.get_slow_moving_products(
            threshold=threshold,
            skip=skip,
            limit=limit,
            tenant_id=tenant_id,
        )
        return slow_movers
    
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar produtos encalhados: {str(e)}"
        )


@router.get(
    "/best-performing",
    summary="Melhores entradas",
    description="Lista entradas com melhor performance (maior taxa de depleção)"
)
async def get_best_performing_entries(
    skip: int = Query(0, ge=0),
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Retorna entradas de estoque com melhor performance.
    
    Performance é medida por:
    - Taxa de depleção média dos itens
    - Quantidade vendida vs recebida
    - ROI simplificado
    
    Args:
        skip: Registros para pular
        limit: Limite de registros
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        Lista de entradas ordenadas por performance
        
    Examples:
        GET /stock-entries/best-performing?limit=10
        
        Response:
        [
            {
                "entry_id": 3,
                "entry_code": "ENTRY-2025-003",
                "entry_date": "2025-01-20",
                "supplier_name": "Fornecedor XYZ",
                "total_cost": 2500.00,
                "total_items": 5,
                "average_depletion_rate": 87.5,
                "total_quantity_sold": 245,
                "performance_score": 87.5
            },
            ...
        ]
    """
    try:
        service = StockEntryService(db)
        best_entries = await service.get_best_performing_entries(
            skip=skip,
            limit=limit,
            tenant_id=tenant_id,
        )
        return best_entries
    
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar melhores entradas: {str(e)}"
        )


@router.get(
    "/profit-ranking",
    summary="Lucro por lote",
    description="Lista os lotes com investimento, receita, lucro e margem (custo posto: mercadoria + despesas do lote)",
)
async def get_profit_ranking(
    skip: int = Query(0, ge=0),
    limit: int = Query(30, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        return await StockEntryService(db).get_profit_ranking(skip=skip, limit=limit, tenant_id=tenant_id)
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Erro ao calcular lucro por lote: {str(e)}")


@router.get(
    "/{entry_id}/costs",
    summary="Custos do lote",
    description="Detalha os custos que entram no custo das peças do lote: mercadoria e despesas do lote",
)
async def get_entry_costs(
    entry_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        return await StockEntryService(db).get_entry_costs(entry_id, tenant_id=tenant_id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))


@router.get(
    "/{entry_id}/has-sales",
    summary="Verificar se entrada tem vendas",
    description="Retorna se a entrada teve vendas (usado para validar exclusão)"
)
async def check_entry_has_sales(
    entry_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Verifica rapidamente se uma entrada teve vendas.

    Útil para UI validar se uma entrada pode ser excluída ou não.
    Entradas com vendas não devem ser excluídas pois são histórico.

    Args:
        entry_id: ID da entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        tenant_id: ID do tenant

    Returns:
        dict: {
            "has_sales": bool,
            "items_sold": int,
            "can_delete": bool
        }

    Examples:
        GET /stock-entries/1/has-sales

        Response:
        {
            "has_sales": true,
            "items_sold": 45,
            "can_delete": false
        }
    """
    try:
        from app.repositories.stock_entry_repository import StockEntryRepository

        repo = StockEntryRepository()
        entry = await repo.get_by_id(db, entry_id, include_items=True, tenant_id=tenant_id)

        if not entry:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Entrada {entry_id} não encontrada"
            )

        return {
            "has_sales": entry.has_sales,
            "items_sold": entry.items_sold,
            "can_delete": not entry.has_sales,  # Só pode deletar se não teve vendas
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao verificar vendas: {str(e)}"
        )


@router.get(
    "/removals",
    summary="Saídas sem venda",
    description="Tudo que saiu do estoque sem ser venda (baixa, perda, exclusão, ajuste), de todas as entradas da loja",
)
async def list_removals(
    start_date: Optional[date] = Query(None, description="Dia inicial (fuso do Brasil)"),
    end_date: Optional[date] = Query(None, description="Dia final (fuso do Brasil)"),
    reason: Optional[str] = Query(None, description="baixa_conferencia, perda, variacao_excluida, produto_excluido, entrada_excluida, ajuste_estoque, baixa_sem_registro"),
    entry_id: Optional[int] = Query(None),
    limit: int = Query(50, ge=1, le=200),
    skip: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from app.services.stock_flow_service import removals, REMOVAL_FILTER_REASONS
    if reason and reason not in REMOVAL_FILTER_REASONS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Motivo de saída desconhecido.")
    return await removals(db, tenant_id, start_date=start_date, end_date=end_date, reason=reason,
                          entry_id=entry_id, limit=limit, skip=skip)


@router.get(
    "/{entry_id}",
    response_model=StockEntryWithItems,
    summary="Detalhes da entrada",
    description="Retorna detalhes completos de uma entrada específica incluindo itens"
)
async def get_stock_entry(
    entry_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Retorna detalhes de uma entrada de estoque com seus itens.
    
    Args:
        entry_id: ID da entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        StockEntryWithItems: Dados completos da entrada com itens
        
    Raises:
        HTTPException 404: Se entrada não encontrada
        
    Examples:
        GET /stock-entries/1
        
        Response:
        {
            "id": 1,
            "entry_code": "ENTRY-2025-001",
            "entry_date": "2025-01-15",
            "entry_type": "local",
            "supplier_name": "Fornecedor ABC",
            "total_cost": 1600.00,
            "items": [
                {
                    "id": 1,
                    "product_id": 1,
                    "quantity_received": 50,
                    "quantity_remaining": 30,
                    "unit_cost": 15.00,
                    "total_cost": 750.00
                },
                ...
            ]
        }
    """
    try:
        from app.repositories.stock_entry_repository import StockEntryRepository
        import logging
        logger = logging.getLogger(__name__)

        logger.info(f"Buscando entrada {entry_id} para tenant {tenant_id}")
        repo = StockEntryRepository()
        entry = await repo.get_by_id(db, entry_id, include_items=True, tenant_id=tenant_id)

        if not entry:
            logger.warning(f"Entrada {entry_id} não encontrada para tenant {tenant_id}")
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Entrada {entry_id} não encontrada"
            )

        logger.info(f"Entrada {entry_id} encontrada com {len(entry.entry_items)} itens")
        from app.services.stock_flow_service import attach_flows
        await attach_flows(db, tenant_id, entry)   # vendidas = venda real; o que saiu sem venda vem à parte
        return entry

    except HTTPException:
        raise
    except Exception as e:
        import traceback
        import logging
        logger = logging.getLogger(__name__)
        logger.error(f"Erro ao buscar entrada {entry_id}: {str(e)}\n{traceback.format_exc()}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar entrada: {str(e)}"
        )


@router.get(
    "/{entry_id}/tracking",
    summary="Rastreio das peças da entrada",
    description="Por peça: recebidas, vendidas, com a cliente, saíram sem venda (com o motivo quando há registro) e em estoque",
)
async def get_entry_tracking(
    entry_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    from app.repositories.stock_entry_repository import StockEntryRepository
    from app.services.stock_flow_service import tracking
    entry = await StockEntryRepository().get_by_id(db, entry_id, include_items=True, tenant_id=tenant_id)
    if not entry:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Entrada {entry_id} não encontrada")
    from app.services.gift_service import hide_gifts_in_tracking
    return hide_gifts_in_tracking(await tracking(db, tenant_id, entry), current_user)


@router.get(
    "/{entry_id}/analytics",
    summary="Analytics da entrada",
    description="Retorna análises e métricas detalhadas de uma entrada"
)
async def get_entry_analytics(
    entry_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Retorna análises e métricas de uma entrada de estoque.
    
    Calcula:
    - Total investido
    - Quantidade de itens e produtos
    - Taxa de depleção (vendas vs estoque)
    - Produtos mais vendidos
    - Produtos com venda lenta
    
    Args:
        entry_id: ID da entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        Dict com análises da entrada
        
    Raises:
        HTTPException 404: Se entrada não encontrada
    """
    try:
        service = StockEntryService(db)
        analytics = await service.get_entry_analytics(entry_id, tenant_id=tenant_id)
        return analytics
    
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao calcular analytics: {str(e)}"
        )


@router.put(
    "/{entry_id}",
    response_model=StockEntryResponse,
    summary="Atualizar entrada",
    description="Atualiza dados de uma entrada de estoque. Requer permissões de admin ou seller."
)
async def update_stock_entry(
    entry_id: int,
    entry_data: StockEntryUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Atualiza dados de uma entrada de estoque.
    
    Campos atualizáveis:
    - entry_code, entry_date, entry_type
    - supplier_name, supplier_cnpj
    - supplier_contact, invoice_number
    - payment_method, notes
    
    ATENÇÃO: Não atualiza itens da entrada.
    Use endpoints específicos de entry_items para isso.
    
    Args:
        entry_id: ID da entrada
        entry_data: Dados para atualizar
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        
    Returns:
        StockEntryResponse: Entrada atualizada
        
    Raises:
        HTTPException 404: Se entrada não encontrada
        HTTPException 400: Se dados inválidos ou entry_code duplicado
        HTTPException 403: Se não tiver permissões
    """
    try:
        service = StockEntryService(db)
        entry = await service.update_entry(entry_id, entry_data, tenant_id=tenant_id, user=current_user)
        
        await db.commit()
        await db.refresh(entry)
        
        return entry
    
    except InvalidEntryData as e:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except FinanceError as e:
        # recusa do Financeiro ao mudar de onde saiu o dinheiro (gaveta sem saldo, mês fechado, conta que não serve)
        await db.rollback()
        code = (status.HTTP_404_NOT_FOUND if isinstance(e, FinanceNotFound)
                else status.HTTP_409_CONFLICT if isinstance(e, FinanceConflict) else status.HTTP_400_BAD_REQUEST)
        raise HTTPException(status_code=code, detail=str(e))
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(e)
        )
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao atualizar entrada: {str(e)}"
        )


@router.delete(
    "/{entry_id}",
    status_code=status.HTTP_200_OK,
    summary="Deletar entrada",
    description="Faz soft delete de uma entrada e produtos órfãos. Requer permissões de admin."
)
async def delete_stock_entry(
    entry_id: int,
    confirm_code: Optional[str] = Query(None, description="Código da entrada digitado para confirmar. O app sempre envia; se vier, tem que ser igual ao da entrada."),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Deleta uma entrada de estoque (soft delete).

    ATENÇÃO: Também exclui produtos que só existem nesta entrada (órfãos).

    Args:
        entry_id: ID da entrada
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin)

    Returns:
        dict: Informações sobre a exclusão

    Raises:
        HTTPException 404: Se entrada não encontrada
        HTTPException 400: Se entrada não puder ser deletada
        HTTPException 403: Se não tiver permissões
    """
    try:
        if confirm_code is not None:
            # confirmação forte: quem exclui digitou o código da entrada; se não confere, nada é excluído
            from sqlalchemy import select as _select
            from app.models.stock_entry import StockEntry as _SE
            row = (await db.execute(_select(_SE.entry_code).where(_SE.id == entry_id, _SE.tenant_id == tenant_id))).first()
            if row is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Entrada não encontrada")
            if (confirm_code or "").strip().lower() != (row[0] or "").strip().lower():
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                                    detail="O código digitado não confere com o da entrada. Nada foi excluído.")
        service = StockEntryService(db)
        result = await service.delete_entry(entry_id, tenant_id=tenant_id)

        await db.commit()
        await AuditService.log(db, "STOCK_ENTRY_DELETED",
            tenant_id=tenant_id, user_id=current_user.id, user_email=current_user.email,
            entity="stock_entry", entity_id=entry_id,
        )
        return result

    except ValueError as e:
        error_msg = str(e).lower()

        if "não encontrada" in error_msg:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(e)
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(e)
            )
    
    except HTTPException:
        raise   # a conferência do código (400/404) passa como está, não vira 500
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao deletar entrada: {str(e)}"
        )


@router.put(
    "/entry-items/{item_id}",
    response_model=EntryItemResponse,
    summary="Atualizar item de entrada",
    description="Atualiza quantidade e custo de um item de entrada com recálculo automático de inventário. Requer permissões de admin ou seller."
)
async def update_entry_item(
    item_id: int,
    item_data: EntryItemUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Atualiza um item de entrada com recálculo automático de inventário.

    FUNCIONALIDADES:
    - Atualiza quantity_received, unit_cost, notes
    - Recalcula inventário automaticamente quando quantidade muda
    - Recalcula total_cost da entrada quando custo/quantidade mudam
    - BLOQUEIA edição se o item já teve vendas (rastreabilidade FIFO)

    Campos atualizáveis:
    - quantity_received: Nova quantidade recebida (recalcula inventário)
    - unit_cost: Novo custo unitário (recalcula total da entrada)
    - notes: Observações do item

    VALIDAÇÕES:
    - Bloqueia edição se quantity_sold > 0 (rastreabilidade)
    - quantity_received deve ser > 0
    - unit_cost deve ser >= 0

    Args:
        item_id: ID do item a atualizar
        item_data: Dados para atualização (EntryItemUpdate)
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        tenant_id: ID do tenant

    Returns:
        EntryItemResponse: Item atualizado com inventário recalculado

    Raises:
        HTTPException 404: Se item não encontrado
        HTTPException 400: Se item tem vendas ou dados inválidos
        HTTPException 403: Se não tiver permissões

    Examples:
        PUT /stock-entries/entry-items/1
        {
            "quantity_received": 150,
            "unit_cost": 12.50,
            "notes": "Quantidade corrigida após recontagem"
        }

        Error response (item com vendas):
        {
            "detail": "Não é possível editar item que já teve vendas.
                       Este item já vendeu 25 unidade(s).
                       A rastreabilidade FIFO exige que itens com vendas não sejam modificados."
        }
    """
    try:
        service = StockEntryService(db)

        # Converter Pydantic model para dict
        item_dict = item_data.model_dump(exclude_unset=True)

        # Atualizar item com recálculo automático
        updated_item = await service.update_entry_item(
            item_id=item_id,
            item_data=item_dict,
            tenant_id=tenant_id,
        )

        return updated_item

    except ValueError as e:
        error_msg = str(e).lower()

        # Erro 404: Item não encontrado
        if "não encontrado" in error_msg:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(e)
            )
        # Erro 400: Validação (vendas, valores inválidos, etc.)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(e)
            )

    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao atualizar item: {str(e)}"
        )


@router.delete(
    "/entry-items/{item_id}",
    summary="Excluir um produto da entrada",
    description="Só é permitido se nenhuma peça do item foi vendida ou reservada. Refaz o estoque e o custo do lote.",
)
async def delete_entry_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        result = await StockEntryService(db).delete_entry_item(item_id, tenant_id=tenant_id)
        await AuditService.log(db, "ENTRY_ITEM_DELETED",
            tenant_id=tenant_id, user_id=current_user.id, user_email=current_user.email,
            entity="entry_item", entity_id=item_id,
        )
        return result
    except ValueError as e:
        code = status.HTTP_404_NOT_FOUND if "não encontrad" in str(e).lower() else status.HTTP_400_BAD_REQUEST
        raise HTTPException(status_code=code, detail=str(e))


class AddVariantToEntryRequest(BaseModel):
    """Peça de outra variação (cor/tamanho) de um produto já cadastrado, lançada numa entrada existente."""
    product_id: int
    color: Optional[str] = Field(None, max_length=50)
    size: Optional[str] = Field(None, max_length=20)
    quantity: int = Field(..., gt=0)
    cost_price: float = Field(..., ge=0)
    price: Optional[float] = Field(None, gt=0, description="Preço de venda (se vazio, usa o das outras variações)")
    sku: Optional[str] = Field(None, max_length=60, description="Opcional: o servidor gera e não repete")
    supplier_id: Optional[int] = Field(None, description="Fornecedor desta compra (padrão: o da entrada)")
    supplier_name: Optional[str] = Field(None, max_length=255, description="Ou o nome: acha pelo nome ou cria o cadastro")
    list_unit_cost: Optional[float] = Field(None, ge=0, description="Preço de tabela por peça (opcional); o pago é cost_price")


class EntryVariantLine(BaseModel):
    """Uma linha do lote: peça que o produto já tem (`variant_id`) ou combinação nova (`color` e/ou `size`)."""
    variant_id: Optional[int] = None
    color: Optional[str] = Field(None, max_length=50)
    size: Optional[str] = Field(None, max_length=20)
    quantity: int = Field(..., gt=0, le=1_000_000)
    cost_price: float = Field(..., ge=0)
    list_unit_cost: Optional[float] = Field(None, ge=0)
    price: Optional[float] = Field(None, gt=0)
    sku: Optional[str] = Field(None, max_length=60)


class AddVariantsBatchRequest(BaseModel):
    """Várias variações do mesmo produto lançadas de uma vez numa entrada existente (tudo ou nada)."""
    product_id: int
    items: List[EntryVariantLine] = Field(..., min_length=1, max_length=100)
    supplier_id: Optional[int] = Field(None, description="Fornecedor desta compra (padrão: o da entrada)")
    supplier_name: Optional[str] = Field(None, max_length=255)


@router.post(
    "/{entry_id}/variants/batch",
    summary="Lançar várias variações de um produto numa entrada existente, de uma vez",
    description="Mistura peças que o produto já tem e combinações novas de cor e tamanho; tudo numa transação.",
    status_code=status.HTTP_201_CREATED,
)
async def add_variants_batch_to_entry(
    entry_id: int,
    data: AddVariantsBatchRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        return await StockEntryService(db).add_variants_to_entry(
            entry_id, data.product_id, [i.model_dump() for i in data.items], tenant_id=tenant_id,
            supplier_id=data.supplier_id, supplier_name=data.supplier_name,
        )
    except ValueError as e:
        msg = str(e)
        code = status.HTTP_404_NOT_FOUND if "não encontrad" in msg.lower() else status.HTTP_400_BAD_REQUEST
        raise HTTPException(status_code=code, detail=msg)


@router.post(
    "/{entry_id}/variants",
    summary="Lançar outra variação de um produto numa entrada existente",
    description="Cria a variação (cor/tamanho) se ainda não existir e lança a quantidade na entrada, numa transação só.",
    status_code=status.HTTP_201_CREATED,
)
async def add_variant_to_entry(
    entry_id: int,
    data: AddVariantToEntryRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        return await StockEntryService(db).add_variant_to_entry(entry_id, data.model_dump(), tenant_id=tenant_id)
    except ValueError as e:
        msg = str(e)
        code = status.HTTP_404_NOT_FOUND if "não encontrad" in msg.lower() else status.HTTP_400_BAD_REQUEST
        raise HTTPException(status_code=code, detail=msg)


@router.post(
    "/{entry_id}/items",
    response_model=EntryItemResponse,
    summary="Adicionar item a entrada existente",
    description="Adiciona um novo produto a uma entrada de estoque existente. Atualiza inventário automaticamente."
)
async def add_item_to_entry(
    entry_id: int,
    item_data: EntryItemCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """
    Adiciona um novo item a uma entrada de estoque existente.

    Este endpoint permite vincular um produto (do catálogo ou ativo) a uma entrada
    de estoque já existente, criando o rastreamento FIFO necessário.

    FUNCIONALIDADES:
    - Cria novo EntryItem vinculado à entrada
    - Atualiza inventário do produto automaticamente
    - Recalcula total_cost da entrada
    - Marca produtos do catálogo como ativos

    Args:
        entry_id: ID da entrada existente
        item_data: Dados do item (product_id, quantity_received, unit_cost, selling_price, notes)
        db: Sessão do banco de dados
        current_user: Usuário autenticado (admin ou seller)
        tenant_id: ID do tenant

    Returns:
        EntryItemResponse: Item criado com dados completos

    Raises:
        HTTPException 404: Se entrada ou produto não encontrado
        HTTPException 400: Se dados inválidos

    Examples:
        POST /stock-entries/1/items
        {
            "product_id": 123,
            "quantity_received": 10,
            "unit_cost": 25.00,
            "selling_price": 49.90,
            "notes": "Adicionado após criação da entrada"
        }
    """
    try:
        service = StockEntryService(db)

        # Converter Pydantic model para dict
        item_dict = item_data.model_dump(exclude_unset=True)

        # Adicionar item à entrada
        new_item = await service.add_item_to_entry(
            entry_id=entry_id,
            item_data=item_dict,
            tenant_id=tenant_id,
        )

        # Buscar dados completos do produto para response
        from sqlalchemy import select, text
        from app.models.product import Product

        product_result = await db.execute(
            select(Product).where(Product.id == new_item.product_id)
        )
        product = product_result.scalar_one_or_none()

        return EntryItemResponse(
            id=new_item.id,
            entry_id=new_item.entry_id,
            product_id=new_item.product_id,
            product_name=product.name if product else "Produto",
            product_sku=product.sku if product else None,
            product_price=product.price if product else None,
            quantity_received=new_item.quantity_received,
            quantity_remaining=new_item.quantity_remaining,
            quantity_sold=0,  # Novo item, sem vendas
            unit_cost=float(new_item.unit_cost),
            total_cost=float(new_item.quantity_received * new_item.unit_cost),
            notes=new_item.notes,
            is_active=new_item.is_active,
            created_at=new_item.created_at,
            updated_at=new_item.updated_at,
        )

    except ValueError as e:
        error_msg = str(e).lower()

        # Erro 404: Entrada ou produto não encontrado
        if "não encontrad" in error_msg:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=str(e)
            )
        # Erro 400: Validação
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(e)
            )

    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao adicionar item: {str(e)}"
        )


class EntryItemCorrectionRequest(BaseModel):
    quantity_diff: int = Field(..., description="Diferença: positivo (+) adiciona, negativo (-) remove")
    reason: str = Field(..., min_length=5, max_length=500, description="Motivo da correção (obrigatório para auditoria)")


class EntryItemCorrectionResponse(BaseModel):
    message: str
    original_item_id: int
    quantity_diff: int
    new_quantity_remaining: int
    reason: str
    corrective_item_id: Optional[int] = None


@router.post(
    "/entry-items/{item_id}/correct",
    response_model=EntryItemCorrectionResponse,
    summary="Corrigir item com auditoria",
    description="Cria correção auditada em vez de bloquear edição após vendas. diff>0 adiciona unidades, diff<0 remove."
)
async def correct_entry_item(
    item_id: int,
    data: EntryItemCorrectionRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER])),
    tenant_id: int = Depends(get_current_tenant_id),
):
    try:
        result = await StockEntryService(db).correct_entry_item(
            item_id=item_id,
            quantity_diff=data.quantity_diff,
            reason=data.reason,
            tenant_id=tenant_id,
            user_id=current_user.id,
        )
        await AuditService.log(db, "STOCK_ADJUSTMENT",
            tenant_id=tenant_id, user_id=current_user.id, user_email=current_user.email,
            entity="entry_item", entity_id=item_id,
            detail={"quantity_diff": data.quantity_diff, "reason": data.reason},
        )
        return result
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except Exception as e:
        logger.exception("Erro inesperado na entrada de estoque")
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"Erro ao corrigir item: {str(e)}")
