"""
Endpoints de produtos - Listagem, Detalhes, Criação, Atualização e Deleção.
"""
from fastapi import APIRouter, Depends, HTTPException, status, Query, File, UploadFile, Body
from sqlalchemy import or_, select, text
from app.utils.variant_code import format_variant_code
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from typing import List, Optional

from app.core.database import get_db
from app.schemas.product import (
    ProductResponse,
    ProductCreate,
    ProductUpdate,
    ProductStatusResponse,
    ProductQuantityAdjustRequest,
    ProductQuantityAdjustResponse,
)
from app.services.product_service import ProductService, ProductHasEntries
from app.repositories.product_repository import ProductRepository
from app.repositories.inventory_repository import InventoryRepository
from app.repositories.entry_item_repository import EntryItemRepository
from app.api.deps import get_current_active_user, require_role, get_current_tenant_id
from app.models.user import User, UserRole
from app.models.product import Product
from app.models.category import Category

router = APIRouter(prefix="/products", tags=["Produtos"])

# Cache de categorias para evitar múltiplas queries
_category_cache: dict = {}


async def get_category_data(db: AsyncSession, category_id: int, tenant_id: int) -> dict | None:
    """Busca dados da categoria (da própria loja) com cache por (tenant, id)."""
    key = (tenant_id, category_id)
    if key in _category_cache:
        return _category_cache[key]

    result = await db.execute(
        text("SELECT id, name, description, parent_id, is_active, created_at, updated_at FROM categories WHERE id = :cat_id AND tenant_id = :tid"),
        {"cat_id": category_id, "tid": tenant_id}
    )
    row = result.fetchone()
    if row:
        data = {
            "id": row[0],
            "name": row[1],
            "description": row[2],
            "parent_id": row[3],
            "is_active": row[4],
            "created_at": row[5],
            "updated_at": row[6]
        }
        _category_cache[key] = data
        return data
    return None


async def build_product_responses(
    products: list,
    db: AsyncSession,
    tenant_id: int,
) -> list[dict]:
    """Monta a resposta completa de VÁRIOS produtos com 3 consultas no total (categorias, estoque mínimo e
    variações com estoque FIFO), não importa quantos produtos sejam. Antes eram 4 consultas POR produto."""
    from datetime import datetime
    from sqlalchemy import bindparam

    if not products:
        return []
    pids = [p.id for p in products]
    cat_ids = sorted({p.category_id for p in products if p.category_id})

    categories: dict = {}
    if cat_ids:
        rows = (await db.execute(
            text("SELECT id, name, description, parent_id, is_active, created_at, updated_at FROM categories WHERE id IN :ids AND tenant_id = :tid").bindparams(bindparam("ids", expanding=True)),
            {"ids": cat_ids, "tid": tenant_id},
        )).fetchall()
        categories = {r[0]: {"id": r[0], "name": r[1], "description": r[2], "parent_id": r[3], "is_active": r[4],
                             "created_at": r[5], "updated_at": r[6]} for r in rows}

    min_stock: dict = {}
    for pid, ms in (await db.execute(
        text("SELECT product_id, min_stock FROM inventory WHERE product_id IN :ids AND tenant_id = :tid ORDER BY id DESC").bindparams(bindparam("ids", expanding=True)),
        {"ids": pids, "tid": tenant_id},
    )).fetchall():
        min_stock[pid] = ms  # ORDER BY id DESC: o registro mais antigo vence, como o LIMIT 1 de antes

    variants_by_product: dict = {}
    for v in (await db.execute(
        text("""
            SELECT pv.product_id, pv.id, pv.sku, pv.size, pv.color, pv.price, pv.cost_price, pv.is_active,
                   COALESCE(SUM(CASE WHEN se.is_active = true THEN ei.quantity_remaining ELSE 0 END), 0) AS current_stock
            FROM product_variants pv
            LEFT JOIN entry_items ei ON ei.variant_id = pv.id AND ei.is_active = true
            LEFT JOIN stock_entries se ON se.id = ei.entry_id
            WHERE pv.product_id IN :ids AND pv.tenant_id = :tid AND pv.is_active = true
            GROUP BY pv.id
            ORDER BY pv.product_id, pv.size, pv.color
        """).bindparams(bindparam("ids", expanding=True)),
        {"ids": pids, "tid": tenant_id},
    )).fetchall():
        variants_by_product.setdefault(v[0], []).append({
            "id": v[1], "sku": v[2], "size": v[3], "color": v[4],
            "price": float(v[5]) if v[5] else 0.0,
            "cost_price": float(v[6]) if v[6] else None,
            "is_active": v[7],
            "current_stock": int(v[8]) if v[8] is not None else 0,
        })

    out = []
    for product in products:
        variants_list = variants_by_product.get(product.id, [])
        first = min(variants_list, key=lambda x: x["id"]) if variants_list else None  # a variação mais antiga representa o produto
        out.append({
            "id": product.id,
            "name": product.name,
            "description": product.description,
            "sku": first["sku"] if first else f"PROD-{product.id}",
            "price": first["price"] if first and first["price"] else (float(product.base_price) if product.base_price else 1.0),
            "cost_price": first["cost_price"] if first else None,
            "category_id": product.category_id,
            "category": categories.get(product.category_id) if product.category_id else None,
            "brand": product.brand,
            "color": first["color"] if first else None,
            "size": first["size"] if first else None,
            "gender": product.gender,
            "material": product.material,
            "is_digital": product.is_digital,
            "is_activewear": product.is_activewear,
            "is_catalog": product.is_catalog,
            "is_active": product.is_active,
            "image_url": product.image_url,
            "created_at": product.created_at or datetime.utcnow(),
            "updated_at": product.updated_at or datetime.utcnow(),
            # estoque do produto = soma FIFO das variações (fonte de verdade)
            "current_stock": sum(v["current_stock"] for v in variants_list),
            "min_stock_threshold": min_stock.get(product.id),
            "entry_items": [],
            "variants": variants_list,
            "variant_count": len(variants_list),
            "base_price": float(product.base_price) if product.base_price else None,
        })
    return out


