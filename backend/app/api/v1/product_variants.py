"""
Endpoints de API para variantes de produto.
"""
from typing import List, Optional
from fastapi import APIRouter, Body, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.api.deps import get_current_user, get_current_tenant_id
from app.models.user import User
from app.services.product_variant_service import ProductVariantService
from app.schemas.product_variant import (
    ProductVariantCreate,
    ProductVariantUpdate,
    VariantBulkUpdate,
    ProductVariantResponse,
    ProductVariantWithProductResponse,
    ProductVariantMinimal,
    ProductWithVariantsCreate,
    ProductWithVariantsResponse,
    BulkVariantCreate,
    BulkVariantResponse,
    VariantGridResponse,
    VariantGridItem,
)

from app.utils.variant_grid import sort_sizes, sort_colors, size_sort_key

router = APIRouter(prefix="/product-variants", tags=["Product Variants"])


@router.post(
    "/",
    response_model=ProductVariantResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar variante",
    description="Cria uma nova variante para um produto existente."
)
async def create_variant(
    product_id: int,
    variant_data: ProductVariantCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Cria uma nova variante de produto."""
    service = ProductVariantService(db)
    try:
        created = await service.create_variant(product_id, variant_data, tenant_id)
        # Reload com selectinload para evitar lazy-load no contexto async
        variant = await service.get_variant(created.id, tenant_id)
        return ProductVariantResponse(
            **variant.__dict__,
            current_stock=variant.get_current_stock(),
            variant_label=variant.get_variant_label(),
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.post(
    "/with-product",
    response_model=ProductWithVariantsResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar produto com variantes",
    description="Cria um produto com múltiplas variantes de uma vez."
)
async def create_product_with_variants(
    data: ProductWithVariantsCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Cria um produto com variantes."""
    service = ProductVariantService(db)
    try:
        product = await service.create_product_with_variants(
            data, tenant_id, current_user.id
        )
        
        # Buscar variantes já carregadas (evita lazy load no contexto async)
        variants = await service.get_product_variants(product.id, tenant_id)
        
        # Calcular totais a partir das variantes já em memória (não usar product.get_current_stock()
        # nem product.get_price_range() pois disparam lazy load síncrono no contexto async)
        active_variants = [v for v in variants if v.is_active]
        total_stock = sum(v.get_current_stock() for v in active_variants)
        prices = [v.price for v in active_variants] if active_variants else []
        price_range = (min(prices), max(prices)) if prices else (product.base_price, product.base_price)
        
        return ProductWithVariantsResponse(
            **product.__dict__,
            variant_count=len(active_variants),
            total_stock=total_stock,
            price_range=price_range,
            variants=[
                ProductVariantResponse(
                    **v.__dict__,
                    current_stock=v.get_current_stock(),
                    variant_label=v.get_variant_label(),
                )
                for v in variants
            ],
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.post(
    "/bulk",
    response_model=BulkVariantResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar variantes em massa",
    description="Cria múltiplas variantes a partir de listas de tamanhos e cores."
)
async def create_bulk_variants(
    data: BulkVariantCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Cria variantes em massa (grade de tamanhos × cores)."""
    service = ProductVariantService(db)
    try:
        created = await service.create_bulk_variants(data, tenant_id)
        # Reload com selectinload para evitar lazy-load no contexto async
        variants = [await service.get_variant(v.id, tenant_id) for v in created]
        return BulkVariantResponse(
            product_id=data.product_id,
            variants_created=len(variants),
            variants=[
                ProductVariantResponse(
                    **v.__dict__,
                    current_stock=v.get_current_stock(),
                    variant_label=v.get_variant_label(),
                )
                for v in variants
            ],
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.get(
    "/sizes",
    response_model=List[str],
    summary="Tamanhos que a loja já usa",
)
async def list_store_sizes(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Todos os tamanhos das variações ativas da loja (ex.: P, M, 38, 30 ML), em ordem natural. O app mostra como opção na hora de
    cadastrar: um tamanho digitado uma vez ("300 ML") passa a aparecer sempre, em qualquer aparelho, sem precisar digitar de novo."""
    from sqlalchemy import select

    from app.models.custom_size import CustomSize
    from app.models.product import Product
    from app.models.product_variant import ProductVariant

    criados = (await db.execute(select(CustomSize.name).where(CustomSize.tenant_id == tenant_id, CustomSize.is_active == True))).scalars().all()  # noqa: E712
    rows = (await db.execute(
        select(ProductVariant.size).join(Product, Product.id == ProductVariant.product_id).where(
            ProductVariant.tenant_id == tenant_id, ProductVariant.is_active == True, Product.is_active == True,  # noqa: E712
            ProductVariant.size.is_not(None), ProductVariant.size != "",
        ).distinct()
    )).scalars().all()
    return sort_sizes(set(rows) | set(criados))


@router.post(
    "/sizes",
    response_model=str,
    status_code=status.HTTP_201_CREATED,
    summary="Guardar um tamanho novo da loja",
)
async def create_store_size(
    data: dict = Body(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """O "Outro tamanho" do cadastro: grava NA HORA (antes de lançar qualquer compra) e vira opção em todos os aparelhos.
    "300ml" e "300 ML" são o mesmo tamanho (vira "300 ML"). Repetir não dá erro. Devolve o nome como ficou guardado."""
    from sqlalchemy import select

    from app.models.custom_size import CustomSize
    from app.utils.variant_grid import normalize_size

    name = normalize_size(str(data.get("name") or ""))
    if not name or len(name) > 30:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Escreva o tamanho (até 30 letras).")
    row = (await db.execute(select(CustomSize).where(CustomSize.tenant_id == tenant_id, CustomSize.name == name))).scalar_one_or_none()
    if row is None:
        db.add(CustomSize(tenant_id=tenant_id, name=name, is_active=True))
    elif not row.is_active:
        row.is_active = True
    await db.commit()
    return name


@router.get(
    "/{variant_id}",
    response_model=ProductVariantWithProductResponse,
    summary="Buscar variante por ID",
)
async def get_variant(
    variant_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Busca uma variante por ID."""
    service = ProductVariantService(db)
    variant = await service.get_variant(variant_id, tenant_id)
    
    if not variant:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Variante não encontrada"
        )
    
    return ProductVariantWithProductResponse(
        **variant.__dict__,
        current_stock=variant.get_current_stock(),
        variant_label=variant.get_variant_label(),
        product_name=variant.product.name if variant.product else None,
        product_brand=variant.product.brand if variant.product else None,
        product_image_url=variant.product.image_url if variant.product else None,
        category_id=variant.product.category_id if variant.product else None,
        category_name=variant.product.category.name if variant.product and variant.product.category else None,
    )


@router.get(
    "/sku/{sku}",
    response_model=ProductVariantWithProductResponse,
    summary="Buscar variante por SKU",
)
async def get_variant_by_sku(
    sku: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Busca uma variante por SKU."""
    service = ProductVariantService(db)
    variant = await service.get_variant_by_sku(sku, tenant_id)
    
    if not variant:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Variante não encontrada"
        )
    
    return ProductVariantWithProductResponse(
        **variant.__dict__,
        current_stock=variant.get_current_stock(),
        variant_label=variant.get_variant_label(),
        product_name=variant.product.name if variant.product else None,
        product_brand=variant.product.brand if variant.product else None,
        product_image_url=variant.product.image_url if variant.product else None,
        category_id=variant.product.category_id if variant.product else None,
        category_name=variant.product.category.name if variant.product and variant.product.category else None,
    )


@router.get(
    "/short-code/{code}",
    response_model=ProductVariantWithProductResponse,
    summary="Buscar variante pelo código da etiqueta",
)
async def get_variant_by_short_code(
    code: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Busca pelo código da etiqueta: 'PV#0123' (lido do QR), '#0123', '0123' ou '123'."""
    service = ProductVariantService(db)
    variant = await service.get_variant_by_short_code(code, tenant_id)
    if not variant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Nenhuma peça com esse código nesta loja")
    return ProductVariantWithProductResponse(
        **variant.__dict__,
        current_stock=variant.get_current_stock(),
        variant_label=variant.get_variant_label(),
        product_name=variant.product.name if variant.product else None,
        product_brand=variant.product.brand if variant.product else None,
        product_image_url=variant.product.image_url if variant.product else None,
        category_id=variant.product.category_id if variant.product else None,
        category_name=variant.product.category.name if variant.product and variant.product.category else None,
    )


@router.get(
    "/product/{product_id}",
    response_model=List[ProductVariantResponse],
    summary="Listar variantes de um produto",
)
async def list_product_variants(
    product_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Lista todas as variantes de um produto."""
    service = ProductVariantService(db)
    variants = await service.get_product_variants(product_id, tenant_id)
    
    return [
        ProductVariantResponse(
            **v.__dict__,
            current_stock=v.get_current_stock(),
            variant_label=v.get_variant_label(),
        )
        for v in variants
    ]


@router.get(
    "/product/{product_id}/grid",
    response_model=VariantGridResponse,
    summary="Grade de variações",
    description="Retorna a grade de variações organizada por cor/tamanho."
)
async def get_variant_grid(
    product_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Retorna a grade de variações de um produto."""
    from app.services.product_service import ProductService
    
    variant_service = ProductVariantService(db)
    product_service = ProductService(db)
    
    # Buscar produto
    product = await product_service.get_product(product_id, tenant_id=tenant_id)
    if not product:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Produto não encontrado"
        )
    
    # Buscar variantes
    variants = await variant_service.get_product_variants(product_id, tenant_id)
    
    # Tamanhos em ordem natural (PP, P, M, G, GG... / 34, 36, 38...) e cores alfabéticas
    sizes = sort_sizes(v.size for v in variants)
    colors = sort_colors(v.color for v in variants)

    # Montar grade ordenada por cor e tamanho
    ordered = sorted(
        variants,
        key=lambda v: ((v.color or "").upper(), size_sort_key(v.size)),
    )
    grid = [
        VariantGridItem(
            size=v.size,
            color=v.color,
            sku=v.sku,
            price=v.price,
            stock=v.get_current_stock(),
            variant_id=v.id,
        )
        for v in ordered
    ]

    stock_by_size: dict[str, int] = {}
    stock_by_color: dict[str, int] = {}
    for cell in grid:
        if cell.size:
            stock_by_size[cell.size] = stock_by_size.get(cell.size, 0) + cell.stock
        if cell.color:
            stock_by_color[cell.color] = stock_by_color.get(cell.color, 0) + cell.stock

    return VariantGridResponse(
        product_id=product_id,
        product_name=product.name,
        product_brand=product.brand,
        base_price=product.base_price,
        available_sizes=sizes,
        available_colors=colors,
        grid=grid,
        total_stock=sum(c.stock for c in grid),
        stock_by_size=stock_by_size,
        stock_by_color=stock_by_color,
        out_of_stock_count=sum(1 for c in grid if c.stock <= 0),
    )


@router.get(
    "/search/",
    response_model=List[ProductVariantMinimal],
    summary="Buscar variantes",
)
async def search_variants(
    q: str = Query(..., min_length=1, description="Termo de busca"),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Busca variantes por termo (SKU, nome do produto, cor)."""
    service = ProductVariantService(db)
    variants = await service.search_variants(q, tenant_id, skip, limit)
    
    return [
        ProductVariantMinimal(
            **v.__dict__,
            current_stock=v.get_current_stock(),
        )
        for v in variants
    ]


@router.put(
    "/product/{product_id}/bulk",
    summary="Atualizar várias variações do produto de uma vez (tudo ou nada)",
)
async def update_variants_bulk(
    product_id: int,
    body: VariantBulkUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    service = ProductVariantService(db)
    try:
        ids = await service.update_variants_bulk(product_id, body.items, tenant_id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return {"updated": ids}


@router.patch(
    "/{variant_id}",
    response_model=ProductVariantResponse,
    summary="Atualizar variante",
)
async def update_variant(
    variant_id: int,
    variant_data: ProductVariantUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Atualiza uma variante."""
    service = ProductVariantService(db)
    try:
        await service.update_variant(variant_id, variant_data, tenant_id)
        # Reload com selectinload para evitar lazy-load no contexto async
        variant = await service.get_variant(variant_id, tenant_id)
        return ProductVariantResponse(
            **variant.__dict__,
            current_stock=variant.get_current_stock(),
            variant_label=variant.get_variant_label(),
        )
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))


@router.post(
    "/{variant_id}/image",
    response_model=ProductVariantResponse,
    summary="Upload de foto da variação",
    description="Faz upload de uma imagem específica para uma variação. Suporta JPG, PNG, WebP.",
)
async def upload_variant_image(
    variant_id: int,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Upload de imagem para uma variação específica."""
    from app.services.storage_service import get_storage_service

    allowed_types = {"image/jpeg", "image/png", "image/webp", "image/jpg"}
    convertible_types = {"image/heic", "image/heif", "image/tiff", "image/bmp"}
    all_known = allowed_types | convertible_types

    content_type = file.content_type or "application/octet-stream"

    if content_type not in all_known:
        filename_str = file.filename or ""
        ext_str = filename_str.rsplit(".", 1)[-1].lower() if "." in filename_str else ""
        inferred = {
            "jpg": "image/jpeg", "jpeg": "image/jpeg",
            "png": "image/png", "webp": "image/webp",
            "heic": "image/heic", "heif": "image/heif",
            "tiff": "image/tiff", "tif": "image/tiff", "bmp": "image/bmp",
        }.get(ext_str)
        if inferred:
            content_type = inferred
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Tipo de arquivo não suportado: {file.content_type}. Use JPG, PNG ou WebP.",
            )

    service = ProductVariantService(db)
    variant = await service.get_variant(variant_id, tenant_id)
    if not variant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Variação não encontrada")

    try:
        file_bytes = await file.read()

        # Conteúdo real conferido e regravado (o tipo declarado e o nome do arquivo não decidem nada)
        from app.core.image_guard import sanitize_or_400
        file_bytes, ext_dot, content_type = sanitize_or_400(file_bytes)
        ext = ext_dot.lstrip(".")

        storage = get_storage_service()
        file_path = await storage.upload_from_bytes(
            file_bytes, folder="variants", filename=f"variant_{variant_id}.{ext}", ext=f".{ext}"
        )
        variant.image_url = storage.get_url(file_path)
        await db.commit()
        await db.refresh(variant)

        return ProductVariantResponse(
            **variant.__dict__,
            current_stock=variant.get_current_stock(),
            variant_label=variant.get_variant_label(),
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e))


@router.post(
    "/{variant_id}/image/base64",
    response_model=ProductVariantResponse,
    summary="Upload de foto da variação em base64",
)
async def upload_variant_image_base64(
    variant_id: int,
    image_data: str = Body(..., embed=True),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Upload de imagem base64 para uma variação específica."""
    import base64 as b64mod
    from app.services.storage_service import get_storage_service

    service = ProductVariantService(db)
    variant = await service.get_variant(variant_id, tenant_id)
    if not variant:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Variação não encontrada")

    try:
        from app.core.image_guard import base64_or_400
        image_bytes, ext, _ = base64_or_400(image_data)
        storage = get_storage_service()
        file_path = await storage.upload_from_bytes(
            image_bytes, folder="variants", filename=f"variant_{variant_id}{ext}", ext=ext
        )
        variant.image_url = storage.get_url(file_path)
        await db.commit()
        await db.refresh(variant)

        return ProductVariantResponse(
            **variant.__dict__,
            current_stock=variant.get_current_stock(),
            variant_label=variant.get_variant_label(),
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e))


@router.delete(
    "/{variant_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Desativar variante",
)
async def delete_variant(
    variant_id: int,
    zerar_estoque: bool = Query(False, description="Exclui mesmo com peças: zera o estoque dela (só admin)"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    tenant_id: int = Depends(get_current_tenant_id),
):
    """Desativa uma variante (soft delete). Com estoque, só o admin, com zerar_estoque=true."""
    from app.models.user import UserRole
    if zerar_estoque and str(getattr(current_user.role, "value", current_user.role)).lower() != UserRole.ADMIN.value.lower():
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Só o admin exclui variação com peças em estoque.")
    service = ProductVariantService(db)
    try:
        await service.delete_variant(variant_id, tenant_id, zero_stock=zerar_estoque, user_id=current_user.id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))