async def build_product_response(
    product: Product,
    db: AsyncSession,
    inventory_repo: InventoryRepository,
    tenant_id: int,
    include_entries: bool = False
) -> dict:
    """Resposta completa de UM produto (mesmo montador da lista)."""
    return (await build_product_responses([product], db, tenant_id))[0]


async def enrich_product_with_stock(product, inventory_repo: InventoryRepository):
    """Helper para adicionar informações de estoque ao produto."""
    inventory = await inventory_repo.get_by_product(product.id)
    if inventory:
        product.current_stock = inventory.quantity
        product.min_stock_threshold = inventory.min_stock
    else:
        product.current_stock = 0
        product.min_stock_threshold = 0
    return product


async def _build_responses_safe(products, db, inventory_repo, tenant_id):
    """Monta a resposta de VÁRIOS produtos em lote; produto com dado estranho é registrado e pulado, em vez de
    derrubar a lista inteira (um produto ruim antes causava erro 500 na lista de toda a loja)."""
    resps = await build_product_responses(list(products), db, tenant_id)
    ok = []
    for product, resp in zip(products, resps):
        try:
            ProductResponse.model_validate(resp)
            ok.append(resp)
        except Exception as e:  # noqa: BLE001
            try:
                from app.services.error_log_service import record_error
                await record_error(message=f"Produto {getattr(product, 'id', '?')} fora do formato na lista; pulado: {str(e)[:200]}",
                                   level="warning", source="api", error_type="produto_invalido", tenant_id=tenant_id)
            except Exception:  # noqa: BLE001
                pass
    return ok


@router.get("/name-check", summary="Já existe produto com este nome?")
async def check_product_name(
    name: str = Query(..., min_length=1),
    db: AsyncSession = Depends(get_db),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """O cadastro pergunta antes de criar: com o mesmo nome, oferece usar o produto que já existe."""
    found = await ProductRepository(db).find_by_name(tenant_id, name)
    if not found:
        return {"exists": False}
    code = f"#{found.code_number:03d}" if found.code_number else None
    return {"exists": True, "product": {"id": found.id, "name": found.name, "code": code}}


@router.get(
    "/",
    response_model=List[ProductResponse],
    summary="Listar produtos",
    description="Lista produtos com paginação e filtros opcionais por categoria ou busca"
)
@router.get(
    "",
    response_model=List[ProductResponse],
    include_in_schema=False
)
async def list_products(
    skip: int = Query(0, ge=0, description="Número de registros para pular"),
    limit: int = Query(100, ge=1, le=1000, description="Limite de registros por página"),
    category_id: Optional[int] = Query(None, description="Filtrar por ID da categoria"),
    search: Optional[str] = Query(None, description="Buscar por nome, SKU ou marca"),
    has_stock: bool = Query(False, description="Filtrar apenas produtos com estoque disponível"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db)
):
    """
    Listar produtos com filtros opcionais.
    
    Args:
        skip: Número de registros para pular (paginação)
        limit: Limite de registros por página (máximo 1000)
        category_id: ID da categoria para filtrar produtos
        search: Termo de busca para nome, SKU ou marca
        db: Sessão do banco de dados
        
    Returns:
        List[ProductResponse]: Lista de produtos encontrados
        
    Examples:
        - GET /products?skip=0&limit=10
        - GET /products?category_id=1
        - GET /products?search=legging
        - GET /products?search=LEG-001
    """
    product_repo = ProductRepository(db)
    inventory_repo = InventoryRepository(db)
    entry_item_repo = EntryItemRepository()
    
    try:
        # NOVA LÓGICA: Se has_stock=True, buscar APENAS produtos com estoque no FIFO
        if has_stock:
            # 1. Buscar IDs de produtos com estoque (FIFO é fonte da verdade)
            products_with_stock_ids = await entry_item_repo.get_products_with_stock(db, tenant_id)
            
            if not products_with_stock_ids:
                return []  # Nenhum produto com estoque
            
            # 2. Buscar produtos diretamente pelos IDs (não precisa paginar muito, são poucos)
            stmt = select(Product).where(
                Product.id.in_(products_with_stock_ids),
                Product.is_active == True,
                Product.tenant_id == tenant_id
            )
            
            # Aplicar filtros adicionais
            if search:
                search_term = f"%{search}%"
                stmt = stmt.where(
                    or_(
                        Product.name.ilike(search_term),
                        Product.sku.ilike(search_term),
                        Product.brand.ilike(search_term)
                    )
                )
            
            if category_id:
                stmt = stmt.where(Product.category_id == category_id)
            
            # Ordenar e paginar
            stmt = stmt.order_by(Product.created_at.desc(), Product.id.desc()).offset(skip).limit(limit)
            
            result = await db.execute(stmt)
            products = result.scalars().all()
            
            # 3. Construir responses completos
            responses = await _build_responses_safe(products, db, inventory_repo, tenant_id)
            return responses

        # LÓGICA ORIGINAL: Listar todos os produtos (sem filtro de estoque)
        # Importante: Excluir produtos órfãos (sem EntryItems ativos)
        
        # Primeiro, buscar produtos conforme filtros
        if search:
            products = await product_repo.search(search, tenant_id=tenant_id)
        elif category_id:
            products = await product_repo.get_by_category(category_id, tenant_id=tenant_id)
        else:
            products = await product_repo.get_multi(db, skip=skip, limit=limit, tenant_id=tenant_id)

        # Busca e categoria devolvem tudo que combina: o corte da página vem aqui (com 2.600 produtos a busca levava 19 s)
        if search or category_id:
            products = list(products)[skip: skip + limit]

        # Construir responses — mostrar todos os produtos do tenant (incluindo sem estoque)
        responses = await _build_responses_safe(products, db, inventory_repo, tenant_id)
        return responses
        
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao listar produtos: {str(e)}"
        )


@router.get(
    "/low-stock",
    response_model=List[dict],
    summary="Produtos com estoque baixo",
    description="Lista produtos com estoque abaixo do mínimo configurado"
)
async def get_low_stock(
    threshold: Optional[int] = Query(None, ge=0, description="Threshold customizado (usa min_stock se não fornecido)"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user)
):
    """
    Listar produtos com estoque baixo.
    
    Requer autenticação.
    
    Args:
        threshold: Threshold customizado para considerar estoque baixo
                  Se não fornecido, usa o min_stock de cada produto
        db: Sessão do banco de dados
        current_user: Usuário autenticado
        
    Returns:
        List[dict]: Lista de produtos com estoque baixo, incluindo:
            - product_id: ID do produto
            - name: Nome do produto
            - sku: SKU do produto
            - current_stock: Estoque atual
            - min_stock: Estoque mínimo
            - deficit: Diferença (negativa se abaixo do mínimo)
            
    Raises:
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 500: Se houver erro ao buscar produtos
    """
    product_repo = ProductRepository(db)
    entry_item_repo = EntryItemRepository()
    
    try:
        # Buscar produtos com estoque baixo
        products = await product_repo.get_low_stock(threshold, tenant_id=tenant_id)

        # FIFO STRICT: filtrar produtos órfãos (sem EntryItems) — eles nunca devem aparecer
        products_with_entries_ids = await entry_item_repo.get_products_with_entries(db, tenant_id)
        
        # Formatar resposta com informações de estoque detalhadas
        result = []
        for product in products:
            # FIFO STRICT: ignorar produto órfão (sem EntryItems)
            if product.id not in products_with_entries_ids:
                continue

            # Evita lazy load acidental em contexto async ao serializar a resposta.
            inventories = product.__dict__.get("inventory") or []
            variants = product.__dict__.get("variants") or []
            inventory = inventories[0] if inventories else None
            active_variant = next((variant for variant in variants if variant.is_active), None)
            
            if not inventory:
                continue
            
            current_stock = inventory.quantity
            min_stock_value = threshold if threshold is not None else inventory.min_stock
            price = active_variant.price if active_variant and active_variant.price is not None else product.base_price
            sku = active_variant.sku if active_variant else None
            
            result.append({
                "product_id": product.id,
                "name": product.name,
                "sku": sku,
                "barcode": None,
                "category_id": product.category_id,
                "current_stock": current_stock,
                "min_stock": min_stock_value,
                "deficit": min_stock_value - current_stock,
                "price": float(price) if price else 0.0
            })
        
        # Ordenar por déficit (maior déficit primeiro)
        result.sort(key=lambda x: x["deficit"], reverse=True)
        
        return result
        
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar produtos com estoque baixo: {str(e)}"
        )


@router.get(
    "/active",
    response_model=List[ProductResponse],
    summary="Listar produtos ativos da loja",
    description="Lista apenas produtos que o lojista já ativou (não inclui catálogo)"
)
async def list_active_products(
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user)
):
    """
    Lista produtos da loja que possuem estoque vinculado (EntryItems).
    Usado no PDV — apenas produtos com rastreabilidade FIFO aparecem aqui.
    """
    try:
        service = ProductService(db)
        products = await service.get_active_products(
            tenant_id=tenant_id,
            skip=skip,
            limit=limit
        )

        # Construir responses completos
        inventory_repo = InventoryRepository(db)
        responses = await _build_responses_safe(products, db, inventory_repo, tenant_id)
        return responses

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao listar produtos ativos: {str(e)}"
        )






@router.get(
    "/status",
    response_model=List[ProductStatusResponse],
    summary="Status de estoque por produto",
    description="Classifica produtos em in_stock, depleted, never_stocked"
)
async def get_products_status(
    include_catalog: bool = Query(False, description="Incluir produtos do catálogo"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user)
):
    """
    Retorna o status de estoque para os produtos do tenant atual.

    - in_stock: estoque atual > 0
    - depleted: já teve entradas mas estoque atual == 0
    - never_stocked: nunca teve entradas
    """
    try:
        service = ProductService(db)
        return await service.get_products_status(tenant_id=tenant_id, include_catalog=include_catalog)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao obter status dos produtos: {str(e)}"
        )


@router.get(
    "/sku/{sku}",
    response_model=ProductResponse,
    summary="Buscar produto por SKU",
    description="Retorna produto pelo código SKU"
)
async def get_product_by_sku(
    sku: str,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db)
):
    """
    Obter produto por SKU.
    
    Args:
        sku: Código SKU do produto
        db: Sessão do banco de dados
        
    Returns:
        ProductResponse: Dados do produto
        
    Raises:
        HTTPException 404: Se produto não for encontrado
    """
    product_repo = ProductRepository(db)
    inventory_repo = InventoryRepository(db)

    try:
        product = await product_repo.get_by_sku(sku, tenant_id=tenant_id)

        if not product:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Produto com SKU '{sku}' não encontrado"
            )

        return await build_product_response(product, db, inventory_repo, tenant_id)

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar produto: {str(e)}"
        )


@router.get(
    "/barcode/{barcode}",
    response_model=ProductResponse,
    summary="Buscar produto por código de barras",
    description="Retorna produto pelo código de barras"
)
async def get_product_by_barcode(
    barcode: str,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db)
):
    """
    Obter produto por código de barras.

    Args:
        barcode: Código de barras do produto
        db: Sessão do banco de dados

    Returns:
        ProductResponse: Dados do produto

    Raises:
        HTTPException 404: Se produto não for encontrado
    """
    product_repo = ProductRepository(db)

    try:
        product = await product_repo.get_by_barcode(barcode, tenant_id=tenant_id)

        if not product:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Produto com código de barras '{barcode}' não encontrado"
            )

        return product

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar produto: {str(e)}"
        )


@router.post(
    "/{product_id}/generate-barcode",
    response_model=dict,
    summary="Gerar código de barras",
    description="Gera um código de barras EAN-13 único para o produto"
)
async def generate_product_barcode(
    product_id: int,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER]))
):
    """
    Gera um código de barras EAN-13 único para o produto.

    O código segue o formato: 789{TT}{SSSSSSS}{C}
    - 789: Prefixo Brasil (GS1)
    - TT: Tenant ID (2 dígitos)
    - SSSSSSS: Sequencial (7 dígitos)
    - C: Dígito verificador

    Args:
        product_id: ID do produto
        tenant_id: ID do tenant
        db: Sessão do banco de dados
        current_user: Usuário autenticado

    Returns:
        dict: {barcode: str, product_id: int}

    Raises:
        HTTPException 404: Se produto não encontrado
        HTTPException 400: Se produto já tem código de barras
    """
    from app.services.barcode_service import BarcodeService

    product_repo = ProductRepository(db)

    try:
        # Buscar produto
        product = await product_repo.get(db, product_id, tenant_id=tenant_id)

        if not product:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Produto com ID {product_id} não encontrado"
            )

        # Verificar se já tem barcode
        if product.barcode:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Produto já possui código de barras: {product.barcode}"
            )

        # Gerar código de barras
        barcode_service = BarcodeService(db)
        barcode = await barcode_service.generate_unique_barcode(tenant_id)

        # Atualizar produto
        await product_repo.update(db, id=product_id, obj_in={"barcode": barcode}, tenant_id=tenant_id)
        await db.commit()

        return {
            "barcode": barcode,
            "product_id": product_id,
            "message": "Código de barras gerado com sucesso"
        }

    except HTTPException:
        raise
    except Exception as e:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao gerar código de barras: {str(e)}"
        )


@router.post(
    "/generate-barcode",
    response_model=dict,
    summary="Gerar código de barras (sem produto)",
    description="Gera um código de barras EAN-13 único para uso futuro"
)
async def generate_standalone_barcode(
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER, UserRole.SELLER]))
):
    """
    Gera um código de barras EAN-13 único sem associar a um produto.

    Útil para pré-gerar códigos para etiquetas ou durante criação de produto.

    Returns:
        dict: {barcode: str, valid: bool}
    """
    from app.services.barcode_service import BarcodeService

    try:
        barcode_service = BarcodeService(db)
        barcode = await barcode_service.generate_unique_barcode(tenant_id)

        return {
            "barcode": barcode,
            "valid": BarcodeService.validate_ean13(barcode),
            "format": "EAN-13",
            "message": "Código de barras gerado com sucesso"
        }

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao gerar código de barras: {str(e)}"
        )


@router.get(
    "/{product_id}",
    response_model=ProductResponse,
    summary="Obter detalhes do produto",
    description="Retorna informações completas de um produto específico"
)
async def get_product(
    product_id: int,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db)
):
    """
    Obter detalhes de um produto com histórico FIFO de entradas.
    """
    try:
        # Buscar produto via SQL direto
        result = await db.execute(
            text("""
                SELECT id, name, description, category_id, brand, gender, material,
                       is_digital, is_activewear, is_catalog, is_active, image_url,
                       created_at, updated_at
                FROM products 
                WHERE id = :pid AND tenant_id = :tid
            """),
            {"pid": product_id, "tid": tenant_id}
        )
        row = result.fetchone()
        
        if not row:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Produto com ID {product_id} não encontrado"
            )

        # Categoria — row[3] é category_id (row[2] é description)
        category_data = await get_category_data(db, row[3], tenant_id) if row[3] else None

        # Estoque
        inv_result = await db.execute(
            text("SELECT quantity, min_stock FROM inventory WHERE product_id = :pid AND tenant_id = :tid"),
            {"pid": product_id, "tid": tenant_id}
        )
        inv_row = inv_result.fetchone()
        current_stock = inv_row[0] if inv_row else 0
        min_stock_threshold = inv_row[1] if inv_row else None
        
        # Variante
        variant_result = await db.execute(
            text("""
                SELECT sku, price, cost_price, color, size 
                FROM product_variants 
                WHERE product_id = :pid AND tenant_id = :tid AND is_active = true
                LIMIT 1
            """),
            {"pid": product_id, "tid": tenant_id}
        )
        variant_row = variant_result.fetchone()

        # Todas as variantes com estoque FIFO por variante
        all_variants_result = await db.execute(
            text("""
                SELECT
                    pv.id, pv.sku, pv.size, pv.color, pv.price, pv.cost_price, pv.is_active,
                    COALESCE(SUM(CASE WHEN se.is_active = true THEN ei.quantity_remaining ELSE 0 END), 0) AS current_stock
                FROM product_variants pv
                LEFT JOIN entry_items ei ON ei.variant_id = pv.id AND ei.is_active = true
                LEFT JOIN stock_entries se ON se.id = ei.entry_id
                WHERE pv.product_id = :pid AND pv.tenant_id = :tid
                GROUP BY pv.id, pv.sku, pv.size, pv.color, pv.price, pv.cost_price, pv.is_active
                ORDER BY pv.id
            """),
            {"pid": product_id, "tid": tenant_id}
        )
        variants_list = [
            {
                "id": v[0],
                "sku": v[1],
                "size": v[2],
                "color": v[3],
                "price": float(v[4]) if v[4] else 0.0,
                "cost_price": float(v[5]) if v[5] else None,
                "is_active": v[6],
                "current_stock": int(v[7]) if v[7] is not None else 0,
            }
            for v in all_variants_result.fetchall()
        ]

        # current_stock do produto = soma FIFO das variantes (fonte de verdade)
        current_stock = sum(v["current_stock"] for v in variants_list) if variants_list else (inv_row[0] if inv_row else 0)

        # Verificar se produto possui vendas não canceladas (bloqueia exclusão)
        sales_count_row = await db.execute(
            text(
                "SELECT COUNT(*) FROM sale_items si "
                "LEFT JOIN product_variants pv ON si.variant_id = pv.id "
                "JOIN sales s ON s.id = si.sale_id "
                "WHERE si.tenant_id = :tid AND si.is_active = true "
                "AND UPPER(CAST(s.status AS TEXT)) NOT IN ('CANCELLED', 'REFUNDED') "
                "AND (si.product_id = :pid OR pv.product_id = :pid)"
            ),
            {"pid": product_id, "tid": tenant_id},
        )
        has_sales = int(sales_count_row.scalar() or 0) > 0

        # Entradas de estoque (FIFO) associadas ao produto
        entry_items_result = await db.execute(
            text("""
                SELECT
                    ei.id           AS entry_item_id,
                    ei.entry_id     AS entry_id,
                    se.entry_code,
                    se.entry_date,
                    se.entry_type,
                    ei.quantity_received,
                    ei.quantity_remaining,
                    (ei.quantity_received - ei.quantity_remaining) AS quantity_sold,
                    ei.unit_cost,
                    se.supplier_name,
                    ei.variant_id,
                    pv.color,
                    pv.size,
                    pv.product_code,
                    pv.variant_number,
                    COALESCE(pv.is_active, true),
                    COALESCE(ei.supplier_id, se.supplier_id),
                    COALESCE(isup.name, se.supplier_name)
                FROM entry_items ei
                JOIN stock_entries se ON se.id = ei.entry_id
                LEFT JOIN product_variants pv ON pv.id = ei.variant_id
                LEFT JOIN suppliers isup ON isup.id = COALESCE(ei.supplier_id, se.supplier_id)
                WHERE ei.product_id = :pid
                  AND se.tenant_id  = :tid
                  AND se.is_active  = true
                ORDER BY se.entry_date ASC, ei.id ASC
            """),
            {"pid": product_id, "tid": tenant_id}
        )
        entry_rows = entry_items_result.fetchall()
        # "Vendido" é venda de verdade (camadas FIFO das vendas válidas, menos devolvidas), NÃO recebido - restante: peça que saiu por baixa
        # da conferência, variação excluída ou brinde é "saiu sem venda". Mesma conta do rastreio da entrada (stock_flow_service).
        from app.models.entry_item import EntryItem as _EntryItem
        from app.services.stock_flow_service import item_flows as _item_flows
        _orm_items = []
        if entry_rows:
            _orm_items = list((await db.execute(
                select(_EntryItem).where(_EntryItem.id.in_([r[0] for r in entry_rows]), _EntryItem.tenant_id == tenant_id)
            )).scalars().all())
        _flows = await _item_flows(db, tenant_id, _orm_items) if _orm_items else {}
        entry_items_list = []
        for r in entry_rows:
            f = _flows.get(r[0])
            sold = (f["sold"] + f["with_customer"]) if f else r[7]
            removed = (f["removed"] + f["gifted"]) if f else 0
            entry_items_list.append({
                "entry_item_id": r[0],
                "entry_id": r[1],
                "entry_code": r[2],
                "entry_date": r[3],
                "entry_type": r[4],
                "quantity_received": r[5],
                "quantity_remaining": r[6],
                "quantity_sold": sold,
                "quantity_removed": removed,
                "unit_cost": float(r[8]) if r[8] else 0.0,
                "supplier_name": r[9],
                "variant_id": r[10],
                "variant_color": r[11],
                "variant_size": r[12],
                "variant_code": format_variant_code(r[13], r[14]),
                "variant_active": bool(r[15]),
                "item_supplier_id": r[16],
                "item_supplier_name": r[17],
            })

        return {
            "id": row[0],
            "name": row[1],
            "description": row[2],
            "sku": variant_row[0] if (variant_row and variant_row[0]) else f"PROD-{row[0]}",
            "price": float(variant_row[1]) if variant_row and variant_row[1] else 1.0,
            "cost_price": float(variant_row[2]) if variant_row and variant_row[2] else None,
            "category_id": row[3],
            "category": category_data,
            "brand": row[4],
            "color": variant_row[3] if variant_row else None,
            "size": variant_row[4] if variant_row else None,
            "gender": row[5],
            "material": row[6],
            "is_digital": row[7],
            "is_activewear": row[8],
            "is_catalog": row[9],
            "is_active": row[10],
            "image_url": row[11],
            "created_at": row[12],
            "updated_at": row[13],
            "current_stock": current_stock,
            "min_stock_threshold": min_stock_threshold,
            "entry_items": entry_items_list,
            "variants": variants_list,
            "variant_count": len(variants_list),
            "has_sales": has_sales,
        }

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao buscar produto: {str(e)}"
        )



# ============================================================================
# ENDPOINTS DE CRIAÇÃO, ATUALIZAÇÃO E DELEÇÃO
# ============================================================================


@router.post(
    "/",
    response_model=ProductResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar novo produto",
    description="Cria um novo produto no sistema (requer permissão de Admin ou Manager)"
)
@router.post(
    "",
    response_model=ProductResponse,
    status_code=status.HTTP_201_CREATED,
    include_in_schema=False
)
async def create_product(
    product_data: ProductCreate,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Criar novo produto.
    
    Requer permissão de ADMIN.
    
    Args:
        product_data: Dados do produto a ser criado (inclui estoque inicial)
        db: Sessão do banco de dados
        current_user: Usuário autenticado (Admin)
        
    Returns:
        ProductResponse: Produto criado com ID gerado
        
    Raises:
        HTTPException 400: Se dados forem inválidos ou SKU/barcode duplicados
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 403: Se usuário não tiver permissão
        HTTPException 500: Se houver erro ao criar produto
        
    Example Request Body:
        {
            "name": "Legging Premium",
            "sku": "LEG-001",
            "barcode": "7891234567890",
            "price": 89.90,
            "cost_price": 45.00,
            "category_id": 1,
            "brand": "FitWear",
            "color": "Preto",
            "size": "M",
            "gender": "Feminino",
            "material": "Poliamida",
            "is_activewear": true,
            "initial_stock": 10,
            "min_stock": 5
        }
    """
    import logging
    logger = logging.getLogger(__name__)
    
    product_service = ProductService(db)
    
    try:
        # Log dos dados recebidos
        logger.info(f" Dados recebidos: {product_data.model_dump()}")
        
        # Extrair dados de estoque do schema
        initial_stock = product_data.initial_stock or 0
        min_stock = product_data.min_stock or 5
        
        logger.info(f" Estoque extraído - initial_stock: {initial_stock}, min_stock: {min_stock}")
        logger.info(f" Chamando service.create_product com initial_quantity={initial_stock}")
        
        # Garantir mapeamento sale_price -> price (compatibilidade)
        if product_data.price is None and getattr(product_data, "sale_price", None) is not None:
            product_data.price = product_data.sale_price  # type: ignore

        product = await product_service.create_product(
            product_data,
            initial_quantity=initial_stock,
            min_stock=min_stock,
            tenant_id=tenant_id,
            user_id=current_user.id,
        )

        logger.info(f" Produto criado com sucesso - ID: {product.id}")

        inventory_repo = InventoryRepository(db)
        return await build_product_response(product, db, inventory_repo, tenant_id)

    except ValueError as e:
        # Erros de validação (SKU duplicado, categoria inválida, etc)
        logger.warning(f"️ Erro de validação: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e)
        )
    except Exception as e:
        # Erro genérico com log detalhado
        import traceback
        logger.error(f" ERRO ao criar produto: {str(e)}")
        logger.error(f" Tipo do erro: {type(e).__name__}")
        logger.error(f" Traceback completo:\n{traceback.format_exc()}")
        
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao criar produto: {str(e)}"
        )


@router.put(
    "/{product_id}",
    response_model=ProductResponse,
    summary="Atualizar produto",
    description="Atualiza dados de um produto existente (requer permissão de Admin ou Manager)"
)
async def update_product(
    product_id: int,
    product_data: ProductUpdate,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Atualizar produto existente.
    
    Requer permissão de ADMIN.
    
    Args:
        product_id: ID do produto a ser atualizado
        product_data: Dados parciais ou completos para atualização
        db: Sessão do banco de dados
        current_user: Usuário autenticado (Admin)
        
    Returns:
        ProductResponse: Produto atualizado
        
    Raises:
        HTTPException 400: Se dados forem inválidos
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 403: Se usuário não tiver permissão
        HTTPException 404: Se produto não for encontrado
        HTTPException 500: Se houver erro ao atualizar produto
        
    Example Request Body (parcial):
        {
            "price": 99.90,
            "cost_price": 50.00
        }
    """
    product_service = ProductService(db)
    inventory_repo = InventoryRepository(db)

    try:
        product = await product_service.update_product(product_id, product_data, tenant_id=tenant_id)
        return await build_product_response(product, db, inventory_repo, tenant_id)

    except ValueError as e:
        error_msg = str(e).lower()
        
        # Determinar código de status apropriado
        if "não encontrado" in error_msg or "not found" in error_msg:
            status_code = status.HTTP_404_NOT_FOUND
        else:
            status_code = status.HTTP_400_BAD_REQUEST
            
        raise HTTPException(
            status_code=status_code,
            detail=str(e)
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao atualizar produto: {str(e)}"
        )


@router.patch(
    "/{product_id}/price",
    response_model=ProductResponse,
    summary="Atualizar preço do produto",
    description="Atualiza apenas o preço e custo de um produto (requer permissão de Admin)"
)
async def update_product_price(
    product_id: int,
    price: float = Query(..., gt=0, description="Novo preço de venda"),
    cost_price: Optional[float] = Query(None, ge=0, description="Novo preço de custo"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Atualizar preço do produto.
    
    Endpoint simplificado para atualização rápida de preços.
    Requer permissão de ADMIN.
    
    Args:
        product_id: ID do produto
        price: Novo preço de venda (obrigatório, > 0)
        cost_price: Novo preço de custo (opcional, >= 0)
        db: Sessão do banco de dados
        current_user: Usuário autenticado (Admin)
        
    Returns:
        ProductResponse: Produto com preço atualizado
        
    Raises:
        HTTPException 400: Se preço for inválido
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 403: Se usuário não tiver permissão
        HTTPException 404: Se produto não for encontrado
        
    Example:
        PATCH /products/1/price?price=99.90&cost_price=50.00
    """
    product_service = ProductService(db)
    
    try:
        product = await product_service.update_product_price(
            product_id, 
            price, 
            cost_price,
            tenant_id=tenant_id,
        )
        return product
        
    except ValueError as e:
        error_msg = str(e).lower()
        
        if "não encontrado" in error_msg or "not found" in error_msg:
            status_code = status.HTTP_404_NOT_FOUND
        else:
            status_code = status.HTTP_400_BAD_REQUEST
            
        raise HTTPException(
            status_code=status_code,
            detail=str(e)
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao atualizar preço: {str(e)}"
        )


@router.delete(
    "/{product_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Deletar produto",
    description="Deleta um produto (soft delete, apenas Admin)"
)
async def delete_product(
    product_id: int,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Deletar produto (soft delete).
    
    Marca o produto como inativo ao invés de deletá-lo permanentemente.
    Requer permissão de ADMIN.
    
    Args:
        product_id: ID do produto a ser deletado
        db: Sessão do banco de dados
        current_user: Usuário autenticado (Admin)
        
    Returns:
        None (204 No Content)
        
    Raises:
        HTTPException 400: Se produto não puder ser deletado (ex: tem vendas)
        HTTPException 401: Se usuário não estiver autenticado
        HTTPException 403: Se usuário não tiver permissão
        HTTPException 404: Se produto não for encontrado
        HTTPException 500: Se houver erro ao deletar produto
        
    Note:
        Este é um soft delete. O produto permanece no banco mas fica inativo.
        Para reativar, use o endpoint PUT com is_active=true.
    """
    product_service = ProductService(db)
    
    try:
        await product_service.delete_product(product_id, tenant_id=tenant_id)
        return None

    except ProductHasEntries as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail={"code": "product_has_entries", "message": str(e), "entries": e.entries})
    except ValueError as e:
        error_msg = str(e).lower()
        
        if "não encontrado" in error_msg or "not found" in error_msg:
            status_code = status.HTTP_404_NOT_FOUND
        else:
            status_code = status.HTTP_400_BAD_REQUEST
            
        raise HTTPException(
            status_code=status_code,
            detail=str(e)
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao deletar produto: {str(e)}"
        )




# ============================================================================
# AJUSTE DE QUANTIDADE (FIFO)
# ============================================================================

@router.post(
    "/{product_id}/adjust-quantity",
    response_model=ProductQuantityAdjustResponse,
    summary="Ajustar quantidade do produto (FIFO)",
    description=(
        "Ajusta a quantidade total do produto respeitando FIFO: "
        "para aumento, cria uma entrada ADJUSTMENT; para redução, consome dos EntryItems existentes."
    ),
)
async def adjust_product_quantity(
    product_id: int,
    payload: ProductQuantityAdjustRequest,
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """Endpoint para ajuste de quantidade com confirmação do app.

    Importante: Mantém rastreabilidade FIFO e reflete no inventário derivado.
    """
    svc = ProductService(db)
    try:
        result = await svc.adjust_product_quantity(
            product_id,
            new_quantity=payload.new_quantity,
            reason=payload.reason,
            unit_cost=float(payload.unit_cost) if payload.unit_cost is not None else None,
            tenant_id=tenant_id,
        )
        return result
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Erro ao ajustar quantidade: {str(e)}")


# ============================================================================
# FIFO COSTS (para carrinho de vendas)
# ============================================================================

@router.post(
    "/fifo-costs",
    summary="Obter custo FIFO de produtos",
    description="Retorna custo médio FIFO para uma lista de produtos. Usado pelo carrinho para calcular margem em tempo real.",
)
async def get_fifo_costs(
    product_ids: List[int] = Body(..., max_length=200),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
):
    """Retorna custo FIFO médio para cada produto da lista."""
    from app.services.fifo_service import FIFOService
    fifo_service = FIFOService(db)

    results = {}
    for pid in product_ids:
        cost_info = await fifo_service.get_product_cost_info(pid, tenant_id=tenant_id)
        # custo da compra mais recente (custo posto: mercadoria + frete): serve quando não há peça em estoque
        from sqlalchemy import select as _select
        from app.models.entry_item import EntryItem as _EntryItem
        from app.models.stock_entry import StockEntry as _StockEntry
        last = (await db.execute(
            _select(_EntryItem.unit_cost, _EntryItem.extra_unit_cost)
            .join(_StockEntry, _StockEntry.id == _EntryItem.entry_id)
            .where(_EntryItem.product_id == pid, _EntryItem.tenant_id == tenant_id, _EntryItem.is_active == True,  # noqa: E712
                   _StockEntry.is_active == True)  # noqa: E712
            .order_by(_StockEntry.entry_date.desc(), _EntryItem.id.desc()).limit(1)
        )).first()
        results[str(pid)] = {
            "product_id": pid,
            "average_unit_cost": cost_info["average_unit_cost"],
            "total_quantity": cost_info["total_quantity"],
            "sources_count": cost_info["sources_count"],
            "last_unit_cost": float((last[0] or 0) + (last[1] or 0)) if last else None,
        }

    return results


# ============================================================================
# UPLOAD DE IMAGEM
# ============================================================================

@router.post(
    "/{product_id}/image",
    response_model=ProductResponse,
    summary="Upload de imagem do produto",
    description="Faz upload de uma imagem para o produto. Suporta JPG, PNG, WebP."
)
async def upload_product_image(
    product_id: int,
    file: UploadFile = File(...),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Upload de imagem para um produto.

    Args:
        product_id: ID do produto
        file: Arquivo de imagem (JPG, PNG, WebP)

    Returns:
        Produto atualizado com image_url

    Raises:
        HTTPException 400: Se arquivo não for imagem válida
        HTTPException 404: Se produto não encontrado
    """
    from app.services.storage_service import get_storage_service

    # Validar tipo de arquivo
    allowed_types = {"image/jpeg", "image/png", "image/webp", "image/jpg"}
    convertible_types = {"image/heic", "image/heif", "image/tiff", "image/bmp"}
    all_known = allowed_types | convertible_types

    content_type = file.content_type or "application/octet-stream"

    if content_type not in all_known:
        # Tentar inferir pelo nome do arquivo (Expo pode enviar application/octet-stream)
        filename = file.filename or ""
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
        inferred = {
            "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "png": "image/png", "webp": "image/webp",
            "heic": "image/heic", "heif": "image/heif",
            "tiff": "image/tiff", "tif": "image/tiff", "bmp": "image/bmp",
        }.get(ext)
        if inferred:
            content_type = inferred
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Tipo de arquivo não suportado: {file.content_type}. Use JPG, PNG, WebP ou HEIC."
            )

    # Verificar se produto existe
    product_repo = ProductRepository(db)
    product = await product_repo.get(db, product_id, tenant_id=tenant_id)

    if not product:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Produto com ID {product_id} não encontrado"
        )

    try:
        # Ler bytes da imagem
        file_bytes = await file.read()

        # Conteúdo real conferido e regravado (o tipo declarado e o nome do arquivo não decidem nada)
        from app.core.image_guard import sanitize_or_400
        file_bytes, ext_dot, content_type = sanitize_or_400(file_bytes)

        storage = get_storage_service()
        ext = ext_dot.lstrip(".")
        filename = f"{product_id}.{ext}"

        # Fazer upload a partir dos bytes (já lidos acima)
        file_path = await storage.upload_from_bytes(file_bytes, folder="products", filename=filename, ext=f".{ext}")

        # Atualizar produto com URL da imagem
        product.image_url = storage.get_url(file_path)
        await db.commit()
        await db.refresh(product)

        # Retornar produto atualizado
        inventory_repo = InventoryRepository(db)
        return await build_product_response(product, db, inventory_repo, tenant_id)

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao fazer upload da imagem: {str(e)}"
        )


@router.post(
    "/{product_id}/image/base64",
    response_model=ProductResponse,
    summary="Upload de imagem em base64",
    description="Faz upload de uma imagem codificada em base64. Útil para fotos do scanner."
)
async def upload_product_image_base64(
    product_id: int,
    image_data: str = Body(..., embed=True, description="Imagem em base64 (com ou sem prefixo data:image/...)"),
    tenant_id: int = Depends(get_current_tenant_id),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role([UserRole.ADMIN, UserRole.MANAGER]))
):
    """
    Upload de imagem em base64 (útil para fotos do scanner mobile).

    Args:
        product_id: ID do produto
        image_data: String base64 da imagem

    Returns:
        Produto atualizado com image_url
    """
    import base64
    from app.services.storage_service import get_storage_service

    # Verificar se produto existe
    product_repo = ProductRepository(db)
    product = await product_repo.get(db, product_id, tenant_id=tenant_id)

    if not product:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Produto com ID {product_id} não encontrado"
        )

    try:
        # Conteúdo real conferido e regravado (antes qualquer coisa em base64 virava ".jpg")
        from app.core.image_guard import base64_or_400
        image_bytes, ext, _ = base64_or_400(image_data)

        # Upload
        storage = get_storage_service()
        filename = f"{product_id}{ext}"
        file_path = await storage.upload_from_bytes(image_bytes, folder="products", filename=filename, ext=ext)

        # Atualizar produto
        product.image_url = storage.get_url(file_path)
        await db.commit()
        await db.refresh(product)

        # Retornar produto atualizado
        inventory_repo = InventoryRepository(db)
        return await build_product_response(product, db, inventory_repo, tenant_id)

    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Erro ao processar imagem: {str(e)}"
        )
